import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Checks a student's deployed URL without letting it reach our own network (SSRF guard):
 * http/https only, no localhost / private / link-local / metadata addresses, checked again at connect
 * time (so DNS rebinding can't switch to a private IP), 5 s timeout, at most 3 redirects (each checked).
 */
export interface DeployedCheck {
  url: string;
  ok: boolean;
  status: number | null;
  final_url: string | null;
  ms: number;
  error: string | null;
}

function v4ToInt(ip: string) {
  return ip.split('.').reduce((n, p) => (n << 8) + Number(p), 0) >>> 0;
}
const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** "::ffff:7f00:1" -> [0,0,0,0,0,0xffff,0x7f00,1] (accepts an embedded dotted IPv4 tail). */
function expandV6(a: string): number[] {
  let text = a.split('%')[0];
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (v4) {
    const n = v4ToInt(v4);
    text = text.slice(0, -v4.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.map((x) => parseInt(x || '0', 16));
}

/** true for any address a public website should never have. */
export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4ToInt(ip);
    return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)));
  }
  if (net.isIPv6(ip)) {
    const a = ip.toLowerCase().replace(/^\[|\]$/g, '');
    const g = expandV6(a);
    // IPv4-mapped (::ffff:a.b.c.d, also written ::ffff:7f00:1) and IPv4-compatible (::a.b.c.d): check the IPv4 part.
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
      if (g[5] === 0 && g[6] === 0 && g[7] <= 1) return true; // :: and ::1
      return isBlockedAddress(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
    }
    const first = parseInt(a.split(':')[0] || '0', 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (a.startsWith('64:ff9b:') || a.startsWith('2001:db8')) return true;
    return false;
  }
  return true; // not an IP at all
}

/** Problem with the URL itself (before any network call), or null. */
export function deployedUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return 'The deployed link is not a valid URL.';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The deployed link must start with http:// or https://.';
  if (u.username || u.password) return 'The deployed link must not contain a username or password.';
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host) || !host.includes('.') && !net.isIP(host)) {
    return 'The deployed link must be a public website, not a local or private address.';
  }
  if (net.isIP(host) && isBlockedAddress(host)) return 'The deployed link must be a public website, not a local or private address.';
  return null;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** DNS lookup that refuses private answers; used by the HTTP agent at connect time. */
function guardedLookup(hostname: string, options: dns.LookupOptions | number | LookupCb, cb?: LookupCb) {
  const callback = (typeof options === 'function' ? options : cb) as LookupCb;
  const opts = typeof options === 'object' ? options : {};
  dns.lookup(hostname, { all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = addresses as dns.LookupAddress[];
    if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
      const e = new Error(`${hostname} resolves to a private address`) as NodeJS.ErrnoException;
      e.code = 'EBLOCKED';
      return callback(e);
    }
    if (opts.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function request(url: URL, timeoutMs: number): Promise<{ status: number; location: string | null }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http;
    const req = mod.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup as unknown as typeof dns.lookup,
        headers: { 'User-Agent': 'parakh-checker/1.0', Accept: 'text/html,*/*' },
        timeout: timeoutMs,
        // Node's default 250 ms per address is too short for slow hosts.
        autoSelectFamilyAttemptTimeout: 2500,
      } as https.RequestOptions,
      (res) => {
        resolve({ status: res.statusCode ?? 0, location: res.headers.location ?? null });
        res.destroy(); // we only need the status
      },
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'E_NO_RESPONSE' })));
    req.on('error', reject);
    req.end();
  });
}

export async function checkDeployedUrl(raw: string, opts: { timeoutMs?: number; maxRedirects?: number } = {}): Promise<DeployedCheck> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 5000;
  const result = (r: Partial<DeployedCheck>): DeployedCheck => ({ url: raw, ok: false, status: null, final_url: null, ms: Date.now() - started, error: null, ...r });
  const problem = deployedUrlProblem(raw);
  if (problem) return result({ error: problem });

  let url = new URL(raw.trim());
  const deadline = started + timeoutMs;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    const left = deadline - Date.now();
    if (left <= 0) return result({ error: 'No response within 5 seconds.' });
    try {
      const r = await request(url, left);
      if (r.status >= 300 && r.status < 400 && r.location) {
        const next = new URL(r.location, url);
        const p = deployedUrlProblem(next.href);
        if (p) return result({ status: r.status, error: `Redirects to a blocked address: ${p}` });
        url = next;
        continue;
      }
      return result({ ok: r.status >= 200 && r.status < 400, status: r.status, final_url: url.href, error: r.status >= 400 ? `The site answered with HTTP ${r.status}.` : null });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const error =
        code === 'EBLOCKED' ? 'The deployed link points to a private address, so it was not opened.'
        : code === 'E_NO_RESPONSE' ? 'No response within 5 seconds.'
        : code === 'ETIMEDOUT' || code === 'ECONNREFUSED' ? "The site couldn't be reached (connection failed)."
        : code === 'ENOTFOUND' ? "The deployed link's domain doesn't exist."
        : `The site couldn't be reached (${code ?? 'network error'}).`;
      return result({ error });
    }
  }
  return result({ error: 'Too many redirects.' });
}
