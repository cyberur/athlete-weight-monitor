import type { Athlete, WeighIn } from './types';
import { categoryDelta, deltaKg, evaluateStatus, type StatusOrMissing, type Thresholds } from './weight';
import { daysBetween } from './dates';

export interface DailyDelta {
  deltaKg: number;
  previousKg: number;
  previousDate: string;
  /** Days between previous measurement and this one (1 = consecutive days). */
  days: number;
}

/* ------------------------------------------------------------------ */
/* Readings: an athlete may have several weigh-ins (readings) per day.  */
/* "Day weight" for the day-to-day trend = FIRST reading of the day     */
/* (morning). "Current" status = LAST reading.                          */
/* ------------------------------------------------------------------ */

/** Chronological order: date, then time (readings without a time come first), then creation. */
export function compareReadings(a: WeighIn, b: WeighIn): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const ta = a.time ?? '';
  const tb = b.time ?? '';
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortReadings(list: WeighIn[]): WeighIn[] {
  return [...list].sort(compareReadings);
}

export function dayReadings(list: WeighIn[], date: string): WeighIn[] {
  return sortReadings(list.filter((w) => w.date === date));
}

export function firstOfDay(list: WeighIn[], date: string): WeighIn | null {
  return dayReadings(list, date)[0] ?? null;
}

export function lastOfDay(list: WeighIn[], date: string): WeighIn | null {
  const d = dayReadings(list, date);
  return d[d.length - 1] ?? null;
}

/** Last reading on the most recent day strictly before `date`. `list` may be unsorted. */
export function previousBefore(list: WeighIn[], date: string): WeighIn | null {
  let best: WeighIn | null = null;
  for (const w of list) if (w.date < date && (!best || compareReadings(w, best) > 0)) best = w;
  return best;
}

/** Day-to-day trend: `weightKg` (the day's first reading) vs the FIRST reading of the previous recorded day. */
export function dailyDeltaFor(list: WeighIn[], date: string, weightKg: number): DailyDelta | null {
  const prevDay = previousBefore(list, date);
  if (!prevDay) return null;
  const prev = firstOfDay(list, prevDay.date) as WeighIn;
  return {
    deltaKg: deltaKg(weightKg, prev.weightKg),
    previousKg: prev.weightKg,
    previousDate: prev.date,
    days: daysBetween(prev.date, date),
  };
}

export interface PrevReading {
  deltaKg: number;
  previous: WeighIn;
  sameDay: boolean;
  days: number;
}

/** Change vs the immediately preceding reading (same day or earlier). */
export function previousReadingDelta(list: WeighIn[], rec: WeighIn): PrevReading | null {
  const sorted = sortReadings(list.some((w) => w.id === rec.id) ? list : [...list, rec]);
  const i = sorted.findIndex((w) => w.id === rec.id);
  const prev = i > 0 ? sorted[i - 1] : null;
  if (!prev) return null;
  return { deltaKg: deltaKg(rec.weightKg, prev.weightKg), previous: prev, sameDay: prev.date === rec.date, days: daysBetween(prev.date, rec.date) };
}

export interface EvaluatedRecord {
  record: WeighIn;
  /** Day-to-day trend of this record's day (first reading of the day vs first reading of the previous day). */
  daily: DailyDelta | null;
  /** Change vs the previous reading (same day or earlier). */
  prev: PrevReading | null;
  /** Change vs the first reading of the same day; null when this is the first reading. */
  fromFirst: number | null;
  indexInDay: number; // 1-based
  countInDay: number;
  categoryDeltaKg: number;
  status: 'RED' | 'YELLOW' | 'GREEN';
}

export function evaluateRecord(record: WeighIn, all: WeighIn[], t: Thresholds): EvaluatedRecord {
  const cd = categoryDelta(record.weightKg, record.weightClassKgAtTime);
  const day = dayReadings(all.some((w) => w.id === record.id) ? all : [...all, record], record.date);
  const first = day[0];
  const idx = day.findIndex((w) => w.id === record.id);
  return {
    record,
    daily: dailyDeltaFor(all, record.date, first.weightKg),
    prev: previousReadingDelta(all, record),
    fromFirst: idx > 0 ? deltaKg(record.weightKg, first.weightKg) : null,
    indexInDay: idx + 1,
    countInDay: day.length,
    categoryDeltaKg: cd,
    status: evaluateStatus(cd, t),
  };
}

