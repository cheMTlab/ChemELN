import { describe, expect, test } from 'vitest'
import {
  amountsFollowLimiting,
  amountsFromEquivalents,
  changeLimiting,
  conversionLoses,
  convertMass,
  convertVolume,
  equivalentsFromMmol,
  limitingByStep,
  limitingForCalc,
  limitingForStep,
  overallLimiting,
  productsFollow,
  roundAmount,
  tidyUnit,
  massFromYield,
  mmolFromEquivalents,
  newReactantAmounts,
  parseConcentration,
  recalcAmounts,
  rowMmol,
  yieldFromMass,
} from './stoichiometry'

const base = { mass_unit: 'mg', volume_unit: 'mL', molecular_weight: 100, density: null, purity_or_concentration: null }

describe('mmol ↔ massa', () => {
  test('dalle mmol la massa (mmol × MW = mg)', () => {
    const out = recalcAmounts({ ...base, mmol_value: 2 }, 'mmol')
    expect(out.mass_value).toBe(200)
    expect(out.volume_value).toBeNull()
  })

  test('dalla massa le mmol, anche in grammi', () => {
    expect(recalcAmounts({ ...base, mass_value: 250 }, 'mass').mmol_value).toBe(2.5)
    expect(recalcAmounts({ ...base, mass_value: 0.25, mass_unit: 'g' }, 'mass').mmol_value).toBe(2.5)
  })

  test('con la purezza si pesa di più', () => {
    const out = recalcAmounts({ ...base, mmol_value: 1, purity_or_concentration: '50 %' }, 'mmol')
    expect(out.mass_value).toBe(200)
  })

  test('senza MW non si calcola niente', () => {
    const out = recalcAmounts({ ...base, molecular_weight: null, mmol_value: 2, mass_value: 7 }, 'mmol')
    expect(out.mass_value).toBe(7)
  })
})

describe('con la densità', () => {
  test('dal volume massa e mmol', () => {
    // 0.5 mL × 1.2 g/mL = 600 mg; 600 / 100 = 6 mmol
    const out = recalcAmounts({ ...base, density: 1.2, volume_value: 0.5 }, 'volume')
    expect(out.mass_value).toBe(600)
    expect(out.mmol_value).toBe(6)
  })

  test('dalle mmol massa e volume (in µL)', () => {
    const out = recalcAmounts({ ...base, density: 1.2, mmol_value: 3, volume_unit: 'µL' }, 'mmol')
    expect(out.mass_value).toBe(300)
    expect(out.volume_value).toBe(250)
  })

  test('dalla massa il volume', () => {
    expect(recalcAmounts({ ...base, density: 0.8, mass_value: 400 }, 'mass').volume_value).toBe(0.5)
  })
})

describe('con la concentrazione molare', () => {
  test('"1.6 M" e "1,6 mol/L" si leggono; la purezza no', () => {
    expect(parseConcentration('1.6 M')).toEqual({ molarity: 1.6 })
    expect(parseConcentration('1,6 mol/L')).toEqual({ molarity: 1.6 })
    expect(parseConcentration('98 %')).toEqual({ purity: 98 })
    expect(parseConcentration('soluzione al 10%')).toBeNull()
  })

  test('volume = mmol / molarità, e viceversa', () => {
    const row = { ...base, molecular_weight: 64.06, purity_or_concentration: '1.6 M', volume_unit: 'µL' }
    expect(recalcAmounts({ ...row, mmol_value: 0.8 }, 'mmol').volume_value).toBe(500)
    const back = recalcAmounts({ ...row, volume_value: 500 }, 'volume')
    expect(back.mmol_value).toBe(0.8)
    expect(back.mass_value).toBe(51.25) // massa del soluto (mg: 2 decimals)
  })

  test('la molarità vince sulla densità', () => {
    const out = recalcAmounts({ ...base, density: 1, purity_or_concentration: '2 M', mmol_value: 1 }, 'mmol')
    expect(out.volume_value).toBe(0.5)
  })
})

