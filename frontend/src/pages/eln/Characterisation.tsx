/** Product characterisation: every common technique, calculated values, and a ready-to-paste SI paragraph. */
import { ActionIcon, Badge, Box, Button, Card, Group, Menu, Modal, NumberInput, Select, SimpleGrid, Stack, Text, Textarea, TextInput, Tooltip } from '@mantine/core'
import { IconChartLine, IconCheck, IconCopy, IconPlus, IconX } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { type ReactNode, useEffect, useMemo, useState } from 'react'

import { post } from '../../api/client'
import type { Attachment, Component } from '../../api/modules'
import { notifyOk } from '../../components/pickers'
import SpectrumViewer, { isSpectrumFile } from '../../components/SpectrumViewer'
import { type Composition, ELECTRON, exactMass, hill, massPercent, parseFormula } from '../../tools/formula'

type Char = Record<string, string>

// --- techniques ----------------------------------------------------------------------------

const NUCLEI = [
  { id: '1h', label: '¹H NMR', html: '<sup>1</sup>H NMR', ratio: 1, el: 'H' },
  { id: '13c', label: '¹³C NMR', html: '<sup>13</sup>C NMR', ratio: 0.25145, el: 'C' },
  { id: '19f', label: '¹⁹F NMR', html: '<sup>19</sup>F NMR', ratio: 0.94077, el: 'F' },
  { id: '31p', label: '³¹P NMR', html: '<sup>31</sup>P NMR', ratio: 0.40481, el: 'P' },
  { id: '11b', label: '¹¹B NMR', html: '<sup>11</sup>B NMR', ratio: 0.32084, el: 'B' },
  { id: '29si', label: '²⁹Si NMR', html: '<sup>29</sup>Si NMR', ratio: 0.19867, el: 'Si' },
  { id: '15n', label: '¹⁵N NMR', html: '<sup>15</sup>N NMR', ratio: 0.10136, el: 'N' },
]

type Tech = { id: string; label: string; keys: string[]; defaultOn?: boolean; files?: boolean }
const TECHS: Tech[] = [
  { id: 'physical', label: 'Appearance & melting point', keys: ['appearance', 'mp', 'bp'], defaultOn: true },
  { id: 'tlc', label: 'TLC', keys: ['rf', 'rf_eluent', 'tlc_stain'], defaultOn: true },
  ...NUCLEI.map((n) => ({ id: `nmr_${n.id}`, label: n.label, keys: [`nmr_${n.id}`, `nmr_${n.id}_freq`, `nmr_${n.id}_solvent`], defaultOn: n.id === '1h' || n.id === '13c', files: true })),
  { id: 'hrms', label: 'HRMS', keys: ['hrms_found', 'hrms_ion', 'hrms_adduct', 'hrms_formula', 'hrms'], defaultOn: true, files: true },
  { id: 'lrms', label: 'LRMS / GC-MS', keys: ['lrms'], files: true },
  { id: 'ir', label: 'IR', keys: ['ir', 'ir_method'], defaultOn: true, files: true },
  { id: 'uv', label: 'UV-Vis', keys: ['uv', 'uv_solvent'], files: true },
  { id: 'ea', label: 'Elemental analysis', keys: ['ea_c', 'ea_h', 'ea_n', 'ea_s'] },
  { id: 'alpha', label: 'Optical rotation', keys: ['alpha', 'alpha_c', 'alpha_solvent', 'alpha_t'] },
  { id: 'hplc', label: 'Chiral HPLC / SFC (ee)', keys: ['hplc_column', 'hplc_eluent', 'hplc_flow', 'hplc_nm', 'hplc_tr', 'hplc_ee'], files: true },
  { id: 'xray', label: 'X-ray', keys: ['xray_ccdc'], files: true },
  { id: 'other', label: 'Other', keys: ['other'], defaultOn: true },
]

