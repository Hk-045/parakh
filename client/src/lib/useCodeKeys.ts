import { useRef, type KeyboardEvent } from 'react'

const INDENT = '  '

/**
 * Replaces [from, to) of the box with `text` the way typing would: execCommand keeps Ctrl+Z working and
 * fires a native `input` event, so StableTextarea's listener (React state + the device draft) sees it.
 * Falls back to setRangeText + a dispatched input event where execCommand is not supported.
 */
function replaceRange(el: HTMLTextAreaElement, from: number, to: number, text: string) {
  el.setSelectionRange(from, to)
  let ok = false
  try {
    ok = document.execCommand('insertText', false, text)
  } catch {
    ok = false
  }
  if (!ok || el.value.slice(from, from + text.length) !== text) {
    el.setRangeText(text, from, to, 'end')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

/** The full lines a selection touches: [start of first line, end of last line). A selection ending at a line start leaves that line out. */
function lineBlock(v: string, start: number, end: number) {
  const from = v.lastIndexOf('\n', start - 1) + 1
  const last = end > start && v[end - 1] === '\n' ? end - 1 : end
  const nl = v.indexOf('\n', last)
  return { from, to: nl === -1 ? v.length : nl }
}

/**
 * Round 13.1: code-editor keys for a plain textarea (the student's SQL boxes).
 * Tab indents (2 spaces, or every selected line), Shift+Tab outdents, Enter keeps the line's indent.
 * Esc lets the next Tab leave the box, so keyboard users are never trapped.
 * onKeyDown reports whether it handled the key; onFocus forgets an old Esc.
 */
export function useCodeKeys() {
  const escaped = useRef(false)

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    const el = e.currentTarget
    if (e.nativeEvent.isComposing) return false
    if (e.key === 'Escape') {
      escaped.current = true
      return false
    }
    if (e.key === 'Tab' && escaped.current) {
      escaped.current = false
      return false // default: focus moves on
    }
    if (e.key !== 'Shift') escaped.current = false
    if (e.altKey || e.ctrlKey || e.metaKey) return false

    const v = el.value
    const start = el.selectionStart
    const end = el.selectionEnd

    if (e.key === 'Tab') {
      e.preventDefault()
      const multi = v.slice(start, end).includes('\n')
      if (!e.shiftKey && !multi) {
        replaceRange(el, start, end, INDENT)
        return true
      }
      const { from, to } = lineBlock(v, start, end)
      const lines = v.slice(from, to).split('\n')
      let firstDelta = 0
      const next = lines.map((line, i) => {
        if (!e.shiftKey) {
          if (i === 0) firstDelta = INDENT.length
          return INDENT + line
        }
        const cut = line.match(/^ {0,2}/)![0].length
        if (i === 0) firstDelta = -cut
        return line.slice(cut)
      })
      const text = next.join('\n')
      if (text === v.slice(from, to)) return true
      replaceRange(el, from, to, text)
      const total = text.length - (to - from)
      // Keep the same lines selected (or the cursor on its line), shifted by the indent change.
      const s = Math.max(from, start + firstDelta)
      el.setSelectionRange(start === end ? s : multi ? from : s, Math.max(s, end + total))
      return true
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      const lineStart = v.lastIndexOf('\n', start - 1) + 1
      const indent = v.slice(lineStart, start).match(/^[ \t]*/)![0]
      if (!indent) return false
      e.preventDefault()
      replaceRange(el, start, end, '\n' + indent)
      return true
    }
    return false
  }
  const onFocus = () => {
    escaped.current = false
  }
  return { onKeyDown, onFocus }
}