describe('equivalenti dal limitante', () => {
  test('mmol dagli equivalenti, anche con il limitante non a 1 eq', () => {
    expect(mmolFromEquivalents(1.5, { mmol_value: 2, equivalents: 1 })).toBe(3)
    expect(mmolFromEquivalents(1, { mmol_value: 4, equivalents: 2 })).toBe(2)
    expect(mmolFromEquivalents(1, { mmol_value: null })).toBeNull()
  })

  test('equivalenti dalle mmol, rispetto al limitante', () => {
    expect(equivalentsFromMmol(6, { mmol_value: 5, equivalents: 1 })).toBe(1.2)
    expect(equivalentsFromMmol(6, { mmol_value: 4, equivalents: 2 })).toBe(3)
    expect(equivalentsFromMmol(6, { mmol_value: null })).toBeNull()
    expect(equivalentsFromMmol(null, { mmol_value: 5 })).toBeNull()
  })

  test('il limitante senza mmol le ricava da massa e MW', () => {
    expect(mmolFromEquivalents(2, { mass_value: 500, mass_unit: 'mg', molecular_weight: 100 })).toBe(10)
    expect(rowMmol({ mass_value: 0.5, mass_unit: 'g', molecular_weight: 100 })).toBe(5)
    expect(rowMmol({ volume_value: 1, volume_unit: 'mL', density: 1.25, molecular_weight: 125 })).toBe(10)
    expect(rowMmol({ mass_value: 5 })).toBeNull()
  })

  test('quantità dagli equivalenti: mmol, massa e volume (con la densità del reagentario)', () => {
    const lim = { mmol_value: 5, equivalents: 1 }
    const row = { molecular_weight: 100, mass_unit: 'mg', volume_unit: 'mL', compound: { density: 1.25 } }
    expect(amountsFromEquivalents(row, 2, lim)).toEqual({ mmol_value: 10, mass_value: 1000, volume_value: 0.8 })
    expect(amountsFromEquivalents(row, 2, { mmol_value: null })).toBeNull()
    // soluzione 2 M: volume = mmol / molarità
    const solution = { ...row, purity_or_concentration: '2 M' }
    expect(amountsFromEquivalents(solution, 2, lim)!.volume_value).toBe(5)
    // purezza 50 %: si pesa il doppio
    expect(amountsFromEquivalents({ ...row, compound: null, purity_or_concentration: '50 %' }, 1, lim)!.mass_value).toBe(1000)
  })
})

describe('limitante per step', () => {
  test('un limitante per step, solo reagenti', () => {
    const rows = [
      { id: 1, step: 1, role: 'reactant', is_substrate: true },
      { id: 2, step: 1, role: 'reactant', is_substrate: true },
      { id: 3, step: 2, role: 'reactant', is_substrate: true },
      { id: 4, role: 'product', is_substrate: true },
      { id: 5, step: 3, role: 'reactant', is_substrate: false },
    ]
    const map = limitingByStep(rows)
    expect(Object.keys(map)).toEqual(['1', '2'])
    expect(map[1].id).toBe(1)
    expect(map[2].id).toBe(3)
  })
})

const rows = () => [
  { id: 1, step: 1, role: 'reactant', is_substrate: true, molecular_weight: 100, equivalents: 1, mmol_value: 5, mass_value: 500, mass_unit: 'mg' },
  { id: 2, step: 1, role: 'reactant', molecular_weight: 50, equivalents: 1.2, mmol_value: 6, mass_value: 300, mass_unit: 'mg' },
  { id: 3, step: 1, role: 'reactant', molecular_weight: 200, equivalents: 2, mass_unit: 'mg', volume_unit: 'mL', density: 1.25 },
  { id: 4, step: 1, role: 'catalyst', molecular_weight: 100, equivalents: 0.05, mass_unit: 'mg', volume_unit: 'mL' },
  { id: 5, step: 1, role: 'product', molecular_weight: 150, mass_unit: 'mg', actual_mass_value: 400, actual_mass_unit: 'mg' },
  { id: 6, step: 2, role: 'reactant', equivalents: 1, mmol_value: 9 },
  { id: 7, step: 1, role: 'reactant', molecular_weight: 80 }, // nessun equivalente: non si tocca
]

describe('le quantità seguono il limitante', () => {
  test('nuove mmol del limitante: le altre righe dello step tengono gli equivalenti', () => {
    const all = rows()
    const items = amountsFollowLimiting(all, all[0], 4)
    expect(items).toEqual([
      { component_id: 2, mmol_value: 4.8, mass_value: 240 },
      { component_id: 3, mmol_value: 8, mass_value: 1600, volume_value: 1.28 },
      { component_id: 4, mmol_value: 0.2, mass_value: 20 },
      // prodotto: mmol teoriche = 4 (1 eq di default), massa = 4 × 150, resa = 400 mg / 150 / 4
      { component_id: 5, mmol_value: 4, mass_value: 600, yield_percent: 66.67 },
    ])
  })

  test('il limitante con 2 equivalenti: le mmol per equivalente sono la metà', () => {
    const all = rows()
    const items = amountsFollowLimiting(all, { ...all[0], equivalents: 2 }, 4)
    expect(items.find((i) => i.component_id === 2)!.mmol_value).toBe(2.4)
    expect(items.find((i) => i.component_id === 5)!.mmol_value).toBe(2)
  })

  test('senza mmol del limitante o senza cambiamenti non c è niente da salvare', () => {
    const all = rows()
    expect(amountsFollowLimiting(all, all[0], 0)).toEqual([])
    expect(amountsFollowLimiting([all[0], { ...all[1], equivalents: 1, mmol_value: 5, mass_value: 250 }], all[0], 5)).toEqual([])
  })

  test('prodotto con equivalenti propri', () => {
    const all = [rows()[0], { id: 9, step: 1, role: 'product', molecular_weight: 100, equivalents: 0.5, mass_unit: 'g' }]
    expect(amountsFollowLimiting(all, all[0], 4)).toEqual([{ component_id: 9, mmol_value: 2, mass_value: 0.2 }])
  })
})

