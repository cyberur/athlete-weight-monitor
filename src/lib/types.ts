import type { Thresholds } from './weight';

export const DB_SCHEMA_VERSION = 2;
export const BACKUP_FORMAT = 'athlete-weight-monitor-backup';
export const BACKUP_SCHEMA_VERSION = 2;
/** Backup versions this app can restore. v1 = one reading per athlete per day. */
export const BACKUP_READABLE_VERSIONS = [1, 2];
export const ROSTER_SCHEMA_VERSION = 1;

export interface Camp {
  id: string;
  name: string;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;
  thresholds: Thresholds;
  /** Start times ('HH:MM') of extra weigh-in rounds, per date. A date without rounds is one whole-day round. */
  rounds?: Record<string, string[]>;
  createdAt: string; // ISO timestamp
  updatedAt: string;
}

export interface Athlete {
  campId: string;
  id: string; // stable athlete identifier (from roster file or generated)
  firstName: string;
  lastName: string;
  ageDivision: string;
  weightClassKg: number;
  active: boolean; // false = removed from active roster, history kept
  /** Weighed and monitored as usual, but never listed in the Attendance report. */
  excludeFromAttendance?: boolean;
  /** Coach's watch-list ("Squad"); reports and Team can filter to these athletes only. */
  squad?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WeighIn {
  id: string; // uuid
  campId: string;
  athleteId: string;
  date: string; // camp-local calendar day YYYY-MM-DD
  /** Local time of the reading 'HH:MM'. Absent on records made before multiple readings per day existed. */
  time?: string;
  weightKg: number;
  healthy: boolean;
  healthReasonId?: string | null;
  notes?: string;
  /** Snapshot of the athlete's category when the record was (last) saved. */
  ageDivisionAtTime: string;
  weightClassKgAtTime: number;
  createdAt: string;
  updatedAt: string;
}

export interface HealthReason {
  id: string;
  label: string;
  key: string; // normalised label for de-duplication
  createdAt: string;
  lastUsedAt?: string;
  useCount: number;
}

export interface WeightClassRef {
  kg: number;
  label: string; // e.g. "Lightweight" or "-57 kg"
  sex?: 'M' | 'F' | 'MF';
}

export interface DivisionRef {
  name: string; // "Senior"
  ages: string; // "18+"
  classes: WeightClassRef[];
  note?: string;
}

export interface ReferenceData {
  version: number;
  source: string;
  divisions: DivisionRef[];
  updatedAt: string;
}
