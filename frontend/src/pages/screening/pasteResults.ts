// Pure helpers for pasting results from Excel (tab-separated) or a CSV snippet.

export type Target = 'ignore' | 'run' | 'well' | 'plate' | `resp:${string}`

export interface Issue {
  run: number | null
  response: string | null
  level: 'error' | 'warning'
  message: string
}

export interface BulkResult {
  updated: number
  errors: string[]
  issues: Issue[]
  dry_run: boolean
}

export interface BulkRow {
  line: number
  run?: string
  well?: string
  plate?: string
  results: Record<string, string>
}

/** Cells of pasted text. Excel sends tabs; a CSV snippet uses ; or , (only when there are no tabs). */
export function parseGrid(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  if (!lines.length) return []
  // commas only when a header row has words in it: without one, "85,5" is a decimal comma
  const sep = text.includes('\t') ? '\t' : lines[0].includes(';') ? ';' : lines[0].includes(',') && /[a-z]{2}/i.test(lines[0]) ? ',' : '\t'
  return lines.map((l) => l.split(sep).map((c) => c.trim()))
}

const looksNumeric = (s: string) => s === '' || /^-?\d+([.,]\d+)?\s*%?$/.test(s) || /^[A-P]\d{1,2}$/i.test(s)

/** A first row with any word in it (not a number or a well like B3) is a header. */
export function hasHeader(grid: string[][]): boolean {
  return grid.length > 0 && grid[0].some((c) => !looksNumeric(c))
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** Guess what each column is, from its header, the saved mapping, or nothing. */
export function guessTargets(
  header: string[] | null,
  ncols: number,
  responses: { id: string; name: string; unit: string }[],
  saved: Record<string, Target> = {},
): Target[] {
  const out: Target[] = []
  for (let i = 0; i < ncols; i++) {
    const h = header ? norm(header[i] ?? '') : ''
    if (h && saved[h]) {
      out.push(saved[h])
      continue
    }
    if (['run', 'run #', '#', 'run no', 'run number', 'entry'].includes(h)) out.push('run')
    else if (['well', 'position', 'vial'].includes(h)) out.push('well')
    else if (h === 'plate') out.push('plate')
    else {
      const r = responses.find((x) => h && (norm(x.name) === h || norm(`${x.name} (${x.unit})`) === h || (h.startsWith(norm(x.name)) && h.length <= x.name.length + 6)))
      out.push(r ? `resp:${r.id}` : 'ignore')
    }
  }
  // used twice: keep the first
  const seen = new Set<string>()
  return out.map((t) => {
    if (t === 'ignore') return t
    if (seen.has(t)) return 'ignore'
    seen.add(t)
    return t
  })
}

/** Rows for POST bulk-results from a grid and its column targets. */
export function toRows(grid: string[][], targets: Target[], header: boolean): BulkRow[] {
  return grid.slice(header ? 1 : 0).map((cells, i) => {
    const row: BulkRow = { line: i + (header ? 2 : 1), results: {} }
    targets.forEach((t, j) => {
      const v = cells[j] ?? ''
      if (t === 'run') row.run = v
      else if (t === 'well') row.well = v
      else if (t === 'plate') row.plate = v
      else if (t.startsWith('resp:')) row.results[t.slice(5)] = v
    })
    return row
  })
}

/** Pasting into a cell: rows go down the runs as shown, columns go right across the responses. */
export function rowsFromCellPaste(
  grid: string[][],
  runIndices: number[],
  startRun: number,
  responseIds: string[],
  startResp: number,
): { rows: BulkRow[]; dropped: number } {
  let dropped = 0
  const rows: BulkRow[] = []
  grid.forEach((cells, i) => {
    const run = runIndices[startRun + i]
    if (run === undefined) {
      dropped++
      return
    }
    const results: Record<string, string> = {}
    cells.forEach((v, j) => {
      const rid = responseIds[startResp + j]
      if (rid) results[rid] = v
      else if (v !== '') dropped++
    })
    rows.push({ line: i + 1, run: String(run), results })
  })
  return { rows, dropped }
}