describe('cambio del limitante', () => {
  test('la riga scelta vale 1 equivalente, le altre tengono le quantità e ricalcolano gli equivalenti', () => {
    const all = rows()
    const items = changeLimiting(all, all[1]) // il limitante diventa la riga 2 (6 mmol)
    const by = Object.fromEntries(items.map((i) => [i.component_id, i]))
    expect(by[2]).toEqual({ component_id: 2, is_substrate: true, equivalents: 1 })
    expect(by[1]).toEqual({ component_id: 1, is_substrate: false, equivalents: 0.8333 })
    // senza mmol ma con equivalenti: le quantità si calcolano sul nuovo limitante (2 eq × 6 mmol)
    expect(by[3]).toMatchObject({ mmol_value: 12, mass_value: 2400, volume_value: 1.92 })
    expect(by[4]).toMatchObject({ mmol_value: 0.3 })
    expect(by[5]).toMatchObject({ mmol_value: 6, mass_value: 900 })
    expect(by[6]).toBeUndefined() // altro step
    expect(by[7]).toBeUndefined() // senza quantità né equivalenti
  })

  test('il nuovo limitante senza mmol le ricava da massa e MW e le salva', () => {
    const all = [rows()[0], { id: 8, step: 1, role: 'reactant', molecular_weight: 100, mass_value: 1000, mass_unit: 'mg' }]
    const items = changeLimiting(all, all[1])
    expect(items).toEqual([
      { component_id: 8, is_substrate: true, equivalents: 1, mmol_value: 10 },
      { component_id: 1, is_substrate: false, equivalents: 0.5 },
    ])
  })

  test('senza quantità note si cambia solo il limitante', () => {
    const items = changeLimiting([{ id: 1, step: 1, role: 'reactant', is_substrate: true }, { id: 2, step: 1, role: 'reactant' }],
      { id: 2, step: 1, role: 'reactant' })
    expect(items).toEqual([
      { component_id: 2, is_substrate: true, equivalents: 1 },
      { component_id: 1, is_substrate: false },
    ])
  })
})

describe('riga nuova nello step', () => {
  test('senza limitante diventa il limitante', () => {
    expect(newReactantAmounts(null, { molecular_weight: 100 })).toEqual({ is_substrate: true, equivalents: 1 })
  })

  test('con il limitante a 5 mmol: 1 equivalente, mmol, massa e volume dalla densità', () => {
    const lim = { mmol_value: 5, equivalents: 1 }
    expect(newReactantAmounts(lim, { molecular_weight: 100, density: 1.25 }))
      .toEqual({ is_substrate: false, equivalents: 1, mmol_value: 5, mass_value: 500, volume_value: 0.4 })
    expect(newReactantAmounts(lim, { molecular_weight: null }))
      .toEqual({ is_substrate: false, equivalents: 1, mmol_value: 5 })
    expect(newReactantAmounts({ mmol_value: null }, { molecular_weight: 100 }))
      .toEqual({ is_substrate: false, equivalents: 1 })
  })
})

describe('resa', () => {
  test('resa = (massa / MW) / mmol teoriche × 100', () => {
    // 95 mg / 224.112 = 0.4239 mmol su 0.49 → 86.51 %
    expect(yieldFromMass(95, 'mg', 224.112, 0.49)).toBe(86.51)
    expect(yieldFromMass(0.095, 'g', 224.112, 0.49)).toBe(86.51)
    expect(yieldFromMass(95, 'mg', 224.112, null)).toBeNull()
  })

  test('dalla resa la massa ottenuta', () => {
    expect(massFromYield(50, 'mg', 200, 1)).toBe(100)
    expect(massFromYield(50, 'g', 200, 1)).toBe(0.1)
  })

  test('cambiando unità il valore si converte', () => {
    expect(convertMass(500, 'mg', 'g')).toBe(0.5)
  })
})

