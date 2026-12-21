import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { formatWhen } from "@/lib/student";
import DataTable, { type Column } from "@/components/DataTable";
import StatusBadge from "@/components/StatusBadge";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import SubmissionPanel from "./SubmissionPanel";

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
}

const IN_PROGRESS = ["submitted", "processing"];

/** Per-student status on a published assignment (CLAUDE.md §5 Faculty: assignment detail). */
export default function SubmissionsCard({
  assignmentId,
}: {
  assignmentId: string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["faculty", "assignment", assignmentId, "submissions"],
    queryFn: () =>
      api<{ deadline: string; students: Row[] }>(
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
  const rows = q.data.students;
  // Counts: eligible students only (a late joiner is "Not assigned", not missing), each student once.
  const expected = rows.filter((r) => r.eligible !== false);
  const submitted = expected.filter((r) => r.submission_id).length;
  const past = Date.now() > new Date(q.data.deadline).getTime();
  const manual = rows.filter((r) => r.status === "needs_manual_review").length;

  const columns: Column<Row>[] = [
    {
      key: "name",
      header: "Student",
      sortValue: (r) => r.name,
      cell: (r) => (
        <div className="min-w-0">
          <div className="font-medium">{r.name}</div>
          <div className="text-meta truncate">{r.email}</div>
        </div>
      ),
    },
    {
      key: "cohort",
      header: "Batch",
      sortValue: (r) => r.cohort_name,
      cell: (r) => r.cohort_name,
      hideOnMobile: true,
    },
    {
      key: "status",
      header: "Status",
      sortValue: (r) => r.status ?? "",
      cell: (r) => (
        <div className="flex flex-col items-start gap-1">
          <div className="flex flex-wrap gap-1.5">
            {r.status ? (
              <StatusBadge status={r.status} />
            ) : r.eligible === false ? (
              <StatusBadge status="neutral" label="Not assigned" title={r.not_assigned_reason ?? "Wasn't in the batch for this assignment"} />
            ) : (
              <StatusBadge
                status={past ? "missing" : "neutral"}
                label={past ? "Missing" : "Not submitted"}
              />
            )}
            {r.is_late && (
              <StatusBadge
                status="late"
                label={`Late · −${r.late_penalty_pct}%`}
              />
            )}
          </div>
          {r.status === "needs_manual_review" && r.manual_review_reason && (
            <span className="text-meta max-w-xs">{r.manual_review_reason}</span>
          )}
        </div>
      ),
    },
    {
      key: "submitted_at",
      header: "Submitted",
      sortValue: (r) => r.submitted_at ?? "",
      hideOnMobile: true,
      cell: (r) =>
        r.submitted_at ? (
          <div className="tabular-nums">
            {formatWhen(r.submitted_at)}
            <div className="text-meta">
              #{r.receipt_code}
              {r.attempts > 1 ? ` · ${r.attempts} attempts` : ""}
            </div>
          </div>
        ) : (
          <span className="text-muted-foreground">–</span>
        ),
    },
  ];

  return (
    <>
      <DataTable
        title={
          <span>
            Submissions{" "}
            <span className="text-meta font-normal tabular-nums">
              {submitted} / {expected.length} submitted
              {manual ? ` · ${manual} need manual review` : ""}
            </span>
          </span>
        }
        columns={columns}
        rows={rows}
        rowKey={(r) => r.student_id}
        searchText={(r) =>
          `${r.name} ${r.email} ${r.cohort_name} ${r.receipt_code ?? ""}`
        }
        searchPlaceholder="Search students"
        empty="No students are enrolled in this assignment's batches yet."
        onRowClick={(r) => r.submission_id && setOpenId(r.submission_id)}
      />
      <SubmissionPanel submissionId={openId} assignmentId={assignmentId} onClose={() => setOpenId(null)} />
    </>
  );
}
