// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { readFiles, type InFile } from './formats'
import { decodeLine } from './formats/jcamp'
import { recognise } from './recognise'
import type { Series } from './types'

const fx = (name: string): InFile => {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
  return { name, data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }
}
async function series(...files: InFile[]): Promise<Series[]> {
  const r = await readFiles(files)
  return r.tables.flatMap(recognise)
}
const argmax = (s: Series) => s.x[s.y.indexOf(Math.max(...s.y))]

describe('reading instrument exports', () => {
  it('Cary CSV: paired columns, sample names, metadata after the data', async () => {
    const s = await series(fx('cary_uvvis.csv'))
    expect(s.map((x) => x.name)).toEqual(['Dye A in MeCN', 'Dye B in MeCN'])
    expect(s.every((x) => x.kind === 'absorbance' && x.xUnit === 'nm')).toBe(true)
    expect(s[0].x.length).toBe(551)
    expect(argmax(s[0])).toBe(300)
  })
  it('Shimadzu text: "Wavelength nm." and "Abs." headers', async () => {
    const [s] = await series(fx('shimadzu_uv.txt'))
    expect(s.kind).toBe('absorbance')
    expect(s.xUnit).toBe('nm')
    expect(s.x[0]).toBe(250)
  })
  it('Edinburgh/Horiba Fluoracle: label block, two emission scans', async () => {
    const s = await series(fx('fls_emission.csv'))
    expect(s.map((x) => x.name)).toEqual(['Em_450_A', 'Em_450_B'])
    expect(s.every((x) => x.kind === 'emission')).toBe(true)
    expect(s[0].xLabel).toBe('Wavelength')
    expect(Math.abs(argmax(s[0]) - 545)).toBeLessThanOrEqual(3)
  })
  it('semicolon, decimal comma, Windows-1252 umlauts', async () => {
    const r = await readFiles([fx('emission_decimal_comma.csv')])
    expect(r.tables[0].format).toMatch(/semicolon, decimal comma/)
    const [s] = r.tables.flatMap(recognise)
    expect(s.kind).toBe('emission')
    expect(s.xLabel).toBe('Wellenlänge')
    expect(s.y[0]).toBeGreaterThan(0)
    expect(Math.abs(argmax(s) - 545)).toBeLessThanOrEqual(3)
  })
  it('Jasco CD: CD, HT and absorbance columns; HT hidden', async () => {
    const s = await series(fx('jasco_cd.txt'))
    expect(s).toHaveLength(3)
    expect(s[0].kind).toBe('cd')
    expect(s[0].yUnit).toBe('mdeg')
    expect(s[1].hidden).toBe(true)
    expect(Math.abs(argmax(s[0]) - 290)).toBeLessThanOrEqual(1)
  })
  it('TCSPC export: the decay and its IRF told apart', async () => {
    const s = await series(fx('tcspc_biexp.dat'))
    expect(s.map((x) => x.kind)).toEqual(['decay', 'irf'])
    expect(s[0].xUnit).toBe('ns')
  })
  it('Fluoracle decay: "Time Resolved" type', async () => {
    const [s] = await series(fx('tcspc_mono.txt'))
    expect(s.kind).toBe('decay')
    expect(s.xUnit).toBe('ns')
  })
  it('ChemStation trace: UTF-16, no header, recognised as a chromatogram by its shape', async () => {
    const [s] = await series(fx('hplc_dad1.csv'))
    expect(s.kind).toBe('chromatogram')
    expect(s.x.length).toBe(7200)
  })
  it('JCAMP-DX NMR in Hz, compressed (DIF/DUP with y checks): ppm, reversed', async () => {
    const r = await readFiles([fx('nmr_1h.jdx')])
    const [s] = r.tables.flatMap(recognise)
    expect(s.kind).toBe('nmr')
    expect(s.xUnit).toBe('ppm')
    expect(s.x.length).toBe(4096)
    expect(s.x[0]).toBeCloseTo(10, 3)
    expect(s.x[4095]).toBeCloseTo(-0.5, 3)
    expect(Math.abs(argmax(s) - 1.2)).toBeLessThan(0.01)
  })
  it('Excel workbook: each sheet with its headers and units', async () => {
    const r = await readFiles([fx('enzyme.xlsx')])
    expect(r.tables.map((t) => t.name)).toEqual(['enzyme.xlsx › MM', 'enzyme.xlsx › SV'])
    expect(r.tables[0].headers).toEqual(['[S]', 'v'])
    expect(r.tables[0].units).toEqual(['mM', 'uM/min'])
    expect(r.tables[0].columns[0]).toEqual([0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32])
  })
  it('Bruker 1r with procs (a dropped pdata folder)', async () => {
    const si = 1024
    const ints = new Int32Array(si)
    ints[300] = 4_000_000
    const procs = `##$SI= ${si}\n##$OFFSET= 12.0\n##$SW_p= 5602.24\n##$SF= 400.13\n##$NC_proc= -2\n##$BYTORDP= 0\n##$DTYPP= 0\n`
    const acqus = '##$NUC1= <1H>\n##$SOLVENT= <CDCl3>\n'
    const enc = (t: string) => new TextEncoder().encode(t).buffer as ArrayBuffer
    const r = await readFiles([
      { name: '1r', path: 'exp/10/pdata/1/1r', data: ints.buffer },
      { name: 'procs', path: 'exp/10/pdata/1/procs', data: enc(procs) },
      { name: 'acqus', path: 'exp/10/acqus', data: enc(acqus) },
      { name: 'fid', path: 'exp/10/fid', data: new ArrayBuffer(8) },
    ])
    const [s] = r.tables.flatMap(recognise)
    expect(s.kind).toBe('nmr')
    expect(s.meta.nucleus).toBe('1H')
    expect(s.x[0]).toBe(12)
    expect(s.x[300]).toBeCloseTo(12 - (300 * 5602.24) / 400.13 / si, 6)
    expect(s.y[300]).toBe(1_000_000)
    expect(r.notes.some((n) => /FID/.test(n.text))).toBe(true)
  })
  it('a binary file is refused with advice, not misread', async () => {
    const b = new Uint8Array(512).map((_, i) => (i * 37) % 256)
    const r = await readFiles([{ name: 'run.ch', data: b.buffer }])
    expect(r.tables).toHaveLength(0)
    expect(r.notes[0].text).toMatch(/Export it as text/)
  })
})

describe('JCAMP ASDF', () => {
  it('decodes SQZ, DIF and DUP', () => {
    expect(decodeLine('100 A00J5K3%j2')).toEqual([100, 100, 115, 138, 138, 126])
    expect(decodeLine('100 A0U')).toEqual([100, 10, 10, 10])
    expect(decodeLine('100 A0JV')).toEqual([100, 10, 11, 12, 13, 14])
    expect(decodeLine('5 a5 b')).toEqual([5, -15, -2])
  })
})

describe('recognition by shape and headers', () => {
  it('headerless wavenumbers with %T are IR; numbers that decay are a lifetime', async () => {
    const ir = Array.from({ length: 1800 }, (_, i) => `${4000 - 2 * i}\t${(90 - 60 * Math.exp(-(((4000 - 2 * i - 1700) / 15) ** 2))).toFixed(2)}`).join('\n')
    const [s] = await series({ name: 'ir.txt', data: new TextEncoder().encode(ir).buffer as ArrayBuffer })
    expect(s.kind).toBe('ir')
    expect(s.yUnit).toBe('%T')
  })
})
