import { useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export interface Column<T> {
  key: string
  header: string
  /** Cell content; defaults to String(row[key]) */
  cell?: (row: T) => ReactNode
  /** Value used for sorting; omit to make the column unsortable */
  sortValue?: (row: T) => string | number | null | undefined
  align?: 'left' | 'right' | 'center'
  className?: string
  /** Hide below the md breakpoint (keeps tables usable on small screens) */
  hideOnMobile?: boolean
}

interface Props<T> {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  /** Text the search box matches against; omit to hide the search box */
  searchText?: (row: T) => string
  searchPlaceholder?: string
  initialSort?: { key: string; dir: 'asc' | 'desc' }
  /** Shown when there are no rows at all */
  empty?: ReactNode
  /** Extra controls next to the search box (filters, bulk actions) */
  toolbar?: ReactNode
  /** Section title shown inside the card, above the table */
  title?: ReactNode
  /** Link or button on the right of the title, e.g. "View all" */
  headerAction?: ReactNode
  className?: string
  /** Optional: rows are already narrowed by the caller's own filters; with onClearFilters, "no matches" offers to clear them */
  filtersActive?: boolean
  onClearFilters?: () => void
}

/** Dense, clean table with sorting, text filter and row click (CLAUDE.md §17). */
export default function DataTable<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  searchText,
  searchPlaceholder = 'Search',
  initialSort,
  empty,
  toolbar,
  title,
  headerAction,
  className,
  filtersActive,
  onClearFilters,
}: Props<T>) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState(initialSort ?? null)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    let out = q && searchText ? rows.filter((r) => searchText(r).toLowerCase().includes(q)) : rows
    const col = sort && columns.find((c) => c.key === sort.key)
    if (col?.sortValue) {
      const dir = sort!.dir === 'asc' ? 1 : -1
      out = [...out].sort((a, b) => {
        const va = col.sortValue!(a)
        const vb = col.sortValue!(b)
        if (va == null && vb == null) return 0
        if (va == null) return 1
        if (vb == null) return -1
        return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * dir
      })
    }
    return out
  }, [rows, query, sort, columns, searchText])

  function toggleSort(key: string) {
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))
  }

  if (rows.length === 0 && empty) return <>{empty}</>

  const alignClass = (a?: string) => (a === 'right' ? 'text-right' : a === 'center' ? 'text-center' : 'text-left')

  return (
    <div className={cn('overflow-hidden rounded-xl border bg-card', className)}>
      {(title || headerAction) && (
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-2">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {headerAction && <div className="ml-auto text-sm">{headerAction}</div>}
        </div>
      )}
      {(searchText || toolbar) && (
        <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
          {searchText && (
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={searchPlaceholder}
                placeholder={searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 pl-8"
              />
            </div>
          )}
          {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b">
              {columns.map((c) => {
                const active = sort?.key === c.key
                const Icon = !active ? ArrowUpDown : sort!.dir === 'asc' ? ArrowUp : ArrowDown
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn(
                      'h-10 px-3 text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-5 last:pr-5',
                      alignClass(c.align),
                      c.hideOnMobile && 'hidden md:table-cell',
                      c.className,
                    )}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.key)}
                        className={cn('inline-flex items-center gap-1 hover:text-foreground', active && 'text-foreground')}
                      >
                        {c.header}
                        <Icon className={cn('size-3.5', !active && 'opacity-40')} />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={rowKey(row)}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                onKeyDown={
                  onRowClick
                    ? (e) => {
                        if (e.key === 'Enter') onRowClick(row)
                      }
                    : undefined
                }
                className={cn(
                  'border-b last:border-0',
                  onRowClick && 'cursor-pointer hover:bg-background focus-visible:bg-background focus-visible:outline-offset-[-2px]',
                )}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn(
                      'h-12 px-3 py-2 align-middle first:pl-5 last:pr-5',
                      alignClass(c.align),
                      c.hideOnMobile && 'hidden md:table-cell',
                      c.className,
                    )}
                  >
                    {c.cell ? c.cell(row) : String((row as Record<string, unknown>)[c.key] ?? '')}
                  </td>
                ))}
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="text-meta px-3 py-8 text-center">
                  {query ? `No matches for "${query}".` : 'Nothing matches these filters.'}
                  {onClearFilters && (query || filtersActive) && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="font-semibold text-link underline-offset-2 hover:underline"
                        onClick={() => {
                          setQuery('')
                          onClearFilters()
                        }}
                      >
                        Clear filters
                      </button>
                    </>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
