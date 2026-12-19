import { Loader2, Plus, X } from 'lucide-react'
import { defaultIstDeadline, formatIst, istInputToIso } from '@/lib/deadline'
import { LATE_POLICIES, type FacultyCohort, type LatePolicy } from '@/lib/assignments'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export interface PublishSettings {
  cohortIds: string[]
  /** datetime-local value read as IST, e.g. 2026-12-24T23:59 */
  deadline: string
  latePolicy: LatePolicy
  /** GitHub: flag a missing deployed URL for faculty (off: deploying is only a suggestion) */
  deploymentRequired: boolean
}

/** "YYYY-MM-DDTHH:mm" in IST, 7 days from now at 23:59 (never the browser's own zone) */
export const defaultDeadline = () => defaultIstDeadline()

interface Props {
  cohorts: FacultyCohort[]
  value: PublishSettings
  onChange: (v: PublishSettings) => void
  /** Why publish is blocked, if it is */
  blockedReason: string | null
  publishing: boolean
  onPublish: () => void
  /** Show the "Deployment required" option (GitHub assignments) */
  showDeployment?: boolean
}

export default function PublishBar({ cohorts, value, onChange, blockedReason, publishing, onPublish, showDeployment }: Props) {
  const selected = cohorts.filter((c) => value.cohortIds.includes(c.id))
  const students = new Set(selected.flatMap((c) => c.student_ids)).size
  const deadlineIso = istInputToIso(value.deadline)
  const deadlineOk = !!deadlineIso && Date.parse(deadlineIso) > Date.now() + 5 * 60000
  const reason =
    blockedReason ?? (selected.length === 0 ? 'Pick at least one cohort.' : !deadlineOk ? 'Pick a deadline in the future.' : null)

  const toggle = (id: string, on: boolean) =>
    onChange({ ...value, cohortIds: on ? [...value.cohortIds, id] : value.cohortIds.filter((x) => x !== id) })

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex min-w-0 flex-[2_1_240px] flex-col gap-1.5">
          <span className="text-sm font-medium">Cohorts</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {selected.map((c) => (
              <span key={c.id} className="inline-flex h-8 items-center gap-1 rounded-full bg-status-success-bg pr-1 pl-3 text-[13px] font-medium text-status-success-fg">
                {c.name}
                <button
                  type="button"
                  aria-label={`Remove ${c.name}`}
                  onClick={() => toggle(c.id, false)}
                  className="flex size-6 items-center justify-center rounded-full hover:bg-black/5"
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
            {cohorts.length > selected.length && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    <Plus className="size-4" /> Add cohort
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-72">
                  <DropdownMenuLabel>Your cohorts</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {cohorts.map((c) => (
                    <DropdownMenuCheckboxItem
                      key={c.id}
                      checked={value.cohortIds.includes(c.id)}
                      onCheckedChange={(on) => toggle(c.id, on === true)}
                      onSelect={(e) => e.preventDefault()}
                    >
                      <span className="flex-1">{c.name}</span>
                      <span className="text-meta tabular-nums">{c.student_ids.length}</span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {cohorts.length === 0 && <span className="text-meta">You are not in any cohort yet. Ask an admin to add you.</span>}
          </div>
        </div>
        <div className="flex flex-[1_1_180px] flex-col gap-1.5">
          <Label htmlFor="p-deadline">Deadline (IST)</Label>
          <div className="flex items-center gap-2">
            <Input
              id="p-deadline"
              type="datetime-local"
              value={value.deadline}
              onChange={(e) => onChange({ ...value, deadline: e.target.value })}
              aria-invalid={!deadlineOk}
              aria-describedby="p-deadline-zone"
            />
            <span id="p-deadline-zone" className="shrink-0 text-[13px] font-medium text-muted-foreground" title="India Standard Time, whatever your computer's time zone is">
              IST
            </span>
          </div>
          {deadlineIso && <span className="text-meta">Students see {formatIst(deadlineIso)}</span>}
        </div>
        <div className="flex flex-[1_1_200px] flex-col gap-1.5">
          <Label htmlFor="p-late">Late policy</Label>
          <Select value={value.latePolicy} onValueChange={(v) => onChange({ ...value, latePolicy: v as LatePolicy })}>
            <SelectTrigger id="p-late" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LATE_POLICIES.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {showDeployment && (
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            className="mt-0.5"
            checked={value.deploymentRequired}
            onCheckedChange={(v) => onChange({ ...value, deploymentRequired: v === true })}
          />
          <span>
            Deployment required
            <span className="text-meta block">
              Off: a deployed URL is optional and only suggested in feedback. On: a missing or broken URL is flagged for you.
            </span>
          </span>
        </label>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {reason && <span className="text-meta">{reason}</span>}
        <Button type="button" size="lg" className="h-10 px-5 font-semibold" disabled={!!reason || publishing} onClick={onPublish}>
          {publishing && <Loader2 className="size-4 animate-spin" />}
          Publish to {students} {students === 1 ? 'student' : 'students'}
        </Button>
      </div>
    </div>
  )
}
