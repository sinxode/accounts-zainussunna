import { MoneyValue } from '../types.js';

/**
 * Exact paise-level arithmetic helpers.
 * All financial totals are converted to integer paise before aggregation
 * to avoid IEEE-754 floating point drift.
 */
export function toPaise(amount: number | string): number {
  const num = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(num)) {
    throw new Error(`INVALID_AMOUNT: Cannot convert "${amount}" to paise`);
  }
  return Math.round((num + Number.EPSILON) * 100);
}

export function fromPaise(paise: number): number {
  if (!Number.isFinite(paise)) {
    throw new Error(`INVALID_AMOUNT: Invalid paise value "${paise}"`);
  }
  return Math.round(paise) / 100;
}

export function sumPaise(amounts: Array<number | string>): number {
  let total = 0;
  for (const amt of amounts) {
    total += toPaise(amt);
  }
  return total;
}

export function formatINR(amount: number | string, signed = false): string {
  const paise = toPaise(amount);
  const absRupees = Math.abs(fromPaise(paise));
  const formatted = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(absRupees);

  if (paise < 0) return `−${formatted}`;
  if (signed && paise > 0) return `+${formatted}`;
  return formatted;
}

export function money(amount: number | string, signed = false): MoneyValue {
  const paise = toPaise(amount);
  return {
    paise,
    rupees: fromPaise(paise),
    formatted: formatINR(amount, signed),
    currency: 'INR',
  };
}

/**
 * Returns YYYY-MM-DD in the configured timezone (default Asia/Kolkata).
 */
export function todayInTimezone(timezone = 'Asia/Kolkata', now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Converts a local calendar date (YYYY-MM-DD) in Asia/Kolkata (+05:30)
 * into explicit ISO start/end boundaries for deterministic reporting.
 */
export function getDayBoundsIso(
  dateStr: string,
  timezone = 'Asia/Kolkata'
): { startIso: string; endIso: string; date: string; timezone: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error(`INVALID_DATE: Expected YYYY-MM-DD, received "${dateStr}"`);
  }
  const offset = timezone === 'Asia/Kolkata' ? '+05:30' : 'Z';
  return {
    date: dateStr,
    timezone,
    startIso: `${dateStr}T00:00:00.000${offset}`,
    endIso: `${dateStr}T23:59:59.999${offset}`,
  };
}

export function getMonthBounds(
  year: number,
  month: number,
  timezone = 'Asia/Kolkata'
): { startDate: string; endDate: string; startIso: string; endIso: string; timezone: string } {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error(`INVALID_DATE: Year out of range: ${year}`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`INVALID_DATE: Month must be 1..12, received ${month}`);
  }
  const m = String(month).padStart(2, '0');
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startDate = `${year}-${m}-01`;
  const endDate = `${year}-${m}-${String(lastDay).padStart(2, '0')}`;
  const start = getDayBoundsIso(startDate, timezone);
  const end = getDayBoundsIso(endDate, timezone);
  return {
    startDate,
    endDate,
    startIso: start.startIso,
    endIso: end.endIso,
    timezone,
  };
}

export function isValidTwoDecimalPositive(amount: number): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  return Math.abs(Math.round(amount * 100) - amount * 100) < 1e-6;
}
