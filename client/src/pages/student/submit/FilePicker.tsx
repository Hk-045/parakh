import { useRef } from 'react'
import { FileText, Upload, X } from 'lucide-react'
import { formatBytes } from '@/lib/assignments'
import { withMime } from '@/lib/student'
import { Button } from '@/components/ui/button'

interface Props {
  files: File[]
  onChange: (files: File[]) => void
  exts: string[]
  maxFiles: number
  label: string
  /** Round 14 B8: the guidance line above already names the formats, so the drop zone doesn't repeat them */
  hideLabel?: boolean
  disabled?: boolean
}

/** Pick or drop files; shows each as a row with size and Replace / Remove. */
export default function FilePicker({ files, onChange, exts, maxFiles, label, disabled, hideLabel }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const accept = exts.map((e) => `.${e}`).join(',')
  const add = (list: FileList | null) => {
    if (!list?.length) return
    const picked = Array.from(list).map(withMime)
    onChange(maxFiles === 1 ? picked.slice(0, 1) : [...files, ...picked].slice(0, maxFiles))
    if (input.current) input.current.value = ''
  }
  return (
    <div className="flex flex-col gap-2" data-field="files">
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={maxFiles > 1}
        className="sr-only"
        aria-label={`Choose ${label}`}
        onChange={(e) => add(e.target.files)}
        disabled={disabled}
      />
      {files.map((f, i) => (
        <div key={`${f.name}-${i}`} className="flex items-center gap-3 rounded-[10px] border border-[#BFD8C8] bg-[#EEF5F0] px-4 py-3">
          <FileText className="size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold" title={f.name}>
              {f.name}
            </div>
            <div className="text-meta">{formatBytes(f.size)}</div>
          </div>
          {maxFiles === 1 ? (
            <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={disabled}>
              Replace
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${f.name}`} onClick={() => onChange(files.filter((_, j) => j !== i))} disabled={disabled}>
              <X className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {files.length < maxFiles && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            add(e.dataTransfer.files)
          }}
          className="flex flex-col items-center gap-1.5 rounded-[10px] border border-dashed bg-card px-4 py-6 text-center transition-colors hover:border-link/60 disabled:opacity-60"
        >
          <Upload className="size-5 text-link" />
          <span className="font-medium">{files.length ? 'Add another file' : 'Choose a file'}</span>
          <span className="text-meta">{hideLabel ? 'or drop it here' : <>or drop it here · {label}</>}</span>
        </button>
      )}
    </div>
  )
}
