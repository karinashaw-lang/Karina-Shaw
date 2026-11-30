// All Tally scheduling is in US/Eastern market time.
export const ET = 'America/New_York';
export const WINDOW_OPEN = { h: 15, m: 45 };
export const WINDOW_CLOSE = { h: 16, m: 0 };

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: ET,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function etParts(d: Date) {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(d)) p[part.type] = part.value;
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour),
    m: Number(p.minute),
    s: Number(p.second),
    date: `${p.year}-${p.month}-${p.day}`,
  };
}

/** ET calendar date (YYYY-MM-DD) for an instant. */
export function etDate(d: Date): string {
  return etParts(d).date;
}

/** The instant at which the ET wall clock reads `date hh:mm`. DST-safe. */
export function etInstant(date: string, h: number, m: number): Date {
  const [y, mo, d] = date.split('-').map(Number);
  const target = Date.UTC(y, mo - 1, d, h, m);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = etParts(new Date(guess));
    const wall = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.m);
    const diff = wall - target;
    if (diff === 0) break;
    guess -= diff;
  }
  return new Date(guess);
}

export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function weekday(date: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/**
 * NYSE full-day closures, checked against nyse.com/trade/hours-calendars (Nov 2026). Update yearly.
 * Early-close days (1:00 PM) are also excluded: the close would be known
 * before the 3:45 window opens, so there is nothing to call.
 */
export const NYSE_CLOSED = new Set([
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19',
  '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18',
  '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);
export const NYSE_EARLY_CLOSE = new Set(['2026-11-27', '2026-12-24', '2027-11-26']);

/** Days with a question: NYSE full trading days. */
export function isMarketDay(date: string): boolean {
  const w = weekday(date);
  return w !== 0 && w !== 6 && !NYSE_CLOSED.has(date) && !NYSE_EARLY_CLOSE.has(date);
}

export function nextMarketDay(date: string, inclusive = false): string {
  let d = inclusive ? date : addDays(date, 1);
  while (!isMarketDay(d)) d = addDays(d, 1);
  return d;
}

export function prevMarketDay(date: string, inclusive = false): string {
  let d = inclusive ? date : addDays(date, -1);
  while (!isMarketDay(d)) d = addDays(d, -1);
  return d;
}

export function windowFor(date: string) {
  return {
    opensAt: etInstant(date, WINDOW_OPEN.h, WINDOW_OPEN.m).toISOString(),
    resolvesAt: etInstant(date, WINDOW_CLOSE.h, WINDOW_CLOSE.m).toISOString(),
  };
}

export function fmtCountdown(ms: number): string {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
