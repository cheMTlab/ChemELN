import { describe, expect, it } from 'vitest'

import { looksLikeSmiles } from './smiles'

describe('looksLikeSmiles', () => {
  it('recognises structures', () => {
    for (const s of ['CCO', 'Brc1ccccn1', 'CC(=O)O', 'ClCCl', 'C1CCOC1', 'O=C(O)c1ccccc1', '[Pd]'])
      expect(looksLikeSmiles(s), s).toBe(true)
  })
  it('leaves names, CAS numbers and codes alone', () => {
    for (const s of ['ethanol', 'THF', '109-99-9', 'AB-0042', 'Pd(PPh3)4 catalyst', 'benzoic acid', 'NaOH'])
      expect(looksLikeSmiles(s), s).toBe(false)
  })
})
