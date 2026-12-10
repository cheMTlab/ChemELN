import { describe, expect, it } from 'vitest'
import { guessTargets, hasHeader, parseGrid, rowsFromCellPaste, toRows } from './pasteResults'

const R = [
  { id: 'y', name: 'Yield', unit: '%' },
  { id: 'ee', name: 'ee', unit: '%' },
]

describe('pasting results', () => {
  it('reads Excel tabs, CSV with a header, and decimal commas', () => {
    expect(parseGrid('Run\tYield (%)\r\n1\t85,5\r\n2\t70\r\n')).toEqual([['Run', 'Yield (%)'], ['1', '85,5'], ['2', '70']])
    expect(parseGrid('run,yield\n1,85')).toEqual([['run', 'yield'], ['1', '85']])
    expect(parseGrid('85,5\n70,1')).toEqual([['85,5'], ['70,1']])
    expect(parseGrid('run;yield\n1;85,5')).toEqual([['run', 'yield'], ['1', '85,5']])
  })

  it('spots a header and maps columns by name, then by the saved mapping', () => {
    const g = parseGrid('Run\tWell\tYield (%)\tComment\n1\tA1\t85\tok')
    expect(hasHeader(g)).toBe(true)
    expect(hasHeader(parseGrid('1\tA1\t85'))).toBe(false)
    expect(guessTargets(g[0], 4, R)).toEqual(['run', 'well', 'resp:y', 'ignore'])
    expect(guessTargets(['Entry', 'HPLC yield'], 2, R, { 'hplc yield': 'resp:y' })).toEqual(['run', 'resp:y'])
    expect(guessTargets(['yield', 'yield'], 2, R)).toEqual(['resp:y', 'ignore'])
  })

  it('builds rows for the server', () => {
    const g = parseGrid('Run\tYield\n3\t85\n4\t')
    expect(toRows(g, ['run', 'resp:y'], true)).toEqual([
      { line: 2, run: '3', results: { y: '85' } },
      { line: 3, run: '4', results: { y: '' } },
    ])
  })

  it('pastes a block into the table: down the runs, across the responses', () => {
    const { rows, dropped } = rowsFromCellPaste(parseGrid('80\t90\n70\t95\n60\t99'), [5, 2, 7], 1, ['y', 'ee'], 0)
    expect(rows).toEqual([
      { line: 1, run: '2', results: { y: '80', ee: '90' } },
      { line: 2, run: '7', results: { y: '70', ee: '95' } },
    ])
    expect(dropped).toBe(1) // one row past the last run
  })
})