const SOLVENTS = ['CDCl3', 'DMSO-d6', 'CD3OD', 'CD2Cl2', 'C6D6', 'acetone-d6', 'CD3CN', 'D2O', 'THF-d8', 'toluene-d8', 'TFA-d']
const ADDUCTS: { value: string; label: string; add: Composition; charge: number }[] = [
  { value: 'M+H', label: '[M + H]⁺', add: { H: 1 }, charge: 1 },
  { value: 'M+Na', label: '[M + Na]⁺', add: { Na: 1 }, charge: 1 },
  { value: 'M+K', label: '[M + K]⁺', add: { K: 1 }, charge: 1 },
  { value: 'M+NH4', label: '[M + NH₄]⁺', add: { N: 1, H: 4 }, charge: 1 },
  { value: 'M', label: '[M]⁺˙', add: {}, charge: 1 },
  { value: 'M-H', label: '[M − H]⁻', add: { H: -1 }, charge: -1 },
  { value: 'M+2H', label: '[M + 2H]²⁺', add: { H: 2 }, charge: 2 },
]

const combine = (a: Composition, b: Composition) => {
  const out: Composition = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v
  for (const k of Object.keys(out)) if (out[k] === 0) delete out[k]
  return out
}

export function hrmsCalc(formula: string, adduct: string) {
  const a = ADDUCTS.find((x) => x.value === adduct) ?? ADDUCTS[0]
  let comp: Composition
  try {
    comp = parseFormula(formula)
  } catch {
    return null
  }
  if (!Object.keys(comp).length) return null
  const ion = combine(comp, a.add)
  const mz = (exactMass(ion) - a.charge * ELECTRON) / Math.abs(a.charge)
  return { mz, ionFormula: hill(ion), label: a.label }
}

/** Sum of "nH" integrations in a ¹H NMR string, e.g. "(d, J = 7.6 Hz, 2H)" → 2. */
export function countProtons(text: string) {
  return [...text.matchAll(/(\d+(?:\.\d+)?)\s*H\b/g)].reduce((s, m) => s + Number(m[1]), 0)
}
/** Number of signals in a ¹³C list (counts comma-separated shifts; "128.5 (2C)" counts as 2). */
export function countCarbons(text: string) {
  const body = text.replace(/^[^δ]*δ/, '')
  let n = 0
  for (const part of body.split(/[,;]/)) {
    if (!/\d+\.\d/.test(part)) continue
    const m = part.match(/\((\d+)\s*C\)/)
    n += m ? Number(m[1]) : 1
  }
  return n
}

// --- SI paragraph --------------------------------------------------------------------------

const end = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
const sub = (s: string) => s.replace(/([A-Za-z)])(\d+)/g, '$1<sub>$2</sub>')

