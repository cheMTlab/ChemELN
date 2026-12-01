/** Heuristic: does typed text look like a SMILES rather than a name, CAS number or code? */
export function looksLikeSmiles(text: string): boolean {
  const t = text.trim()
  if (t.length < 3 || /\s/.test(t)) return false
  if (/^\d{2,7}-\d{2}-\d$/.test(t)) return false // CAS
  if (/^[A-Z]{1,4}-\d+$/.test(t)) return false // notebook codes, barcodes
  if (!/^[A-Za-z0-9@+\-[\]()=#$%/\\.:*]+$/.test(t)) return false
  // structure punctuation, ring closures or aromatic atoms
  if (/[=#()[\]@]/.test(t) || /[a-z]\d|\d[a-z]/.test(t) || /c1|n1|o1|s1/.test(t)) return true
  // ring closures: the same digit opens and closes (C1CCOC1)
  if (/([A-Za-z])(\d).*[A-Za-z]\2/.test(t)) return true
  // plain chains like CCO, CCCl, ClCCl: only element symbols
  return /^(Cl|Br|[BCNOSPFI])+$/.test(t) && /C/.test(t) && t.length <= 20
}
