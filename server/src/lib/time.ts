/**
 * Dates in text the server writes (pipeline events, notifications, error messages): India time with the zone
 * written out, in the same format as the client's lib/deadline.ts ("25 Dec, 23:59 IST"). The database keeps UTC.
 */
const ZONE = 'Asia/Kolkata';

/** "25 Dec, 23:59 IST" */
export function formatIst(at: string | Date): string {
  const d = new Date(at);
  const day = d.toLocaleDateString('en-IN', { timeZone: ZONE, day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day}, ${time} IST`;
}

/** "25 Dec" */
export const formatIstDate = (at: string | Date) => new Date(at).toLocaleDateString('en-IN', { timeZone: ZONE, day: 'numeric', month: 'short' });