export function siParagraph(p: Component, c: Char, formula: string | undefined, number?: number): { text: string; html: string } {
  const T: string[] = []
  const H: string[] = []
  const add = (t: string, h = t) => { T.push(end(t)); H.push(end(h)) }
  const head = `${p.name || 'Product'}${number !== undefined ? ` (${number})` : ''}`
  T.push(`${head}:`)
  H.push(`<b>${head}</b>:`)
  const amount: string[] = []
  if (p.actual_mass_mg) amount.push(`${p.actual_mass_mg >= 1000 ? `${(p.actual_mass_mg / 1000).toFixed(2)} g` : `${Number(p.actual_mass_mg.toPrecision(3))} mg`}`)
  if (p.actual_mass_mg && p.mw) amount.push(`${Number(((p.actual_mass_mg * (p.product_purity ?? 100)) / 100 / p.mw).toPrecision(3))} mmol`)
  if (p.yield_percent !== null && p.yield_percent !== undefined) amount.push(`${Math.round(p.yield_percent)}%`)
  const app = c.appearance ? c.appearance.charAt(0).toUpperCase() + c.appearance.slice(1) : 'Obtained'
  if (c.appearance || amount.length) add(`${app}${amount.length ? ` (${amount.join(', ')})` : ''}`)
  if (c.rf) {
    const extra = [c.rf_eluent, c.tlc_stain].filter(Boolean).join(', ')
    add(`Rf = ${c.rf}${extra ? ` (${extra})` : ''}`, `<i>R</i><sub>f</sub> = ${c.rf}${extra ? ` (${sub(extra)})` : ''}`)
  }
  if (c.mp) add(`Mp ${c.mp}`)
  if (c.bp) add(`Bp ${c.bp}`)
  if (c.alpha) {
    const inner = [c.alpha_c && `c ${c.alpha_c}`, c.alpha_solvent].filter(Boolean).join(', ')
    add(`[α]D${c.alpha_t || '20'} = ${c.alpha}${inner ? ` (${inner})` : ''}`, `[α]<sub>D</sub><sup>${c.alpha_t || '20'}</sup> = ${c.alpha}${inner ? ` (<i>${inner.split(',')[0]}</i>${inner.includes(',') ? `,${sub(inner.split(',').slice(1).join(','))}` : ''})` : ''}`)
  }
  for (const n of NUCLEI) {
    const peaks = c[`nmr_${n.id}`]
    if (!peaks) continue
    const meta = [c[`nmr_${n.id}_freq`] && `${c[`nmr_${n.id}_freq`]} MHz`, c[`nmr_${n.id}_solvent`]].filter(Boolean).join(', ')
    const body = peaks.trim().replace(/^δ\s*/, '')
    add(`${n.label}${meta ? ` (${meta})` : ''} δ ${body}`, `${n.html}${meta ? ` (${sub(meta)})` : ''} δ ${body.replace(/\bJ\s*=/g, '<i>J</i> =')}`)
  }
  if (c.ir) add(`IR${c.ir_method ? ` (${c.ir_method})` : ''} ν ${c.ir.replace(/\s*cm.?1\s*$/i, '')} cm−1`, `IR${c.ir_method ? ` (${c.ir_method})` : ''} <i>ν</i> ${c.ir.replace(/\s*cm.?1\s*$/i, '')} cm<sup>−1</sup>`)
  if (c.uv) add(`UV-Vis${c.uv_solvent ? ` (${c.uv_solvent})` : ''} λmax (ε) ${c.uv}`, `UV-Vis${c.uv_solvent ? ` (${sub(c.uv_solvent)})` : ''} <i>λ</i><sub>max</sub> (<i>ε</i>) ${c.uv}`)
  if (c.lrms) add(`LRMS ${c.lrms}`)
  const f = c.hrms_formula || formula
  const calc = f && c.hrms_found ? hrmsCalc(f, c.hrms_adduct || 'M+H') : null
  if (calc) {
    const ion = c.hrms_ion ? ` (${c.hrms_ion})` : ''
    add(`HRMS${ion} m/z: ${calc.label} calcd for ${calc.ionFormula} ${calc.mz.toFixed(4)}; found ${c.hrms_found}`, `HRMS${ion} <i>m/z</i>: ${calc.label.replace('⁺˙', '<sup>+•</sup>').replace('²⁺', '<sup>2+</sup>').replace('⁺', '<sup>+</sup>').replace('⁻', '<sup>−</sup>')} calcd for ${sub(calc.ionFormula)} ${calc.mz.toFixed(4)}; found ${c.hrms_found}`)
  } else if (c.hrms) add(`HRMS ${c.hrms}`)
  if (formula && (c.ea_c || c.ea_h || c.ea_n)) {
    try {
      const pct = massPercent(parseFormula(formula))
      const els = ['C', 'H', 'N', 'S'].filter((e) => pct[e] !== undefined && (e !== 'S' || c.ea_s))
      const calcd = els.map((e) => `${e}, ${pct[e].toFixed(2)}`).join('; ')
      const found = els.map((e) => `${e}, ${c[`ea_${e.toLowerCase()}`] || '—'}`).join('; ')
      add(`Anal. calcd for ${formula}: ${calcd}. Found: ${found}`, `Anal. calcd for ${sub(formula)}: ${calcd}. Found: ${found}`)
    } catch { /* invalid formula */ }
  }
  if (c.hplc_tr || c.hplc_ee) {
    const cond = [c.hplc_column, c.hplc_eluent, c.hplc_flow && `${c.hplc_flow} mL/min`, c.hplc_nm && `${c.hplc_nm} nm`].filter(Boolean).join(', ')
    add(`${c.hplc_ee ? `${c.hplc_ee}% ee, ` : ''}determined by chiral HPLC${cond ? ` (${cond})` : ''}${c.hplc_tr ? `: ${c.hplc_tr}` : ''}`, `${c.hplc_ee ? `${c.hplc_ee}% ee, ` : ''}determined by chiral HPLC${cond ? ` (${cond})` : ''}${c.hplc_tr ? `: ${c.hplc_tr.replace(/t[Rr]/g, '<i>t</i><sub>R</sub>')}` : ''}`)
  }
  if (c.xray_ccdc) add(`CCDC ${c.xray_ccdc} contains the crystallographic data`)
  if (c.other) add(c.other)
  return { text: T.join(' '), html: H.join(' ') }
}

