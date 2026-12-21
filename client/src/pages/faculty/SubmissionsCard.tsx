import { useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { formatWhen } from "@/lib/student";
import DataTable, { type Column } from "@/components/DataTable";
import StatusBadge from "@/components/StatusBadge";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import SubmissionPanel, { needsReviewReason } from "./SubmissionPanel";
import BulkRelease from "./review/BulkRelease";

interface Row {
  student_id: string;
  name: string;
  email: string;
  cohort_name: string;
  submission_id: string | null;
  receipt_code: string | null;
  submitted_at: string | null;
  is_late: boolean | null;
  late_penalty_pct: number | null;
  status: string | null;
  manual_review_reason: string | null;
  attempts: number;
  /** Round 12B #2: was in the batch for this assignment (shared rule); false = joined after the deadline */
  eligible?: boolean;
  not_assigned_reason?: string | null;
  /** Round 12B #11: marks and the review queue's bucket for this submission */
  total_ai: number | null;
  total_final: number | null;
  has_ai: boolean | null;
  released_at: string | null;
  release_at: string | null;
  confidence: "high" | "medium" | "low" | null;
  confidence_reasons: string[] | null;
  flags: { type: string; detail: string }[];
  injection: { at: string } | null;
  bucket: "ready" | "closer_look" | null;
}

interface Summary {
  eligible: number;
  submitted: number;
  reviewed: number;
  released: number;
  ready: number;
  closer_look: number;
}

const IN_PROGRESS = ["submitted", "processing"];
const MANUAL = ["needs_manual_review", "manual_review"];
const fmt = (n: number) => String(Math.round(n * 100) / 100);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Why a submission needs a closer look, in one line (the review queue's own wording). */
function attentionReason(r: Row): string | null {
  if (r.bucket !== "closer_look") return null;
  if (r.status && MANUAL.includes(r.status)) return r.manual_review_reason ?? "There is no AI draft: mark it yourself";
  return (
    needsReviewReason({ flags: r.flags ?? [], injection: r.injection, confidence: r.confidence, reasons: r.confidence_reasons }) ??
    (r.confidence === "medium" ? "Medium confidence: check it, then release it on its own" : "Check it, then release it on its own")
  );
}

/** Per-student status on a published assignment (CLAUDE.md §5 Faculty: assignment detail). */
export default function SubmissionsCard({
  assignmentId,
}: {
  assignmentId: string;
}) {
  const navigate = useNavigate();
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["faculty", "assignment", assignmentId, "submissions"],
    queryFn: () =>
      api<{ deadline: string; total_marks: number | null; concern_window_days: number | null; summary: Summary; students: Row[] }>(
        `/faculty/assignments/${assignmentId}/submissions`,
      ),
    refetchInterval: (query) =>
      query.state.data?.students.some(
        (r) => r.status && IN_PROGRESS.includes(r.status),
      )
        ? 3000
        : false,
  });
  if (q.isPending) return <Skeleton className="h-40 w-full rounded-xl" />;
  if (q.isError) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4 text-sm">
        <span>Couldn't load submissions. {q.error.message}</span>
        <Button variant="outline" size="sm" onClick={() => q.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  const { students: rows, summary: sm, total_marks: max } = q.data;
  const past = Date.now() > new Date(q.data.deadline).getTime();
  const notAssigned = rows.filter((r) => r.eligible === false && !r.submission_id).length;
  const outOf = (n: number | null) => (n === null ? null : max ? `${fmt(n)} / ${fmt(max)}` : fmt(n));

  // Row click and the visible action go to the same place: waiting work opens in the review workspace,
  // anything else (released, scheduled, still being evaluated) opens read-only in the side panel.
  const reviewLink = (r: Row) => `/faculty/review/${assignmentId}?s=${r.submission_id}`;
  const open = (r: Row) => {
    if (!r.submission_id) return;
    if (r.bucket) navigate(reviewLink(r));
    else setOpenId(r.submission_id);
  };

  const columns: Column<Row>[] = [
    {
      key: "name",
      header: "Student",
      sortValue: (r) => r.name,
      className: "min-w-[140px]",
      cell: (r) => (
        <div className="min-w-0 max-w-[140px]">
          <div className="font-medium">{r.name}</div>
          <div className="text-meta truncate" title={r.email}>{r.email}</div>
        </div>
      ),
    },
    {
      key: "cohort",
      header: "Batch",
      sortValue: (r) => r.cohort_name,
      className: "w-[150px] min-w-[150px]",
      // Two lines at most; the full name on hover (never shortened in the text itself).
      cell: (r) => <span className="line-clamp-2 text-[13px] text-muted-foreground [text-wrap:balance]" title={r.cohort_name}>{r.cohort_name}</span>,
      hideOnMobile: true,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (r) => r.status ?? (r.eligible === false ? "~" : ""),
      cell: (r) => (
        <div className="flex flex-wrap gap-1.5">
          {r.status ? (
            <StatusBadge status={r.release_at && !r.released_at ? "scheduled" : r.status} />
          ) : r.eligible === false ? (
            <StatusBadge status="neutral" label="Not assigned" title={r.not_assigned_reason ?? "Wasn't in the batch for this assignment"} />
          ) : (
            <StatusBadge status={past ? "missing" : "neutral"} label={past ? "Missing" : "Not submitted yet"} />
          )}
          {r.is_late && <StatusBadge status="late" label={`Late · −${r.late_penalty_pct}%`} />}
        </div>
      ),
    },
    {
      key: "ai",
      header: "AI marks",
      align: "right",
      sortValue: (r) => r.total_ai,
      hideOnMobile: true,
      cell: (r) => (r.has_ai && r.total_ai !== null ? <span className="tabular-nums whitespace-nowrap">{outOf(r.total_ai)}</span> : <span className="text-muted-foreground">–</span>),
    },
    {
      key: "final",
      header: "Final marks",
      align: "right",
      sortValue: (r) => r.total_final,
      cell: (r) =>
        r.total_final !== null ? (
          <span className="tabular-nums whitespace-nowrap font-medium" title={r.released_at ? "Released" : "Reviewed, not released yet"}>
            {outOf(r.total_final)}
          </span>
        ) : (
          <span className="text-muted-foreground">–</span>
        ),
    },
    {
      key: "attention",
      header: "Needs attention",
      sortValue: (r) => attentionReason(r) ?? "",
      className: "min-w-[96px] max-w-[130px]",
      cell: (r) => {
        const why = attentionReason(r);
        return why ? <span className="text-[13px] text-status-warning-fg" data-testid="attention-reason">{why}</span> : <span className="text-muted-foreground">–</span>;
      },
    },
    {
      key: "submitted_at",
      header: "Submitted",
      sortValue: (r) => r.submitted_at ?? "",
      hideOnMobile: true,
      cell: (r) =>
        r.submitted_at ? (
          // Date and time on two lines so the action column fits at 1280; the receipt code stays one hover away.
          <div className="whitespace-nowrap text-[13px] tabular-nums" title={`Receipt #${r.receipt_code}`}>
            {formatWhen(r.submitted_at)
              .split(", ")
              .map((part, i) => (
                <div key={i} className={i ? "text-meta" : undefined}>{part}</div>
              ))}
            {r.attempts > 1 && <div className="text-meta">{r.attempts} attempts</div>}
          </div>
        ) : (
          <span className="text-muted-foreground">–</span>
        ),
    },
    {
      key: "action",
      header: "",
      align: "right",
      // Sticky so the row action stays in view even when a narrow screen scrolls the table sideways.
      className: "sticky right-0 bg-card",
      cell: (r) =>
        !r.submission_id ? null : (
          <Button
            size="sm"
            variant={r.bucket ? "default" : "outline"}
            className="whitespace-nowrap"
            onClick={(e) => {
              e.stopPropagation();
              open(r);
            }}
          >
            {r.bucket ? "Open review" : "View"}
          </Button>
        ),
    },
  ];

  const line = [
    `${sm.submitted} of ${sm.eligible} submitted`,
    plural(sm.reviewed, "reviewed", "reviewed"),
    plural(sm.released, "released", "released"),
    sm.closer_look ? `${sm.closer_look} ${sm.closer_look === 1 ? "needs" : "need"} a closer look` : null,
    notAssigned ? `${notAssigned} not assigned` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <DataTable
        title={
          <span className="flex flex-col gap-0.5">
            <span>Submissions</span>
            <span className="text-meta font-normal tabular-nums" data-testid="submissions-summary">
              {line}
            </span>
          </span>
        }
        headerAction={
          // Round 12B #10: release what is ready, through the same confirm as the review queue.
          <BulkRelease assignmentId={assignmentId} deadline={q.data.deadline} concernDays={q.data.concern_window_days} />
        }
        columns={columns}
        rows={rows}
        rowKey={(r) => r.student_id}
        searchText={(r) =>
          `${r.name} ${r.email} ${r.cohort_name} ${r.receipt_code ?? ""}`
        }
        searchPlaceholder="Search students"
        empty="No students are enrolled in this assignment's batches yet."
        onRowClick={open}
      />
      <SubmissionPanel submissionId={openId} assignmentId={assignmentId} onClose={() => setOpenId(null)} />
    </>
  );
}
