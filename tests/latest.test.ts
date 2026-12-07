import { describe, expect, it } from 'vitest';
import { buildLatest, latestCsv, latestHtml, latestText, type LatestOptions } from '../src/lib/latest';
import type { Athlete, Camp, HealthReason, WeighIn } from '../src/lib/types';

const camp: Camp = { id: 'c', name: 'Camp', thresholds: { redAboveKg: 2, yellowFromKg: 1, yellowEnabled: true }, createdAt: '', updatedAt: '' };
const a = (id: string, f: string, l: string, div: string, kg: number, active = true): Athlete => ({
  campId: 'c', id, firstName: f, lastName: l, ageDivision: div, weightClassKg: kg, active, createdAt: '', updatedAt: '',
});
const athletes = [
  a('s1', 'Saeed', 'Alhosani', 'Senior', 70.3),
  a('s2', 'Butti', 'Alameri', 'Senior', 65.8),
  a('j1', 'Sultan', 'Alghusain', 'Junior', 70.3),
  a('y1', 'Mustafa', 'Almaqboul', 'Youth B', 44),
  a('y2', 'Younis', 'Alkhoori', 'Youth D', 37),
  a('x', 'Gone', 'Away', 'Senior', 70.3, false),
];
const reasons: HealthReason[] = [{ id: 'f', label: 'Fever', key: 'fever', createdAt: '', useCount: 1 }];
const w = (id: string, date: string, kg: number, cls: number, extra: Partial<WeighIn> = {}): WeighIn => ({
  id: id + date, campId: 'c', athleteId: id, date, weightKg: kg, healthy: true, ageDivisionAtTime: 'x', weightClassKgAtTime: cls, createdAt: '', updatedAt: '', ...extra,
});
const recs = [
  w('s1', '2026-12-01', 73.0, 70.3),
  w('s1', '2026-12-04', 72.0, 70.3),
  w('s2', '2026-12-02', 66.5, 65.8, { healthy: false, healthReasonId: 'f', notes: 'rest day' }),
  w('j1', '2026-12-04', 73.0, 70.3),
  w('j1', '2026-12-05', 71.0, 70.3), // after as-of → ignored
  w('y1', '2026-12-03', 44.3, 44),
];
const opts: LatestOptions = { asOf: '2026-12-04', groupByDivision: true, showHealth: true, showNotes: true, includeRemoved: false };

describe('latest status report', () => {
  const r = buildLatest(camp, athletes, recs, reasons, opts);

  it('uses each athlete’s most recent record on/before as-of, with its real date', () => {
    const rows = r.groups.flatMap((g) => g.rows);
    const by = (id: string) => rows.find((x) => x.athlete.id === id)!;
    expect(by('s1').e?.record.date).toBe('2026-12-04');
    expect(by('s1').daysAgo).toBe(0);
    expect(by('s1').e?.daily).toMatchObject({ deltaKg: -1, days: 3 });
    expect(by('s2').e?.record.date).toBe('2026-12-02');
    expect(by('s2').daysAgo).toBe(2);
    expect(by('j1').e?.record.weightKg).toBe(73); // 12-05 record is after as-of
    expect(by('y2').e).toBeNull();
    expect(by('y2').status).toBe('MISSING');
    expect(rows.find((x) => x.athlete.id === 'x')).toBeUndefined();
  });

  it('counts and groups Youth → Junior → Senior, youth D before B', () => {
    expect(r.counts).toEqual({ RED: 1, YELLOW: 1, GREEN: 2, MISSING: 1 });
    expect(r.weighedOnDate).toBe(2);
    expect(r.groups.map((g) => g.group)).toEqual(['Youth', 'Junior', 'Senior']);
    expect(r.groups[0].rows.map((x) => x.athlete.id)).toEqual(['y2', 'y1']);
  });

  it('html shows dates, "days ago", no-data rows and respects health/notes toggles', () => {
    const h = latestHtml(r);
    expect(h).toContain('latest weigh-in as of Fri 4 Dec 2026');
    expect(h).toContain('2 Dec');
    expect(h).toContain('2 days ago');
    expect(h).toContain('no weigh-ins yet');
    expect(h).toContain('Fever');
    const off = latestHtml(buildLatest(camp, athletes, recs, reasons, { ...opts, showHealth: false, showNotes: false }));
    expect(off).not.toContain('Fever');
    expect(off).not.toContain('rest day');
    expect(off).not.toContain('confidential');
  });

  it('sortBy inside groups and without grouping', () => {
    const ids = (p: Partial<LatestOptions>) => buildLatest(camp, athletes, recs, reasons, { ...opts, ...p }).groups.map((g) => g.rows.map((x) => x.athlete.id));
    expect(ids({ groupByDivision: false, sortBy: 'name' })).toEqual([['s2', 'y1', 's1', 'j1', 'y2']]);
    expect(ids({ groupByDivision: false, sortBy: 'status' })).toEqual([['j1', 's1', 's2', 'y1', 'y2']]); // RED, YELLOW, then GREEN with higher Δ first
    expect(ids({ groupByDivision: false, sortBy: 'catDelta' })).toEqual([['j1', 's1', 's2', 'y1', 'y2']]);
    expect(ids({ sortBy: 'catDelta' })).toEqual([['y1', 'y2'], ['j1'], ['s1', 's2']]);
  });

  it('squad only', () => {
    const sq = athletes.map((x) => (x.id === 's2' || x.id === 'y2' ? { ...x, squad: true } : x));
    const r2 = buildLatest(camp, sq, recs, reasons, { ...opts, squadOnly: true });
    expect(r2.total).toBe(2);
    expect(r2.groups.flatMap((g) => g.rows.map((x) => x.athlete.id))).toEqual(['y2', 's2']);
    expect(latestHtml(r2)).toContain('Squad — latest weigh-in');
    expect(latestText(r2).split('\n')[0]).toBe('*Latest weights — Squad* as of 04/12/26');
  });

  it('text and csv', () => {
    const t = latestText(r).split('\n');
    expect(t[0]).toBe('*Latest weights* as of 04/12/26');
    expect(t).toContain('1. Senior / Butti Alameri / 65.8 → 66.5 kg (+0.7) GREEN [2 Dec] ✚ Fever — rest day');
    expect(t).toContain('1. D / Younis Alkhoori / 37.0 — no data');
    const c = latestCsv(r).replace('﻿', '').trim().split('\r\n');
    expect(c).toHaveLength(1 + 5);
    expect(c.join('\n')).toContain('2026-12-04,Senior,s2,Butti,Alameri,Senior,65.8,2026-12-02,,2,66.5,,,,0.7,GREEN,no,Fever,rest day');
  });
});
