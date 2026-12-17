// Small formatting and conversion helpers for the lab-book pages (ported from abspace modules/eln/format.js).

export function isBlank(value: unknown): value is null | undefined | '' {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

/** Optional text field: empty string -> null (the backend does not want "") */
export function emptyToNull(value: unknown): string | null {
  return isBlank(value) ? null : String(value).trim()
}

const DECIMAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

/**
 * Numeric form field: '' -> null, "1,5" and "1.5" -> 1.5, non-numeric text -> NaN.
 * The fields are text inputs (inputMode="decimal"): in an <input type="number"> with an English browser "1,5"
 * arrives as '' and the value would be lost without warning.
 */
export function parseDecimal(value: unknown): number | null {
  if (isBlank(value)) return null
  if (typeof value === 'number') return value
  const text = String(value).trim().replace(',', '.')
  return DECIMAL_RE.test(text) ? Number(text) : NaN
}

/** Like parseDecimal, but a non-numeric value becomes null (flag it first with numberError) */
export function toNumberOrNull(value: unknown): number | null {
  const number = parseDecimal(value)
  return number !== null && Number.isFinite(number) ? number : null
}

/** First non-numeric field among those given ({ key: label }): an error message, or null */
export function numberError(values: Record<string, unknown>, labels: Record<string, string>): string | null {
  const bad = Object.keys(labels).find((key) => Number.isNaN(parseDecimal(values[key])))
  return bad ? `${labels[bad]}: not a number (use a comma or a point for decimals).` : null
}

/** A number without needless trailing zeros (0.4900 -> 0.49); null/'' stay null */
export function formatNumber(value: unknown, digits = 4): string | null {
  if (isBlank(value)) return null
  const number = Number(value)
  if (!Number.isFinite(number)) return String(value)
  return String(Number(number.toFixed(digits)))
}

const UNIT_LABELS: Record<string, string> = { uL: 'µL', ul: 'µL' }

export function unitLabel(unit: string | null | undefined): string {
  return (unit != null ? UNIT_LABELS[unit] : undefined) ?? unit ?? ''
}

/** The decimals of an amount in its unit (2/12): mg at most 2, µL at most 1, the others 4 (the database) */
export function amountDigits(unit: string | null | undefined): number {
  const label = unitLabel(unit)
  return label === 'mg' ? 2 : label === 'µL' ? 1 : 4
}

/** "0.49 mmol", "306 µL"; '—' only when the value is missing (0 is shown) */
export function withUnit(value: unknown, unit: string | null | undefined): string {
  const formatted = formatNumber(value, amountDigits(unit))
  if (formatted === null) return '—'
  const label = unitLabel(unit)
  return label ? `${formatted} ${label}` : formatted
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** ISO dates (YYYY-MM-DD or date-time) as "29 Oct 2026" (en-GB), with no time zone conversion */
export function formatDate(value: unknown): string | null {
  if (isBlank(value)) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}` : String(value)
}

/** Timestamps as "29 Oct 2026, 14:05" in Italian local time, like the backend's per-day filters */
export function formatDateTime(value: string | number | Date | null | undefined): string | null {
  if (isBlank(value)) return null
  return new Date(value).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome',
  })
}

/** Timestamps as "29 Oct 2026", the day in Italian local time (a UTC date can be the day before) */
export function formatLocalDate(value: string | number | Date | null | undefined): string | null {
  if (isBlank(value)) return null
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Rome',
  })
}

/** Today's date by the local clock (toISOString would use UTC and could give yesterday/tomorrow) */
export function todayLocalIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
