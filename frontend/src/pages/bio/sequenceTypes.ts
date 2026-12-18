// What /api/bio/sequence-tools/ returns, and small helpers for showing a sequence.

export interface Feature {
  type: string
  name: string
  start: number
  end: number
  strand: number
}

export interface ProteinProperties {
  length: number
  unknown_residues: number
  mass_da: number
  mass_kda: number
  extinction_reduced: number
  extinction_cystine: number
  a280_1mg_ml: number | null
  cysteines: number
  tryptophans: number
  tyrosines: number
  pi: number | null
  charge_ph7: number
  gravy: number | null
  acidic: number
  basic: number
  composition: { aa: string; name: string; count: number; percent: number }[]
  no_aromatics: boolean
}

export interface PrimerSite {
  strand: number
  matched: number
  tail: number
  end3: number
  start: number
  tm: number | null
}

export interface SequenceReading {
  kind: 'dna' | 'protein'
  name: string
  format: string
  circular: boolean
  features: Feature[]
  definition: string
  records: number
  sequence: string
  protein?: ProteinProperties
  dna?: {
    length: number
    gc_content: number
    tm: number | null
    reverse_complement: string
    counts: Record<'A' | 'C' | 'G' | 'T', number>
    ambiguous: number
    mass_kda_ds: number | null
  }
  frames: { frame: string; strand: number; protein: string }[]
  orfs: {
    strand: number
    aa: number
    nt: number
    start: number
    protein: string
    wraps: boolean
    properties?: ProteinProperties
  }[]
  enzymes: {
    enzyme: string
    site: string
    cuts: number
    positions: number[]
    overhang: string
    type_iis: boolean
  }[]
  sites: { enzyme: string; start: number; strand: number; cut: number; overhang: string }[]
  digest: { length: number; start: number; end: number; ends?: string }[]
  single_cutters: string[]
  non_cutters: string[]
  primers?: {
    forward?: { length: number; gc_content: number; tm: number | null; sites: PrimerSite[] }
    reverse?: { length: number; gc_content: number; tm: number | null; sites: PrimerSite[] }
    amplicon?: { length: number; start: number; end: number; forward_sites: number; reverse_sites: number } | null
    tm_difference?: number
  }
}

export const GENETIC_CODE_NOTE =
  'The standard genetic code. * is a stop codon; X is a codon that cannot be read (an N in the sequence).'

/** Rows of a fixed width, each with the 1-based position of its first letter. */
export function highlightRanges(seq: string, width = 60): { start: number; text: string }[] {
  const rows: { start: number; text: string }[] = []
  for (let i = 0; i < seq.length; i += width) rows.push({ start: i + 1, text: seq.slice(i, i + width) })
  return rows
}

/** A FASTA record, wrapped at 70 letters, as the bench accepts it. */
export function fastaOf(name: string, seq: string): string {
  const body = (seq || '').replace(/[^A-Za-z]/g, '').toUpperCase()
  const lines: string[] = []
  for (let i = 0; i < body.length; i += 70) lines.push(body.slice(i, i + 70))
  return `>${name || 'sequence'}\n${lines.join('\n')}\n`
}
