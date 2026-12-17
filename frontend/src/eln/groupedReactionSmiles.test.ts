import { describe, expect, it } from 'vitest'
import { extendedToGroupedSmiles, groupedToExtendedSmiles, ionsOnlyGroups, netCharge } from './groupedReactionSmiles'

describe('groupedToExtendedSmiles', () => {
  it('un sale tra parentesi diventa un gruppo |f:|', () => {
    expect(groupedToExtendedSmiles('O=Cc1ccccc1.([BH4-].[Na+]).CC(=O)c1ccccc1>>CO'))
      .toBe('O=Cc1ccccc1.[BH4-].[Na+].CC(=O)c1ccccc1>>CO |f:1.2|')
  })

  it('i frammenti del prodotto continuano la numerazione dei reagenti', () => {
    expect(groupedToExtendedSmiles('CC>>(Cl.[Na+]).CO')).toBe('CC>>Cl.[Na+].CO |f:1.2|')
    expect(groupedToExtendedSmiles('(A.B).C>D>(E.F)'.replace(/[A-F]/g, (c) => ({ A: 'N', B: 'O', C: 'P', D: 'S', E: 'F', F: 'Cl' } as Record<string, string>)[c])))
      .toBe('N.O.P>S>F.Cl |f:0.1,4.5|')
  })

  it('più gruppi nella stessa reazione', () => {
    expect(groupedToExtendedSmiles('(O.O).(N.N)>>C')).toBe('O.O.N.N>>C |f:0.1,2.3|')
  })

  it('i rami degli atomi non sono gruppi', () => {
    const s = 'CC(=O)O.CC(C)Cl>>CC(=O)Cl'
    expect(groupedToExtendedSmiles(s)).toBe(s)
  })

  it('lascia stare KET, formato esteso, stringhe vuote e senza gruppi', () => {
    expect(groupedToExtendedSmiles('')).toBe('')
    expect(groupedToExtendedSmiles(null)).toBe('')
    expect(groupedToExtendedSmiles('{"root":{}}')).toBe('{"root":{}}')
    expect(groupedToExtendedSmiles('A.B>>C |f:0.1|')).toBe('A.B>>C |f:0.1|')
    expect(groupedToExtendedSmiles('c1ccccc1')).toBe('c1ccccc1')
  })

  it('un gruppo con un frammento solo diventa un frammento normale', () => {
    expect(groupedToExtendedSmiles('(CCO).C>>N')).toBe('CCO.C>>N')
  })
})

describe('extendedToGroupedSmiles', () => {
  it('il formato esteso di Ketcher diventa il raggruppamento tra parentesi del server', () => {
    expect(extendedToGroupedSmiles('O=Cc1ccccc1.[BH4-].[Na+].CC(c1ccccc1)=O>>CO |f:1.2|'))
      .toBe('O=Cc1ccccc1.([BH4-].[Na+]).CC(c1ccccc1)=O>>CO')
    expect(extendedToGroupedSmiles('CC>>Cl.[Na+].CO |f:1.2|')).toBe('CC>>(Cl.[Na+]).CO')
    expect(extendedToGroupedSmiles('O.O.N.N>>C |f:0.1,2.3|')).toBe('(O.O).(N.N)>>C')
  })

  it('e' + ' il contrario di groupedToExtendedSmiles', () => {
    const s = 'O=Cc1ccccc1.([BH4-].[Na+]).CC(=O)c1ccccc1>(O.[K+])>CO'
    expect(extendedToGroupedSmiles(groupedToExtendedSmiles(s))).toBe(s)
  })

  it('lascia stare quello che non e solo un raggruppamento', () => {
    for (const s of ['CC>>CO', 'CC>>CO |f:0.1|', 'C.C>>CO |$_AV:a;b$|', 'C.C>>CO |f:0.1,$_AV:a;b$|', 'C.C>>CO |f:1.0|', 'C.C.C>>CO |f:0.2|']) {
      expect(extendedToGroupedSmiles(s)).toBe(s)
    }
  })
})

describe('ionsOnlyGroups (25/11: no "+" needed between two molecules)', () => {
  it('neutral fragments drawn without a "+" are molecules of their own; the ions stay a salt', () => {
    expect(ionsOnlyGroups('CCO.CC(=O)O>>CCOC(C)=O |f:0.1|')).toBe('CCO.CC(=O)O>>CCOC(C)=O')
    expect(extendedToGroupedSmiles(ionsOnlyGroups('O=Cc1ccccc1.[BH4-].[Na+]>>OCc1ccccc1 |f:0.1.2|')))
      .toBe('O=Cc1ccccc1.([BH4-].[Na+])>>OCc1ccccc1')
    // ions not next to each other are put together; a nitro compound is neutral
    expect(ionsOnlyGroups('[Na+].CCO.[Cl-].C[N+](=O)[O-]>>C |f:0.1.2.3|')).toBe('[Na+].[Cl-].CCO.C[N+](=O)[O-]>>C |f:0.1|')
    expect(ionsOnlyGroups('CC>>CO')).toBe('CC>>CO')
  })

  it('reads the charge of the bracket atoms', () => {
    expect([netCharge('[NH4+]'), netCharge('[O-]C'), netCharge('[Fe+3]'), netCharge('[Fe+++]'), netCharge('C[N+](=O)[O-]'),
      netCharge('[C@@H](O)C'), netCharge('[CH3:1]O')]).toEqual([1, -1, 3, 3, 0, 0, 0])
  })
})

describe('malformed input stays as it is', () => {
  it('unbalanced parenthesis, wrong number of arrows, null', () => {
    expect(groupedToExtendedSmiles('(CC.N>>C')).toBe('(CC.N>>C')
    expect(groupedToExtendedSmiles('(CC.N)>>C>D')).toBe('(CC.N)>>C>D')
    expect(groupedToExtendedSmiles('(CC.N)>C')).toBe('(CC.N)>C')
    expect(extendedToGroupedSmiles(null)).toBe('')
    expect(ionsOnlyGroups(null)).toBe('')
    expect(netCharge(null)).toBe(0)
  })

  it('extended: two arrows needed, a group may not cross the arrow', () => {
    for (const s of ['C.C>CO |f:0.1|', 'C.C>CO>N |f:1.2|']) expect(extendedToGroupedSmiles(s)).toBe(s)
  })

  it('ionsOnlyGroups: other extensions, wrong arrows, indices out of range or across the arrow', () => {
    for (const s of ['C.C>>CO |x:0|', 'C.C>>CO |f:a.b|', 'C.C>CO |f:0.1|', 'C.C>>CO |f:0.5|', 'C.C>>CO |f:1.2|']) {
      expect(ionsOnlyGroups(s)).toBe(s)
    }
  })
})