/** Full history for one athlete, newest reading first. */
export function evaluateHistory(list: WeighIn[], t: Thresholds): EvaluatedRecord[] {
  return sortReadings(list)
    .reverse()
    .map((r) => evaluateRecord(r, list, t));
}

/** Readings taken at or after a round start ('HH:MM') on that date. Readings without a time predate any round. */
export function inRound(w: WeighIn, date: string, roundStart: string | null): boolean {
  if (w.date !== date) return false;
  if (!roundStart) return true;
  return !!w.time && w.time >= roundStart;
}

export interface TeamRow {
  athlete: Athlete;
  /** Evaluation of the LAST reading on the selected date (null if missing). */
  onDate: EvaluatedRecord | null;
  /** Number of readings on the selected date. */
  readings: number;
  status: StatusOrMissing;
  /** Most recent record before the selected date — only shown as context, clearly dated. */
  lastBefore: WeighIn | null;
}

export function buildTeamRows(
  athletes: Athlete[],
  weighIns: WeighIn[],
  date: string,
  t: Thresholds,
): TeamRow[] {
  const byAthlete = groupByAthlete(weighIns);
  return athletes.map((a) => {
    const list = byAthlete.get(a.id) ?? [];
    const rec = lastOfDay(list, date);
    const onDate = rec ? evaluateRecord(rec, list, t) : null;
    return {
      athlete: a,
      onDate,
      readings: onDate ? onDate.countInDay : 0,
      status: onDate ? onDate.status : 'MISSING',
      lastBefore: rec ? null : previousBefore(list, date),
    };
  });
}

export function groupByAthlete(weighIns: WeighIn[]): Map<string, WeighIn[]> {
  const m = new Map<string, WeighIn[]>();
  for (const w of weighIns) {
    const arr = m.get(w.athleteId);
    if (arr) arr.push(w);
    else m.set(w.athleteId, [w]);
  }
  return m;
}

export const STATUS_ORDER: Record<StatusOrMissing, number> = { RED: 0, YELLOW: 1, MISSING: 2, GREEN: 3 };

export function countStatuses(rows: TeamRow[]): Record<StatusOrMissing, number> {
  const c: Record<StatusOrMissing, number> = { RED: 0, YELLOW: 0, GREEN: 0, MISSING: 0 };
  for (const r of rows) c[r.status]++;
  return c;
}

export function fullName(a: Pick<Athlete, 'firstName' | 'lastName'>): string {
  return `${a.firstName} ${a.lastName}`.trim();
}

export function sortName(a: Pick<Athlete, 'firstName' | 'lastName'>): string {
  return `${a.firstName} ${a.lastName}`.toLowerCase(); // first name first, as the team uses names
}

/** Describe the interval for a daily delta so multi-day changes are never shown as one day. */
export function intervalLabel(d: DailyDelta): string {
  if (d.days === 1) return 'vs yesterday';
  return `over ${d.days} days`;
}

export interface ReadingChange {
  deltaKg: number;
  long: string; // "vs yesterday", "over 3 days", "vs 18:30"
  short: string; // "", "/3d", "vs 18:30"
  gap: boolean; // multi-day interval → highlight
}

/**
 * What to show as "Change" for a reading: the first reading of a day shows the day-to-day trend
 * (morning vs previous morning); later readings show the change vs the previous reading that day.
 */
export function readingChange(e: EvaluatedRecord): ReadingChange | null {
  if (e.indexInDay === 1) {
    if (!e.daily) return null;
    return { deltaKg: e.daily.deltaKg, long: intervalLabel(e.daily), short: e.daily.days > 1 ? `/${e.daily.days}d` : '', gap: e.daily.days > 1 };
  }
  if (!e.prev) return null;
  const at = e.prev.previous.time ? `vs ${e.prev.previous.time}` : 'vs earlier';
  return { deltaKg: e.prev.deltaKg, long: at, short: at, gap: false };
}