export async function copyRich(text: string, html: string) {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })])
    } else await navigator.clipboard.writeText(text)
    notifyOk('Copied, paste it into Word with formatting')
  } catch {
    await navigator.clipboard?.writeText(text)
    notifyOk('Copied as plain text')
  }
}

export const useFormula = (smiles: string) =>
  useQuery({
    queryKey: ['depict', smiles],
    queryFn: () => post<{ svg: string; formula: string; exact_mass: number }>('/api/chem/analyse/', { structure: smiles }),
    enabled: !!smiles,
    staleTime: Infinity,
    retry: false,
  }).data?.formula

// --- editor --------------------------------------------------------------------------------

function F({ label, k, v, set, save, ph, editable, w, area }: { label: string; k: string; v: Char; set: (c: Char) => void; save: () => void; ph?: string; editable: boolean; w?: number | string; area?: boolean }) {
  if (!editable) return v[k] ? <Box w={w}><Text size="xs" c="dimmed">{label}</Text><Text size="sm" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{v[k]}</Text></Box> : null
  const props = { size: 'xs' as const, label, placeholder: ph, value: v[k] ?? '', onChange: (e: { currentTarget: { value: string } }) => set({ ...v, [k]: e.currentTarget.value }), onBlur: save, w }
  return area ? <Textarea {...props} autosize minRows={1} /> : <TextInput {...props} />
}

function Block({ title, right, children, onRemove }: { title: string; right?: ReactNode; children: ReactNode; onRemove?: () => void }) {
  return (
    <Box p="sm" style={{ border: '1px solid var(--ct-line)', borderRadius: 12 }}>
      <Group justify="space-between" mb={6} wrap="nowrap">
        <Text fw={600} size="sm">{title}</Text>
        <Group gap={4} wrap="nowrap">
          {right}
          {onRemove && <ActionIcon size="sm" variant="subtle" color="gray" onClick={onRemove} aria-label="Hide"><IconX size={13} /></ActionIcon>}
        </Group>
      </Group>
      <Stack gap={6}>{children}</Stack>
    </Box>
  )
}

