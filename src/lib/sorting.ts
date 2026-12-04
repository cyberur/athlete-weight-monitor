/** Shared report ordering: Division → Class → Name, Name, Status (worst first), Category Δ (highest first). */
import type { Athlete } from './types';
import { sortName } from './calc';
import type { StatusOrMissing } from './weight';
import { groupOf } from './attendance';

export type SortBy = 'division' | 'name' | 'status' | 'catDelta';

export const SORT_LABELS: [SortBy, string][] = [
  ['division', 'Division → Class'],
  ['name', 'Name'],
  ['status', 'Status (RED first)'],
  ['catDelta', 'Category Δ (highest first)'],
];

const GROUPS = ['Youth', 'Junior', 'Senior'];
const YOUTH = ['youth d', 'youth c', 'youth b', 'youth a'];
const STATUS_RANK: Record<StatusOrMissing, number> = { RED: 0, YELLOW: 1, GREEN: 2, MISSING: 3 };

export function groupRank(division: string): number {
  const i = GROUPS.indexOf(groupOf(division));
  return i === -1 ? 9 : i;
}

function youthRank(division: string): number {
  const i = YOUTH.indexOf(division.trim().toLowerCase());
  return i === -1 ? 99 : i;
}

export interface SortItem {
  athlete: Athlete;
  division?: string; // defaults to athlete.ageDivision
  classKg?: number; // defaults to athlete.weightClassKg
  status?: StatusOrMissing; // undefined = no data
  catDelta?: number | null;
}

const byName = (x: SortItem, y: SortItem) => sortName(x.athlete).localeCompare(sortName(y.athlete));

export function divisionCompare(x: SortItem, y: SortItem): number {
  const dx = x.division ?? x.athlete.ageDivision;
  const dy = y.division ?? y.athlete.ageDivision;
  return (
    groupRank(dx) - groupRank(dy) ||
    groupOf(dx).localeCompare(groupOf(dy)) ||
    youthRank(dx) - youthRank(dy) ||
    (x.classKg ?? x.athlete.weightClassKg) - (y.classKg ?? y.athlete.weightClassKg) ||
    byName(x, y)
  );
}

export function compareBy(sortBy: SortBy): (x: SortItem, y: SortItem) => number {
  switch (sortBy) {
    case 'name':
      return byName;
    case 'status':
      return (x, y) =>
        STATUS_RANK[x.status ?? 'MISSING'] - STATUS_RANK[y.status ?? 'MISSING'] ||
        (y.catDelta ?? -Infinity) - (x.catDelta ?? -Infinity) ||
        byName(x, y);
    case 'catDelta':
      return (x, y) => {
        const a = x.catDelta ?? null;
        const b = y.catDelta ?? null;
        if (a === null && b === null) return byName(x, y);
        if (a === null) return 1;
        if (b === null) return -1;
        return b - a || byName(x, y);
      };
    default:
      return divisionCompare;
  }
}
