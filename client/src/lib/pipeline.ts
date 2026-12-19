import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import { isSettled, sortEvents, type EventsResponse } from './pipelineSteps'

export * from './pipelineSteps'

/**
 * Polls GET /submissions/:id/events?after=<last id>: every 2 s, every 10 s while the tab is hidden
 * or while waiting for evaluation, and not at all once the submission has settled.
 */
export function useSubmissionEvents(id: string | undefined) {
  const [data, setData] = useState<EventsResponse | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const lastId = useRef(0)

  useEffect(() => {
    if (!id) return
    let stop = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let inFlight = false
    lastId.current = 0
    setData(null)
    setError(null)

    const tick = async () => {
      if (inFlight) return
      inFlight = true
      clearTimeout(timer)
      let status: string | undefined
      let latest = true
      let failed = false
      try {
        const r = await api<EventsResponse>(`/submissions/${id}/events?after=${lastId.current}`)
        if (stop) return
        if (r.events.length) lastId.current = r.events[r.events.length - 1].id
        setData((prev) => ({ ...r, events: sortEvents([...(prev?.events ?? []), ...r.events]) }))
        setError(null)
        status = r.status
        latest = r.is_latest
      } catch (e) {
        if (stop) return
        setError(e as Error)
        failed = true
      } finally {
        inFlight = false
      }
      if (stop) return
      if (!failed && isSettled(status, latest)) {
        settled = true
        return
      }
      const slow = document.hidden || failed || status === 'ready_for_evaluation'
      timer = setTimeout(tick, slow ? 10_000 : 2_000)
    }
    const onVisible = () => {
      if (!document.hidden && !stop && !settled) void tick()
    }
    void tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [id])

  return { data, error }
}