test('limitingForStep: the step own limiting reactant, else the first step that has one, else none (1/12)', () => {
  const a = { id: 1, step: 1, is_substrate: true, role: 'reactant' }
  const c = { id: 3, step: 3, is_substrate: true, role: 'reactant' }
  const map = limitingByStep([a, { id: 2, step: 2, role: 'reactant' }, c])
  expect(limitingForStep(map, 3)).toBe(c)
  expect(limitingForStep(map, 2)).toBe(a)
  expect(limitingForStep({}, 1)).toBeNull()
  // a new row of a step without its own limiting reactant is not limiting when the table has one
  expect(newReactantAmounts(limitingForStep(map, 2), { molecular_weight: 10 }).is_substrate).toBe(false)
  expect(newReactantAmounts(limitingForStep({}, 2), {}).is_substrate).toBe(true)
})

test('tidyUnit: the unit that reads best (1/12)', () => {
  expect(tidyUnit(0.004, 'g', 'mass')).toEqual({ value: 4, unit: 'mg' })
  expect(tidyUnit(2500, 'mg', 'mass')).toEqual({ value: 2.5, unit: 'g' })
  expect(tidyUnit(372.52, 'mg', 'mass')).toEqual({ value: 372.52, unit: 'mg' })
  expect(tidyUnit(0.25, 'mL', 'volume')).toEqual({ value: 250, unit: 'µL' })
  expect(tidyUnit(1500, 'µL', 'volume')).toEqual({ value: 1.5, unit: 'mL' })
  expect(tidyUnit(0.0005, 'L', 'volume')).toEqual({ value: 500, unit: 'µL' })
  expect(tidyUnit(0.5, 'mg', 'mass')).toEqual({ value: 0.5, unit: 'mg' })
  expect(tidyUnit(null, 'g', 'mass')).toEqual({ value: null, unit: 'g' })
})

test('roundAmount: mg with at most 2 decimals, µL with 1, the other units 4 (2/12)', () => {
  expect(roundAmount(12.3456, 'mg')).toBe(12.35)
  expect(roundAmount(306.27, 'µL')).toBe(306.3)
  expect(roundAmount(306.27, 'uL')).toBe(306.3)
  expect(roundAmount(0.123456, 'mL')).toBe(0.1235)
  expect(roundAmount(null, 'mg')).toBeNull()
  expect(tidyUnit(0.0123456, 'g', 'mass')).toEqual({ value: 12.35, unit: 'mg' })
})

test('multi-step: the products follow the limiting reactant of the whole reaction (2/12)', () => {
  const rows = [
    { id: 1, role: 'reactant', step: 1, is_substrate: true, equivalents: 1, mmol_value: 2 },
    { id: 2, role: 'reactant', step: 2, is_substrate: true, is_overall_limiting: true, equivalents: 1, mmol_value: 1.5 },
    { id: 3, role: 'product', step: 1, equivalents: 1, molecular_weight: 100, mass_unit: 'mg', mmol_value: 2 },
  ]
  const overall = overallLimiting(rows)!
  expect(overall.id).toBe(2)
  expect(limitingForCalc(limitingByStep(rows), 1, overall)!.id).toBe(2)
  expect(limitingForCalc(limitingByStep(rows), 1, null)!.id).toBe(1)
  expect(productsFollow(rows, overall)).toEqual([{ component_id: 3, mmol_value: 1.5, mass_value: 150 }])
  expect(overallLimiting(rows.map((r) => ({ ...r, is_overall_limiting: false })))).toBeNull()
})

test('limitingForStep: a step without its own works from the closest step before it (2/12)', () => {
  const a = { id: 1, step: 1, is_substrate: true, role: 'reactant' }
  const b = { id: 2, step: 2, is_substrate: true, role: 'reactant' }
  const c = { id: 5, step: 5, is_substrate: true, role: 'reactant' }
  const map = limitingByStep([a, b, { id: 3, step: 3, role: 'reactant' }, c])
  expect(limitingForStep(map, 3)).toBe(b)
  expect(limitingForStep(map, 4)).toBe(b)
  expect(limitingForStep(limitingByStep([c]), 2)).toBe(c) // nothing before: the first that has one
})

test('conversionLoses: a unit that would lose the value to 4 decimals', () => {
  expect(conversionLoses(5, 'µL', 'L', convertVolume)).toBe(true)
  expect(conversionLoses(0.04, 'mg', 'g', convertMass)).toBe(true)
  expect(conversionLoses(500, 'mg', 'g', convertMass)).toBe(false)
  expect(conversionLoses(null, 'mg', 'g', convertMass)).toBe(false)
})