function Check({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  return (
    <Group gap={4} wrap="nowrap">
      {ok === null ? null : ok ? <IconCheck size={13} color="var(--mantine-color-teal-6)" /> : <IconX size={13} color="var(--mantine-color-orange-6)" />}
      <Text size="11px" c={ok === null ? 'dimmed' : ok ? 'teal' : 'orange'}>{children}</Text>
    </Group>
  )
}

export default function Characterisation({ p, editable, onSave, attachments, number }: { p: Component; editable: boolean; onSave: (c: Char) => void; attachments: Attachment[]; number?: number }) {
  const stored = useMemo(() => (p.characterization ?? {}) as Char, [p.characterization])
  const [v, setV] = useState<Char>(stored)
  useEffect(() => setV(stored), [stored])
  const formula = useFormula(p.smiles)
  const has = (t: Tech) => t.keys.some((k) => v[k]) || !!v[`file_${t.id}`]
  const [added, setAdded] = useState<string[]>([])
  const [hidden, setHidden] = useState<string[]>([])
  const shown = TECHS.filter((t) => (has(t) || ((t.defaultOn || added.includes(t.id)) && !hidden.includes(t.id) && editable)))
  const [viewing, setViewing] = useState<Attachment | null>(null)
  const save = () => {
    const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x !== undefined))
    if (JSON.stringify(clean) !== JSON.stringify(stored)) onSave(clean)
  }
  const setNow = (c: Char) => {
    setV(c)
    const clean = Object.fromEntries(Object.entries(c).filter(([, x]) => x !== '' && x !== undefined))
    if (JSON.stringify(clean) !== JSON.stringify(stored)) onSave(clean)
  }
  const fp = { v, set: setV, save, editable }
  const comp = useMemo(() => { try { return formula ? parseFormula(formula) : null } catch { return null } }, [formula])

  const fileFor = (t: Tech) => {
    if (!t.files) return null
    const id = v[`file_${t.id}`]
    const att = attachments.find((a) => a.id === id)
    if (!editable) return att ? <Button size="compact-xs" variant="subtle" leftSection={<IconChartLine size={13} />} onClick={() => setViewing(att)}>{att.name}</Button> : null
    return (
      <Group gap={4} wrap="nowrap">
        {att && isSpectrumFile(att.name) && <Tooltip label="View spectrum"><ActionIcon size="sm" variant="subtle" onClick={() => setViewing(att)}><IconChartLine size={14} /></ActionIcon></Tooltip>}
        <Select size="xs" w={170} placeholder="Link a data file" clearable value={id ?? null} data={attachments.map((a) => ({ value: a.id, label: `${a.kind ? `${a.kind} · ` : ''}${a.name}` }))} onChange={(x) => setNow({ ...v, [`file_${t.id}`]: x ?? '' })} comboboxProps={{ withinPortal: true }} />
      </Group>
    )
  }

  const block = (t: Tech) => {
    const remove = editable && !has(t) ? () => setHidden([...hidden, t.id]) : undefined
    const nuc = NUCLEI.find((n) => `nmr_${n.id}` === t.id)
    if (nuc) {
      const k = `nmr_${nuc.id}`
      const f1 = Number(v.nmr_1h_freq)
      const suggest = nuc.id !== '1h' && f1 ? String(Math.round(f1 * nuc.ratio)) : '400'
      const expected = comp?.[nuc.el]
      const found = nuc.id === '1h' ? countProtons(v[k] ?? '') : nuc.id === '13c' ? countCarbons(v[k] ?? '') : 0
      return (
        <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}>
          {editable ? (
            <Group gap="xs" align="end" grow>
              <NumberInput size="xs" label="Frequency (MHz)" placeholder={suggest} hideControls value={v[`${k}_freq`] ?? ''} onChange={(x) => setV({ ...v, [`${k}_freq`]: String(x) })} onBlur={save} />
              <Select size="xs" label="Solvent" searchable data={SOLVENTS} value={v[`${k}_solvent`] || null} onChange={(x) => setNow({ ...v, [`${k}_solvent`]: x ?? '' })} placeholder="CDCl3" />
            </Group>
          ) : null}
          <F {...fp} k={k} area label={editable ? 'Signals' : `${v[`${k}_freq`] ? `${v[`${k}_freq`]} MHz` : ''}${v[`${k}_solvent`] ? `, ${v[`${k}_solvent`]}` : ''}`} ph={nuc.id === '1h' ? 'δ 8.05 (d, J = 7.6 Hz, 2H), 7.55 (t, J = 7.4 Hz, 1H), 4.38 (q, J = 7.1 Hz, 2H), 1.39 (t, J = 7.1 Hz, 3H)' : nuc.id === '13c' ? 'δ 166.6, 132.8, 130.5, 129.5, 128.3, 60.9, 14.3' : 'δ …'} />
          {(nuc.id === '1h' || nuc.id === '13c') && v[k] && expected ? (
            <Check ok={nuc.id === '1h' ? Math.abs(found - expected) < 0.01 : found <= expected}>
              {nuc.id === '1h' ? `Integrations add up to ${found} H; the formula has ${expected} H` : `${found} carbon signal(s) listed for ${expected} C (symmetry can reduce the count)`}
            </Check>
          ) : null}
        </Block>
      )
    }
    switch (t.id) {
      case 'physical':
        return (
          <Block key={t.id} title={t.label} onRemove={remove}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
              <F {...fp} k="appearance" label="Appearance" ph="colourless oil, white solid" />
              <Box>
                <F {...fp} k="mp" label="Melting point" ph="121–122 °C (EtOH)" />
                {p.phys?.mp_low != null && (
                  <Text size="10px" c="dimmed" mt={2}>lit. {p.phys.mp_low}{p.phys.mp_high != null && p.phys.mp_high !== p.phys.mp_low ? `–${p.phys.mp_high}` : ''} °C</Text>
                )}
              </Box>
              <Box>
                <F {...fp} k="bp" label="Boiling point" ph="85 °C (12 mbar)" />
                {p.phys?.bp != null && <Text size="10px" c="dimmed" mt={2}>lit. {p.phys.bp} °C{p.phys.bp_pressure_mbar ? ` (${p.phys.bp_pressure_mbar} mbar)` : ''}</Text>}
              </Box>
            </SimpleGrid>
          </Block>
        )
      case 'tlc':
        return (
          <Block key={t.id} title={t.label} onRemove={remove}>
            <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
              <F {...fp} k="rf" label="Rf" ph="0.45" />
              <F {...fp} k="rf_eluent" label="Eluent" ph="hexane/EtOAc 4:1" />
              <F {...fp} k="tlc_stain" label="Visualisation" ph="UV, KMnO4" />
            </SimpleGrid>
          </Block>
        )
      case 'hrms': {
        const calc = hrmsCalc(v.hrms_formula || formula || '', v.hrms_adduct || 'M+H')
        const found = Number(v.hrms_found)
        const ppm = calc && found ? ((found - calc.mz) / calc.mz) * 1e6 : null
        return (
          <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}>
            {editable ? (
              <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
                <Select size="xs" label="Ionisation" data={['ESI', 'APCI', 'APPI', 'EI', 'CI', 'MALDI', 'FD', 'ASAP']} value={v.hrms_ion || null} onChange={(x) => setNow({ ...v, hrms_ion: x ?? '' })} placeholder="ESI" />
                <Select size="xs" label="Ion" data={ADDUCTS.map((a) => ({ value: a.value, label: a.label }))} value={v.hrms_adduct || 'M+H'} onChange={(x) => setNow({ ...v, hrms_adduct: x ?? 'M+H' })} />
                <F {...fp} k="hrms_formula" label="Formula of M" ph={formula || 'C9H10O2'} />
                <F {...fp} k="hrms_found" label="Found m/z" ph="151.0756" />
              </SimpleGrid>
            ) : null}
            {calc ? (
              <Group gap="lg">
                <Text size="sm" ff="ui-monospace, Menlo, monospace">calcd for {calc.ionFormula} <b>{calc.mz.toFixed(4)}</b></Text>
                {ppm !== null && <Check ok={Math.abs(ppm) <= 5}>{ppm >= 0 ? '+' : ''}{ppm.toFixed(1)} ppm {Math.abs(ppm) <= 5 ? '(within 5 ppm)' : '(outside 5 ppm: check the ion or formula)'}</Check>}
              </Group>
            ) : (
              <Text size="xs" c="dimmed">Draw the product or type its formula to calculate the expected m/z.</Text>
            )}
            {v.hrms && <F {...fp} k="hrms" label="Notes (earlier free text)" />}
          </Block>
        )
      }
      case 'lrms':
        return <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}><F {...fp} k="lrms" area label="Peaks" ph="(EI, 70 eV) m/z (%) 150 (M+, 35), 105 (100), 77 (45)" /></Block>
      case 'ir':
        return (
          <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}>
            <Group gap="xs" align="end" wrap="nowrap">
              {editable && <Select size="xs" label="Method" w={110} data={['ATR', 'neat', 'film', 'KBr', 'CHCl3']} value={v.ir_method || null} onChange={(x) => setNow({ ...v, ir_method: x ?? '' })} placeholder="ATR" />}
              <Box style={{ flex: 1 }}><F {...fp} k="ir" label="Bands (cm⁻¹)" ph="2981, 1718, 1271, 1109, 710" /></Box>
            </Group>
          </Block>
        )
      case 'uv':
        return (
          <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
              <F {...fp} k="uv_solvent" label="Solvent" ph="MeCN" />
              <F {...fp} k="uv" label="λmax (ε)" ph="254 (12 400), 310 (3 100) nm" />
            </SimpleGrid>
          </Block>
        )
      case 'ea': {
        let pct: Record<string, number> = {}
        try { pct = formula ? massPercent(parseFormula(formula)) : {} } catch { pct = {} }
        return (
          <Block key={t.id} title={t.label} onRemove={remove}>
            <Text size="xs" c="dimmed">Calculated for {formula || '—'}</Text>
            <SimpleGrid cols={4} spacing="xs">
              {(['C', 'H', 'N', 'S'] as const).map((el) => {
                const k = `ea_${el.toLowerCase()}`
                const calc = pct[el]
                const d = calc !== undefined && v[k] ? Number(v[k]) - calc : null
                return (
                  <Box key={el}>
                    <F {...fp} k={k} label={`${el} found (%)`} ph={calc !== undefined ? calc.toFixed(2) : '—'} />
                    <Text size="10px" c="dimmed">calcd {calc !== undefined ? calc.toFixed(2) : '—'}</Text>
                    {d !== null && <Check ok={Math.abs(d) <= 0.4}>Δ {d >= 0 ? '+' : ''}{d.toFixed(2)}</Check>}
                  </Box>
                )
              })}
            </SimpleGrid>
          </Block>
        )
      }
      case 'alpha':
        return (
          <Block key={t.id} title={t.label} onRemove={remove}>
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
              <F {...fp} k="alpha" label="[α]D" ph="+12.3" />
              <F {...fp} k="alpha_c" label="c (g/100 mL)" ph="1.0" />
              <F {...fp} k="alpha_solvent" label="Solvent" ph="CHCl3" />
              <F {...fp} k="alpha_t" label="T (°C)" ph="20" />
            </SimpleGrid>
          </Block>
        )
      case 'hplc':
        return (
          <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}>
            <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
              <F {...fp} k="hplc_column" label="Column" ph="Chiralpak AD-H" />
              <F {...fp} k="hplc_eluent" label="Eluent" ph="hexane/iPrOH 90:10" />
              <F {...fp} k="hplc_flow" label="Flow (mL/min)" ph="1.0" />
              <F {...fp} k="hplc_nm" label="λ (nm)" ph="254" />
            </SimpleGrid>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
              <F {...fp} k="hplc_tr" label="Retention times" ph="tR (major) = 12.4 min, tR (minor) = 15.1 min" />
              <F {...fp} k="hplc_ee" label="ee (%)" ph="96" />
            </SimpleGrid>
          </Block>
        )
      case 'xray':
        return <Block key={t.id} title={t.label} right={fileFor(t)} onRemove={remove}><F {...fp} k="xray_ccdc" label="CCDC deposition number" ph="2345678" /></Block>
      default:
        return <Block key={t.id} title={t.label} onRemove={remove}><F {...fp} k="other" area label="Notes" ph="Specific rotation, purity by qNMR, DSC, crystal habit…" /></Block>
    }
  }

  const si = siParagraph(p, v, formula, number)
  const missing = TECHS.filter((t) => !shown.includes(t))
  const done = ['nmr_1h', 'nmr_13c', 'hrms'].filter((id) => has(TECHS.find((t) => t.id === id)!)).length

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Group gap={6}>
          <Badge variant="light" color={done === 3 ? 'teal' : 'gray'}>{done}/3 of ¹H, ¹³C, HRMS</Badge>
          {formula && <Badge variant="outline" color="gray" tt="none">{formula}</Badge>}
        </Group>
        {editable && missing.length > 0 && (
          <Menu position="bottom-end" shadow="lg">
            <Menu.Target><Button size="compact-xs" variant="subtle" leftSection={<IconPlus size={13} />}>Add technique</Button></Menu.Target>
            <Menu.Dropdown>
              {missing.map((t) => (
                <Menu.Item key={t.id} onClick={() => { setAdded([...added, t.id]); setHidden(hidden.filter((h) => h !== t.id)) }}>{t.label}</Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}
      </Group>
      {shown.length === 0 && <Text size="sm" c="dimmed">No characterisation data recorded.</Text>}
      {shown.map(block)}
      {si.text.length > (p.name?.length ?? 0) + 8 && (
        <Card withBorder padding="sm" style={{ background: '#fbfbfd' }}>
          <Group justify="space-between" mb={4}>
            <Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>Supporting Information text</Text>
            <Button size="compact-xs" variant="light" leftSection={<IconCopy size={13} />} onClick={() => copyRich(si.text, si.html)}>Copy</Button>
          </Group>
          <Text size="sm" lh={1.6} dangerouslySetInnerHTML={{ __html: si.html }} />
        </Card>
      )}
      <Modal opened={!!viewing} onClose={() => setViewing(null)} size="xl" title={viewing?.name}>
        {viewing && (isSpectrumFile(viewing.name) ? <SpectrumViewer attachmentId={viewing.id} /> : (viewing.file ? <Button component="a" href={viewing.file} target="_blank">Download</Button> : <Text size="sm">Large file, kept at: <code>{viewing.link}</code></Text>))}
      </Modal>
    </Stack>
  )
}
