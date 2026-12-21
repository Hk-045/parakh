import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useAuth } from "@/auth/AuthProvider";
import { api } from "@/lib/api";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { calendarDays, formatIst } from "@/lib/deadline";
import { TYPE_LABEL } from "@/lib/assignments";
import {
  LIVE,
  dueLabel,
  formatWhen,
  hasLocalDraft,
  rowState,
  type StudentHomeData,
  type StudentListItem,
} from "@/lib/student";
import PageHeader from "@/components/PageHeader";
import StatCard from "@/components/StatCard";
import StatusBadge from "@/components/StatusBadge";
import EmptyState from "@/components/EmptyState";
import { StatsSkeleton, TableSkeleton } from "@/components/LoadingSkeleton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildPipeline, useSubmissionEvents } from "@/lib/pipeline";
import PipelineTimeline from "@/components/PipelineTimeline";

const WAITING = [
  "submitted",
  "processing",
  "ready_for_evaluation",
  "evaluating",
  "ai_draft_ready",
  "under_review",
  "reviewed",
  "manual_review",
  "needs_manual_review",
];
const NEW_MS = 3 * 86_400_000;

type Show = "all" | "due" | "waiting";

/** Student home (design/Student): stats, then "Due next" sorted by deadline. */
export default function StudentHome() {
  const { me } = useAuth();
  const { profile, cohorts } = me!;
  const [params, setParams] = useSearchParams();
  const show = (params.get("show") as Show) || "all";
  const [cohort, setCohort] = useState<string>("all");

  const q = useQuery({
    queryKey: ["student", "assignments"],
    queryFn: () => api<StudentHomeData>("/student/assignments"),
    // Round 5 P2-14: a submit in another tab shows here when this tab gets focus again.
    refetchOnWindowFocus: "always",
  });
  // Use the server's clock for deadlines (the browser's may be off).
  const offset = useMemo(
    () => (q.data ? new Date(q.data.server_time).getTime() - Date.now() : 0),
    [q.data],
  );
  const now = Date.now() + offset;

  // Round 12D #10: one batch by name, the rest as "+N" (full names on click, focus or tap).
  const subtitle = (
    <span className="flex min-w-0 items-center gap-1">
      {/* On a phone the name is in the persona menu already; "+N" is never cut off (a long batch name truncates). */}
      <span className="shrink-0 max-sm:hidden">
        {profile.name}
        {cohorts.length > 0 && " ·"}
      </span>
      <BatchNames names={cohorts.map((c) => c.name)} />
    </span>
  );
  const header = <PageHeader title="My assignments" subtitle={subtitle} />;

  if (cohorts.length === 0) {
    return (
      <>
        {header}
        <EmptyState
          title="Not enrolled yet"
          description="Ask your program admin to add you to a batch."
        />
      </>
    );
  }
  if (q.isPending) {
    return (
      <>
        {header}
        <div className="flex flex-col gap-6">
          <StatsSkeleton count={2} />
          <TableSkeleton rows={4} cols={3} />
        </div>
      </>
    );
  }
  if (q.isError) {
    return (
      <>
        {header}
        <EmptyState
          title="Couldn't load your assignments"
          description={q.error.message}
          action={
            <Button variant="outline" onClick={() => q.refetch()}>
              Try again
            </Button>
          }
        />
      </>
    );
  }

  const { stats, assignments } = q.data;
  // Final audit P2: the same IST calendar-day rule as the "Due in N days" labels on the cards.
  const isDue = (a: StudentListItem) =>
    !a.latest &&
    !a.closed &&
    Date.parse(a.deadline) >= now &&
    calendarDays(Date.parse(a.deadline), now) <= 7;
  const dueCount = () => inBatch.filter(isDue).length;
  const isWaiting = (a: StudentListItem) =>
    !!a.latest && WAITING.includes(a.latest.status) && !a.result;
  // Round 12D #10: the batch filter scopes the tiles and the list alike (an assignment shared by two batches counts once).
  const inBatch = assignments.filter((a) => cohort === "all" || a.cohorts.some((c) => c.id === cohort));
  const rows = inBatch
    .filter((a) =>
      show === "due" ? isDue(a) : show === "waiting" ? isWaiting(a) : true,
    );
  // Audit P2-15: three plain sections. To do (by deadline, missed ones last), with faculty, results (newest first).
  const byDeadline = (x: StudentListItem, y: StudentListItem) => x.deadline.localeCompare(y.deadline);
  const results = rows.filter((a) => !!a.result).sort((x, y) => (y.result?.released_at ?? '').localeCompare(x.result?.released_at ?? ''));
  // Round 11 #5: a reviewed result waiting for its release date has its own section, so each count matches its list.
  const isScheduled = (a: StudentListItem) => isWaiting(a) && !!a.latest?.release_at;
  const withFaculty = rows.filter((a) => !a.result && isWaiting(a) && !isScheduled(a)).sort(byDeadline);
  const scheduledRows = rows.filter((a) => !a.result && isScheduled(a)).sort((x, y) => x.latest!.release_at!.localeCompare(y.latest!.release_at!));
  const todo = rows.filter((a) => !a.result && !isWaiting(a));
  const todoOpen = todo.filter((a) => !a.closed).sort(byDeadline);
  const todoMissed = todo.filter((a) => a.closed).sort(byDeadline).reverse();
  const sections = [
    { key: 'todo', title: 'To do', items: [...todoOpen, ...todoMissed], empty: 'Nothing to submit right now.' },
    { key: 'faculty', title: 'With faculty', items: withFaculty, empty: 'Nothing waiting for review.' },
    ...(scheduledRows.length ? [{ key: 'scheduled', title: 'Results scheduled', items: scheduledRows, empty: '' }] : []),
    { key: 'results', title: 'Results', items: results, empty: 'No results released yet.' },
  ].filter((x) => (show === 'due' ? x.key === 'todo' : show === 'waiting' ? x.key === 'faculty' || x.key === 'scheduled' : true));
  // The newest submission still moving through the pipeline gets the live card (design/Student).
  const live = assignments
    .filter((a) => a.latest && LIVE.includes(a.latest.status))
    .sort((x, y) =>
      y.latest!.submitted_at.localeCompare(x.latest!.submitted_at),
    )[0];
  const scheduled = inBatch
    .filter((a) => isScheduled(a))
    .sort((x, y) => x.latest!.release_at!.localeCompare(y.latest!.release_at!))
  // The stat cards count the same lists the sections show (in the batch picked, or all batches).
  const withFacultyCount = inBatch.filter((a) => !a.result && isWaiting(a) && !isScheduled(a)).length
  const releasedCount = inBatch.filter((a) => !!a.result).length
  const myCohorts = cohorts.filter((c) =>
    assignments.some((a) => a.cohorts.some((x) => x.id === c.id)),
  );

  const setShow = (s: Show) => {
    const next = new URLSearchParams(params);
    if (s === "all") next.delete("show");
    else next.set("show", s);
    setParams(next, { replace: true });
  };

  return (
    <>
      {header}
      <div className="flex flex-col gap-6">
        {/* Round 12D #10: at most four tiles; a scheduled result is one dated line under them. */}
        <div className="flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
            <StatCard label="Due in next 7 days" value={dueCount()} to="?show=due" />
            {/* Round 7: a reviewed result waiting for its release date is not "with faculty" any more. */}
            <StatCard label="With faculty" value={withFacultyCount} to="?show=waiting" />
            {releasedCount > 0 && (
              <StatCard label="Results released" value={releasedCount} to="/student/results" action="See results" />
            )}
            {stats.average_pct !== null && (
              <StatCard
                label="Average score"
                value={`${stats.average_pct}%`}
                hint={cohort === "all" ? "Across released results" : "Across all batches"}
                to="/student/results"
              />
            )}
          </div>
          {scheduled.length > 0 && (
            <p className="text-meta" data-testid="scheduled-line">
              <Link to="?show=waiting" className="font-medium text-link hover:underline">
                {scheduled.length} {scheduled.length === 1 ? "result" : "results"} scheduled
              </Link>
              {" · "}
              {scheduled.length === 1 ? "opens" : "the first opens"} {formatIst(scheduled[0].latest!.release_at!)}
            </p>
          )}
          {cohort !== "all" && (
            <p className="text-meta">Counts for {shortCohort(myCohorts.find((c) => c.id === cohort)?.name ?? "")}.</p>
          )}
        </div>

        <div
          className={cn(
            "grid items-start gap-6",
            live && "lg:grid-cols-[minmax(0,2fr)_minmax(300px,1fr)]",
          )}
        >
          <section
            className="min-w-0 rounded-xl border bg-card"
            aria-labelledby="due-next"
          >
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5",
                // Round 12D #10: with no heading shown and no filter to offer, no empty bar.
                show === "all" && myCohorts.length <= 1 && "sr-only",
              )}
            >
              <h2 id="due-next" className={cn("text-[15px] font-semibold", show === "all" && "sr-only")}>
                {show === "due"
                  ? "Due in next 7 days"
                  : show === "waiting"
                    ? "Waiting for review"
                    : "All assignments"}
              </h2>
              <div
                className="flex flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Filter by batch"
              >
                {show !== "all" && (
                  <Chip active onClick={() => setShow("all")}>
                    Show all
                  </Chip>
                )}
                {myCohorts.length > 1 && (
                  <>
                    <Chip
                      active={cohort === "all"}
                      onClick={() => setCohort("all")}
                    >
                      All batches
                    </Chip>
                    {myCohorts.map((c) => (
                      <Chip
                        key={c.id}
                        active={cohort === c.id}
                        onClick={() => setCohort(c.id)}
                      >
                        {shortCohort(c.name)}
                      </Chip>
                    ))}
                  </>
                )}
              </div>
            </div>
            {assignments.length === 0 ? (
              <p className="text-meta px-5 py-8 text-center">
                No assignments yet. Your faculty will publish them here, and you will get a notification.
              </p>
            ) : (
              sections.map((sec) => (
                <div key={sec.key} aria-labelledby={`sec-${sec.key}`} className="[&:last-child>*:last-child]:border-b-0">
                  <h3 id={`sec-${sec.key}`} className="border-b bg-muted/50 px-4 py-2 text-[13px] font-semibold text-[#34403A] sm:px-5">
                    {sec.title} <span className="font-normal text-muted-foreground tabular-nums">· {sec.items.length}</span>
                  </h3>
                  {sec.items.length === 0 && sec.key === 'todo' ? (
                    // Round 11 #5: nothing to do → say so plainly, with the way to earlier results.
                    <p className="text-meta border-b px-4 py-3 sm:px-5">
                      You're all caught up. No assignments are due right now.
                      {releasedCount > 0 && (
                        <>
                          {' '}
                          <Link to="/student/results" className="font-medium text-link hover:underline">
                            See your previous results
                          </Link>
                        </>
                      )}
                    </p>
                  ) : sec.items.length === 0 ? (
                    <p className="text-meta border-b px-4 py-3 sm:px-5">{sec.empty}</p>
                  ) : (
                    <ul className="divide-y border-b">
                      {sec.items.map((a) => (
                        <Row key={a.id} a={a} now={now} />
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </section>
          {live && <LiveCard a={live} />}
        </div>
      </div>
    </>
  );
}

/**
 * Round 12D #10: "IOI Data Analytics +1"; the "+1" opens every batch's full name (click, keyboard focus + Enter, tap).
 */
function BatchNames({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  if (names.length === 1) return <span className="min-w-0 truncate" title={names[0]}>{shortCohort(names[0])}</span>;
  return (
    <>
      <span className="min-w-0 truncate" title={names[0]}>{shortCohort(names[0])}</span>
      <Popover>
        <PopoverTrigger
          className="shrink-0 rounded-full bg-status-neutral-bg px-1.5 text-[12px] font-medium text-status-neutral-fg tabular-nums hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={`Show all ${names.length} batches`}
        >
          +{names.length - 1}
        </PopoverTrigger>
        <PopoverContent className="w-auto max-w-sm">
          <p className="mb-1 font-semibold">Your batches</p>
          <ul className="flex flex-col gap-0.5">
            {names.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </>
  );
}

/** "IOI Data Analytics – Batch Jan 2026" -> "IOI Data Analytics" */
const shortCohort = (name: string) => name.split(/\s+[–-]\s+/)[0];

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-7 rounded-full border px-3 text-[13px] font-medium transition-colors",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "bg-card text-[#475249] hover:border-link/50 hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Row({ a, now }: { a: StudentListItem; now: number }) {
  const studentId = useAuth().me?.profile.id;
  const state = rowState(a, now, !a.latest && !a.closed && hasLocalDraft(studentId, a.id));
  const due = dueLabel(a.deadline, now);
  const isNew =
    !a.latest && now - new Date(a.published_at).getTime() < NEW_MS && !a.closed;
  const meta = [
    a.cohorts.map((c) => shortCohort(c.name)).join(", "),
    TYPE_LABEL[a.submission_type],
    `${a.total_marks} marks`,
  ];
  if (a.latest) meta.push(`Submitted ${formatWhen(a.latest.submitted_at)}`);
  const to =
    (state.action === "View submission" || state.action === "View result") && a.latest
      ? `/student/submissions/${a.latest.id}`
      : `/student/assignments/${a.id}`;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
      <Link
        to={to}
        className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5 text-foreground no-underline"
      >
        <span className="flex items-start gap-2 font-semibold">
          <span className="line-clamp-2 break-words" title={a.title}>{a.title}</span>
          {isNew && <StatusBadge label="New" tone="success" />}
        </span>
        <span className="text-meta">{meta.join(" · ")}</span>
      </Link>
      {/* Round 6 §8: wraps on a phone (a long status such as "Reviewed · results open on …" ran 10px off screen). */}
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        {!a.latest && !a.closed && (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge label={due.text} tone={due.tone} />
            {/* Round 12D #10: the exact deadline next to "Due in N days". */}
            <span className="text-meta tabular-nums">{formatIst(a.deadline)}</span>
          </span>
        )}
        {a.result ? (
          <span className="font-semibold tabular-nums">
            {a.result.total} / {a.total_marks}
          </span>
        ) : (
          <StatusBadge label={state.label} tone={state.tone} className="h-auto min-h-[22px] py-0.5 whitespace-normal" />
        )}
        <Button
          asChild
          size="sm"
          variant={state.action === "Start assignment" || state.action === "Continue" ? "default" : "outline"}
          className="min-w-20 max-sm:h-11"
        >
          <Link to={to}>
            {state.action}
            <ChevronRight className="size-4" />
          </Link>
        </Button>
      </div>
    </li>
  );
}

/** Mini pipeline for the newest live submission, with a Track button (design/Student). */
function LiveCard({ a }: { a: StudentListItem }) {
  const latest = a.latest!;
  const live = useSubmissionEvents(latest.id);
  const p = live.data
    ? buildPipeline(a.submission_type, live.data.status, live.data.events, live.data.release_at)
    : null;
  // Compact: what is done so far, the current step, then one line for the rest.
  const steps = p
    ? p.steps.filter((s, i) => s.state !== "upcoming" || i === p.position)
    : [];
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border bg-card px-5 py-4"
      aria-labelledby="live-card"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="live-card" className="line-clamp-2 text-[15px] font-semibold" title={a.title}>
          {a.title}
        </h2>
        <span className="text-meta shrink-0">
          {p?.phase === "waiting" ? "Waiting" : "Live"}
        </span>
      </div>
      {p ? (
        <PipelineTimeline
          mini
          steps={steps.map((s) =>
            s.key === "submitted"
              ? { ...s, detail: latest.is_late ? "late" : "on time" }
              : s,
          )}
        />
      ) : (
        <p className="text-meta">
          {live.error ? "Couldn't load the steps." : "Loading…"}
        </p>
      )}
      <Button asChild variant="outline" size="sm" className="self-start">
        <Link to={`/student/submissions/${latest.id}`}>
          Track
          <ChevronRight className="size-4" />
        </Link>
      </Button>
    </section>
  );
}
