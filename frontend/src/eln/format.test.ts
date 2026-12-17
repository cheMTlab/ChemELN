import { expect, test } from 'vitest'
import {
  emptyToNull, formatDate, formatDateTime, formatNumber, numberError, parseDecimal, todayLocalIso, toNumberOrNull, withUnit,
} from './format'

test('i decimali si scrivono con la virgola o con il punto; il testo non numerico non diventa vuoto', () => {
  expect(parseDecimal('1,5')).toBe(1.5)
  expect(parseDecimal(' 1.5 ')).toBe(1.5)
  expect(parseDecimal(',5')).toBe(0.5)
  expect(parseDecimal('2')).toBe(2)
  expect(parseDecimal('1e-3')).toBe(0.001)
  expect(parseDecimal(0.25)).toBe(0.25)
  expect(parseDecimal('')).toBeNull()
  // separatore delle migliaia, due virgole, unità attaccata: errore, non un numero sbagliato
  for (const text of ['1.234,5', '1,5,0', '12 mg', 'abc', '-']) expect(parseDecimal(text)).toBeNaN()

  expect(toNumberOrNull('0,49')).toBe(0.49)
  expect(toNumberOrNull('abc')).toBeNull()
  expect(numberError({ a: '1,5', b: '' }, { a: 'Massa', b: 'Volume' })).toBeNull()
  expect(numberError({ a: '1,5', b: '2,5,0' }, { a: 'Massa', b: 'Volume' })).toMatch(/^Volume: not a number/)
})

test('la data di oggi usa il giorno locale, non quello UTC', () => {
  // 00:30 del 1° gennaio ora locale: con toISOString in Italia sarebbe ancora il 31 dicembre
  expect(todayLocalIso(new Date(2026, 0, 1, 0, 30))).toBe('2026-01-01')
  expect(todayLocalIso(new Date(2026, 9, 17, 23, 59))).toBe('2026-10-17')
})

test('i campi vuoti diventano null, lo zero resta zero', () => {
  expect(emptyToNull('')).toBeNull()
  expect(emptyToNull('   ')).toBeNull()
  expect(emptyToNull(' Titration ')).toBe('Titration')
  expect(toNumberOrNull('')).toBeNull()
  expect(toNumberOrNull('0')).toBe(0)
  expect(toNumberOrNull('0.49')).toBe(0.49)
})

test('numeri, unità e date si formattano senza perdere lo zero', () => {
  expect(formatNumber(0.49)).toBe('0.49')
  expect(formatNumber(104.0)).toBe('104')
  expect(formatNumber(0)).toBe('0')
  expect(formatNumber(null)).toBeNull()
  expect(withUnit(0, 'mg')).toBe('0 mg')
  expect(withUnit(306, 'uL')).toBe('306 µL')
  expect(withUnit(null, 'mL')).toBe('—')
  expect(formatDate('2024-11-18')).toBe('18 Nov 2024')
  expect(formatDate('2026-10-05T10:00:00Z')).toBe('5 Oct 2026')
  expect(formatDate(null)).toBeNull()
  expect(formatDateTime('2026-10-26T13:05:00Z')).toBe('26 Oct 2026, 14:05')
  expect(formatDateTime(null)).toBeNull()
})
