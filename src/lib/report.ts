/**
 * Configurable reports: period (one day or a range), athlete scope (one, a selection, a group, all)
 * and which fields to include. Pure functions → used for the on-screen preview, print/PDF, HTML and CSV.
 */
import type { Athlete, Camp, HealthReason, WeighIn } from './types';
import { evaluateRecord, fullName, groupByAthlete, sortName, sortReadings, type EvaluatedRecord } from './calc';
import { addDays, daysBetween, fmtDate, isIsoDate } from './dates';
import { csvSigned, deltaKg, fmtKg, fmtSigned, describeRules, type StatusOrMissing } from './weight';
import { csvCell } from './csv';
import { compareBy, type SortBy, type SortItem } from './sorting';
import { groupOf } from './attendance';

export const MAX_REPORT_DAYS = 366;

export type AthleteScope = 'all' | 'squad' | 'division' | 'class' | 'selected';
export type GroupBy = 'athlete' | 'date';
/** Which readings of a day to include: all of them, only the first (morning) or only the last. */
export type ReadingsMode = 'all' | 'first' | 'last';

export interface ReportOptions {
  from: string;
  to: string;
  scope: AthleteScope;
  division?: string;
  classKg?: number;
  selectedIds: string[];
  includeRemoved: boolean;
  groupBy: GroupBy;
  showDaily: boolean;
  showCategory: boolean;
  showStatus: boolean;
  showHealth: boolean;
  showNotes: boolean;
  showMissing: boolean;
  showSummary: boolean;
  /** Row order. Optional so settings saved before this option existed still work. */
  sortBy?: SortBy;
  readings?: ReadingsMode;
}

export const defaultReportOptions = (today: string): ReportOptions => ({
  from: today,
  to: today,
  scope: 'all',
  selectedIds: [],
  includeRemoved: false,
  groupBy: 'date',
  showDaily: true,
  showCategory: true,
  showStatus: true,
  showHealth: true,
  showNotes: true,
  showMissing: true,
  showSummary: true,
  sortBy: 'division',
  readings: 'all',
});

export interface CellChange {
  deltaKg: number;
  previousDate: string;
  previousTime?: string;
  days: number;
  sameDay: boolean;
}

export interface ReportCell {
  athlete: Athlete;
  date: string;
  e: EvaluatedRecord | null; // null = missing
  /** Change vs the previous reading in the selected series (all readings / first / last of each day). */
  change: CellChange | null;
}

export interface AthleteSummary {
  athlete: Athlete;
  records: number;
  missingDays: number;
  first?: WeighIn;
  last?: WeighIn;
  changeKg: number | null; // last - first within period
  minKg: number | null;
  maxKg: number | null;
  lastEval: EvaluatedRecord | null;
  unhealthyDays: number;
  reasons: string[];
}

export interface Report {
  options: ReportOptions;
  camp: Camp;
  days: string[];
  athletes: Athlete[];
  cells: ReportCell[]; // every athlete × day (missing included)
  summaries: AthleteSummary[];
  dayCounts: Record<string, Record<StatusOrMissing, number>>;
  reasonLabel: (id?: string | null) => string;
  generatedAt: string;
}

export function validateReportOptions(o: ReportOptions): string | null {
  if (!isIsoDate(o.from) || !isIsoDate(o.to)) return 'Choose a valid period';
  if (o.to < o.from) return '"To" date is before "From" date';
  if (daysBetween(o.from, o.to) + 1 > MAX_REPORT_DAYS) return `Period is limited to ${MAX_REPORT_DAYS} days`;
  if (o.scope === 'selected' && !o.selectedIds.length) return 'Select at least one athlete';
  if (o.scope === 'division' && !o.division) return 'Choose a division';
  if (o.scope === 'class' && o.classKg === undefined) return 'Choose a weight class';
  return null;
}

export function selectAthletes(all: Athlete[], o: ReportOptions): Athlete[] {
  return all
    .filter((a) => {
      if (o.scope === 'selected') return o.selectedIds.includes(a.id);
      if (!o.includeRemoved && !a.active) return false;
      if (o.scope === 'squad') return !!a.squad;
      if (o.scope === 'division') return a.ageDivision === o.division;
      if (o.scope === 'class') return Math.round(a.weightClassKg * 100) === Math.round((o.classKg ?? -1) * 100);
      return true;
    })
    .sort((a, b) => sortName(a).localeCompare(sortName(b)));
}

export function buildReport(
  camp: Camp,
  allAthletes: Athlete[],
  weighIns: WeighIn[],
  reasons: HealthReason[],
  o: ReportOptions,
  now = new Date(),
): Report {
  const days: string[] = [];
  for (let d = o.from; d <= o.to; d = addDays(d, 1)) days.push(d);
  const athletes = selectAthletes(allAthletes, o);
  const byAthlete = groupByAthlete(weighIns);
  const rmap = new Map(reasons.map((r) => [r.id, r.label]));
  const reasonLabel = (id?: string | null) => (id ? (rmap.get(id) ?? '') : '');

  const cells: ReportCell[] = [];
  const summaries: AthleteSummary[] = [];
  const dayCounts: Report['dayCounts'] = {};
  for (const d of days) dayCounts[d] = { RED: 0, YELLOW: 0, GREEN: 0, MISSING: 0 };

  const mode: ReadingsMode = o.readings ?? 'all';
  for (const a of athletes) {
    const list = sortReadings(byAthlete.get(a.id) ?? []);
    // the series over the athlete's whole history, so the first change inside the period has a reference
    let series = list;
    if (mode !== 'all') {
      const pick = new Map<string, WeighIn>();
      for (const w of list) if (mode === 'last' || !pick.has(w.date)) pick.set(w.date, w);
      series = [...pick.values()];
    }
    const changeOf = new Map<string, CellChange>();
    series.forEach((w, i) => {
      if (!i) return;
      const p = series[i - 1];
      changeOf.set(w.id, { deltaKg: deltaKg(w.weightKg, p.weightKg), previousDate: p.date, previousTime: p.time, days: daysBetween(p.date, w.date), sameDay: p.date === w.date });
    });
    const inRange: WeighIn[] = [];
    let lastEval: EvaluatedRecord | null = null;
    let unhealthy = 0;
    let missing = 0;
    const rs = new Set<string>();
    for (const d of days) {
      const items = series.filter((w) => w.date === d);
      if (!items.length) {
        cells.push({ athlete: a, date: d, e: null, change: null });
        dayCounts[d].MISSING++;
        missing++;
        continue;
      }
      let sick = false;
      for (const w of items) {
        const e = evaluateRecord(w, list, camp.thresholds);
        cells.push({ athlete: a, date: d, e, change: changeOf.get(w.id) ?? null });
        inRange.push(w);
        lastEval = e;
        if (!w.healthy) {
          sick = true;
          const l = reasonLabel(w.healthReasonId);
          if (l) rs.add(l);
        }
      }
      if (sick) unhealthy++;
      dayCounts[d][(lastEval as EvaluatedRecord).status]++; // status at the end of that day (in the chosen series)
    }
    const weights = inRange.map((w) => w.weightKg);
    const first = inRange[0];
    const last = inRange[inRange.length - 1];
    summaries.push({
      athlete: a,
      records: inRange.length,
      missingDays: missing,
      first,
      last,
      changeKg: first && last && first !== last ? deltaKg(last.weightKg, first.weightKg) : null,
      minKg: weights.length ? Math.min(...weights) : null,
      maxKg: weights.length ? Math.max(...weights) : null,
      lastEval,
      unhealthyDays: unhealthy,
      reasons: [...rs],
    });
  }
  // order athletes (and everything keyed by athlete) by the chosen sort; status sorts use the last record in the period
  const cmp = compareBy(o.sortBy ?? 'division');
  const item = (sm: AthleteSummary): SortItem => ({
    athlete: sm.athlete,
    status: sm.lastEval?.status,
    catDelta: sm.lastEval?.categoryDeltaKg ?? null,
  });
  summaries.sort((x, y) => cmp(item(x), item(y)));
  const order = new Map(summaries.map((sm, i) => [sm.athlete.id, i]));
  const sortedAthletes = [...athletes].sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
  cells.sort((x, y) => (order.get(x.athlete.id) ?? 0) - (order.get(y.athlete.id) ?? 0) || (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  return { options: o, camp, days, athletes: sortedAthletes, cells, summaries, dayCounts, reasonLabel, generatedAt: now.toISOString() };
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

export function periodLabel(o: ReportOptions): string {
  return o.from === o.to
    ? fmtDate(o.from, { weekday: true, year: true })
    : `${fmtDate(o.from, { year: true })} – ${fmtDate(o.to, { year: true })} (${daysBetween(o.from, o.to) + 1} days)`;
}

export function scopeLabel(r: Report): string {
  const o = r.options;
  if (o.scope === 'selected')
    return r.athletes.length === 1 ? fullName(r.athletes[0]) : `${r.athletes.length} selected athletes`;
  const removed = o.includeRemoved ? ' (incl. removed)' : '';
  if (o.scope === 'squad') return `Squad${removed}`;
  if (o.scope === 'division') return `Division: ${o.division}${removed}`;
  if (o.scope === 'class') return `Weight class: ${fmtKg(o.classKg)} kg${removed}`;
  return `All athletes${removed}`;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/* ------------------------------------------------------------------ */
/* HTML (preview, print/PDF, shareable file)                           */
/* ------------------------------------------------------------------ */

const STATUS_STYLE: Record<StatusOrMissing, string> = {
  RED: 'background:#d42b2b;color:#fff',
  YELLOW: 'background:#f2a900;color:#2b1d00',
  GREEN: 'background:#12863f;color:#fff',
  MISSING: 'border:1.5px dashed #7a8599;color:#7a8599',
};
const badge = (s: StatusOrMissing) => `<span class="rb" style="${STATUS_STYLE[s]}">${s}</span>`;
const catColor = (s: StatusOrMissing) => (s === 'RED' ? '#d42b2b' : s === 'YELLOW' ? '#9a6700' : s === 'GREEN' ? '#12863f' : '#7a8599');

/** Report body as HTML (no <html> wrapper). All user text is escaped. */
export function reportBodyHtml(r: Report): string {
  const o = r.options;
  const single = r.days.length === 1;
  const h: string[] = [];
  h.push(`<header class="rh"><h1>${esc(r.camp.name)} — Weight report</h1>`);
  h.push(
    `<div class="rmeta"><b>Period:</b> ${esc(periodLabel(o))} &nbsp;·&nbsp; <b>Athletes:</b> ${esc(scopeLabel(r))} (${r.athletes.length})` +
      ` &nbsp;·&nbsp; <b>Generated:</b> ${esc(new Date(r.generatedAt).toLocaleString())}</div>`,
  );
  if (o.showStatus)
    h.push(
      `<div class="rmeta">Status rules (current): ${describeRules(r.camp.thresholds)
        .map((x) => `${x.status}: ${esc(x.rule.replace('Category delta ', ''))}`)
        .join(' · ')}</div>`,
    );
  h.push('</header>');

  if (!r.athletes.length) {
    h.push('<p>No athletes match the selection.</p>');
    return h.join('');
  }

  // counts
  if (o.showStatus) {
    const tot: Record<StatusOrMissing, number> = { RED: 0, YELLOW: 0, GREEN: 0, MISSING: 0 };
    for (const d of r.days) for (const k of Object.keys(tot) as StatusOrMissing[]) tot[k] += r.dayCounts[d][k];
    h.push(
      `<div class="rcounts">${(['RED', 'YELLOW', 'GREEN', 'MISSING'] as StatusOrMissing[])
        .filter((k) => k !== 'MISSING' || o.showMissing)
        .map((k) => `${badge(k)} <b>${tot[k]}</b>`)
        .join(' &nbsp; ')}${single ? '' : ' <span class="rmuted">(athlete-days in period)</span>'}</div>`,
    );
  }

  const head = (first: string) => {
    const c = [`<th>${first}</th>`, '<th class="n">Weight</th>'];
    if (o.showDaily) c.push('<th class="n">Change</th>');
    if (o.showCategory) c.push('<th class="n">Class</th><th class="n">Cat. Δ</th>');
    if (o.showStatus) c.push('<th>Status</th>');
    if (o.showHealth) c.push('<th>Health</th>');
    if (o.showNotes) c.push('<th>Notes</th>');
    return `<thead><tr>${c.join('')}</tr></thead>`;
  };
  const row = (first: string, cell: ReportCell) => {
    const e = cell.e;
    if (!e) {
      const span = 1 + (o.showDaily ? 1 : 0) + (o.showCategory ? 2 : 0);
      const tail = (o.showStatus ? `<td>${badge('MISSING')}</td>` : '') + (o.showHealth ? '<td></td>' : '') + (o.showNotes ? '<td></td>' : '');
      return `<tr class="rmiss"><td>${first}</td><td colspan="${span}" class="rmuted">no weigh-in</td>${tail}</tr>`;
    }
    const w = e.record;
    const c = [`<td>${first}</td>`, `<td class="n b">${fmtKg(w.weightKg)}</td>`];
    if (o.showDaily)
      c.push(
        `<td class="n">${
          cell.change
            ? fmtSigned(cell.change.deltaKg) +
              (cell.change.sameDay
                ? ` <small class="rmuted">vs ${esc(cell.change.previousTime ?? 'earlier')}</small>`
                : cell.change.days > 1
                  ? ` <small class="rgap">/${cell.change.days}d</small>`
                  : '')
            : '—'
        }</td>`,
      );
    if (o.showCategory)
      c.push(`<td class="n">${fmtKg(w.weightClassKgAtTime)}</td><td class="n b" style="color:${catColor(e.status)}">${fmtSigned(e.categoryDeltaKg)}</td>`);
    if (o.showStatus) c.push(`<td>${badge(e.status)}</td>`);
    if (o.showHealth)
      c.push(`<td>${w.healthy ? '<span style="color:#12863f">✓ Healthy</span>' : `<b style="color:#7b3fbf">✚ ${esc(r.reasonLabel(w.healthReasonId) || 'Not healthy')}</b>`}</td>`);
    if (o.showNotes) c.push(`<td class="rnotes">${esc(w.notes ?? '')}</td>`);
    return `<tr>${c.join('')}</tr>`;
  };
  const keep = (c: ReportCell) => !!c.e || o.showMissing;
  const byDivision = (o.sortBy ?? 'division') === 'division';
  const nCols = 2 + (o.showDaily ? 1 : 0) + (o.showCategory ? 2 : 0) + (o.showStatus ? 1 : 0) + (o.showHealth ? 1 : 0) + (o.showNotes ? 1 : 0);
  const groupRow = (g: string, n: number, cols: number) => `<tr class="rgrp"><td colspan="${cols}">${esc(g)} <span class="rmuted">(${n})</span></td></tr>`;
  const countIn = <T,>(list: T[], g: string, f: (x: T) => string) => list.filter((x) => groupOf(f(x)) === g).length;

  if (o.showSummary && !single) {
    h.push('<h2>Summary</h2><table class="rt"><thead><tr><th>Athlete</th><th>Div.</th><th class="n">Class</th><th class="n">Records</th>');
    if (o.showMissing) h.push('<th class="n">Missing</th>');
    h.push('<th class="n">First</th><th class="n">Last</th><th class="n">Change</th><th class="n">Min</th><th class="n">Max</th>');
    if (o.showCategory) h.push('<th class="n">Last cat. Δ</th>');
    if (o.showStatus) h.push('<th>Last status</th>');
    if (o.showHealth) h.push('<th>Unhealthy days</th>');
    h.push('</tr></thead><tbody>');
    const sCols = 9 + (o.showMissing ? 1 : 0) + (o.showCategory ? 1 : 0) + (o.showStatus ? 1 : 0) + (o.showHealth ? 1 : 0);
    let lastG = '';
    for (const s of r.summaries) {
      const a = s.athlete;
      if (byDivision && groupOf(a.ageDivision) !== lastG) {
        lastG = groupOf(a.ageDivision);
        h.push(groupRow(lastG, countIn(r.summaries, lastG, (x) => x.athlete.ageDivision), sCols));
      }
      h.push(`<tr><td class="b">${esc(fullName(a))}</td><td>${esc(a.ageDivision)}</td><td class="n">${fmtKg(a.weightClassKg)}</td><td class="n">${s.records}</td>`);
      if (o.showMissing) h.push(`<td class="n">${s.missingDays}</td>`);
      h.push(
        `<td class="n">${s.first ? `${fmtKg(s.first.weightKg)} <small class="rmuted">${fmtDate(s.first.date)}</small>` : '—'}</td>` +
          `<td class="n">${s.last ? `${fmtKg(s.last.weightKg)} <small class="rmuted">${fmtDate(s.last.date)}</small>` : '—'}</td>` +
          `<td class="n b">${s.changeKg !== null ? fmtSigned(s.changeKg) : '—'}</td><td class="n">${fmtKg(s.minKg)}</td><td class="n">${fmtKg(s.maxKg)}</td>`,
      );
      if (o.showCategory)
        h.push(`<td class="n b" style="color:${catColor(s.lastEval?.status ?? 'MISSING')}">${s.lastEval ? fmtSigned(s.lastEval.categoryDeltaKg) : '—'}</td>`);
      if (o.showStatus) h.push(`<td>${s.lastEval ? badge(s.lastEval.status) : badge('MISSING')}</td>`);
      if (o.showHealth) h.push(`<td>${s.unhealthyDays}${s.reasons.length ? ` <small>(${esc(s.reasons.join(', '))})</small>` : ''}</td>`);
      h.push('</tr>');
    }
    h.push('</tbody></table>');
  }

  if (o.groupBy === 'date' || single) {
    for (const d of [...r.days].reverse()) {
      const dayCmp = compareBy(o.sortBy ?? 'division');
      const it = (c: ReportCell): SortItem => ({
        athlete: c.athlete,
        division: c.e?.record.ageDivisionAtTime,
        classKg: c.e?.record.weightClassKgAtTime,
        status: c.e?.status,
        catDelta: c.e?.categoryDeltaKg ?? null,
      });
      // order athletes by their LAST reading that day, keep each athlete's readings together in time order
      const lastCell = new Map<string, ReportCell>();
      for (const c of r.cells) if (c.date === d) lastCell.set(c.athlete.id, c);
      const cells = r.cells
        .filter((c) => c.date === d && keep(c))
        .sort((x, y) => dayCmp(it(lastCell.get(x.athlete.id)!), it(lastCell.get(y.athlete.id)!)) || (x.athlete.id === y.athlete.id ? 0 : x.athlete.id < y.athlete.id ? -1 : 1));
      if (!cells.length) continue;
      const k = r.dayCounts[d];
      h.push(
        `<h2>${esc(fmtDate(d, { weekday: true, year: true }))}${
          o.showStatus ? ` <small class="rmuted">R ${k.RED} · Y ${k.YELLOW} · G ${k.GREEN}${o.showMissing ? ` · Missing ${k.MISSING}` : ''}</small>` : ''
        }</h2>`,
      );
      h.push(`<table class="rt">${head('Athlete')}<tbody>`);
      let lastG = '';
      let prevAthlete = '';
      const divOf = (c: ReportCell) => c.e?.record.ageDivisionAtTime ?? c.athlete.ageDivision;
      for (const c of cells) {
        if (byDivision && groupOf(divOf(c)) !== lastG) {
          lastG = groupOf(divOf(c));
          const uniq = [...new Map(cells.map((x) => [x.athlete.id, x])).values()];
          h.push(groupRow(lastG, countIn(uniq, lastG, divOf), nCols));
        }
        const repeat = prevAthlete === c.athlete.id;
        prevAthlete = c.athlete.id;
        const t = c.e?.record.time ? ` <small class="rtime">${esc(c.e.record.time)}</small>` : '';
        h.push(row(repeat ? `<span class="rmuted">〃</span>${t}` : `<b>${esc(fullName(c.athlete))}</b> <small class="rmuted">${esc(divOf(c))}</small>${t}`, c));
      }
      h.push('</tbody></table>');
    }
  } else {
    let lastG = '';
    for (const a of r.athletes) {
      if (byDivision && groupOf(a.ageDivision) !== lastG) {
        lastG = groupOf(a.ageDivision);
        h.push(`<h2 class="rgrp-h">${esc(lastG)} <small class="rmuted">(${countIn(r.athletes, lastG, (x) => x.ageDivision)})</small></h2>`);
      }
      const cells = r.cells.filter((c) => c.athlete.id === a.id && keep(c)).reverse();
      h.push(`<h2>${esc(fullName(a))} <small class="rmuted">${esc(a.ageDivision)} · ${fmtKg(a.weightClassKg)} kg · ID ${esc(a.id)}</small></h2>`);
      if (!cells.length) {
        h.push('<p class="rmuted">No weigh-ins in this period.</p>');
        continue;
      }
      h.push(`<table class="rt">${head('Date')}<tbody>`);
      for (const c of cells) h.push(row(esc(fmtDate(c.date, { weekday: true })) + (c.e?.record.time ? ` <small class="rtime">${esc(c.e.record.time)}</small>` : ''), c));
      h.push('</tbody></table>');
    }
  }
  if (o.showHealth || o.showNotes)
    h.push('<p class="rfoot">Contains health information — confidential. Generated by Athlete Weight Monitor.</p>');
  return h.join('');
}

export const REPORT_CSS = `
.rdoc{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f1b2d;font-size:13px}
.rdoc h1{font-size:18px;margin:0 0 4px}.rdoc h2{font-size:14px;margin:16px 0 6px}
.rdoc .rmeta{font-size:12px;color:#44526a;margin:2px 0}.rdoc .rcounts{margin:8px 0;font-size:13px}
.rdoc .rmuted{color:#6b778c;font-weight:400}.rdoc .rgap{color:#9a6700;font-weight:700}
.rdoc .rt{border-collapse:collapse;width:100%;margin-bottom:6px}
.rdoc .rt th,.rdoc .rt td{border-bottom:1px solid #d9dee7;padding:4px 6px;text-align:left;vertical-align:top}
.rdoc .rt th{font-size:10px;text-transform:uppercase;letter-spacing:.03em;color:#6b778c;background:#f6f8fa}
.rdoc .n{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}.rdoc .b{font-weight:700}
.rdoc .rb{display:inline-block;font-size:10px;font-weight:800;padding:2px 6px;border-radius:4px;letter-spacing:.03em}
.rdoc .rmiss td{color:#7a8599}.rdoc .rnotes{max-width:260px}
.rdoc .rgrp td{background:#e9eef6;font-weight:800;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#1c2c45;padding:5px 6px}
.rdoc .rgrp-h{font-size:16px;color:#1f6feb;border-bottom:2px solid #1f6feb;padding-bottom:2px;margin-top:20px}
.rdoc .rtime{color:#1f6feb;font-weight:700;font-variant-numeric:tabular-nums}
.rdoc .rfoot{margin-top:14px;font-size:11px;color:#6b778c}
.rdoc *{-webkit-print-color-adjust:exact;print-color-adjust:exact}.rdoc tr{break-inside:avoid}.rdoc h2{break-after:avoid}
`;

export function reportStandaloneHtml(r: Report): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(r.camp.name)} — Weight report — ${esc(periodLabel(r.options))}</title>
<style>body{margin:16px}${REPORT_CSS}@media print{body{margin:0}}</style></head>
<body><div class="rdoc">${reportBodyHtml(r)}</div></body></html>`;
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

export function reportCsv(r: Report): string {
  const o = r.options;
  const head = ['date', 'time', 'athlete_id', 'first_name', 'last_name', 'age_division', 'weight_class_kg', 'weight_kg'];
  if (o.showDaily) head.push('previous_date', 'previous_time', 'days_since_previous', 'change_kg');
  if (o.showCategory) head.push('category_delta_kg');
  if (o.showStatus) head.push('status');
  if (o.showHealth) head.push('healthy', 'health_reason');
  if (o.showNotes) head.push('notes');
  const lines = [head.join(',')];
  const cells = o.groupBy === 'athlete' ? r.cells : [...r.cells].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const c of cells) {
    if (!c.e && !o.showMissing) continue;
    const a = c.athlete;
    const w = c.e?.record;
    const v: (string | number)[] = [c.date, w?.time ?? '', a.id, a.firstName, a.lastName, w?.ageDivisionAtTime ?? a.ageDivision, csvSigned(w?.weightClassKgAtTime ?? a.weightClassKg), w ? csvSigned(w.weightKg) : ''];
    if (o.showDaily) v.push(c.change?.previousDate ?? '', c.change?.previousTime ?? '', c.change?.days ?? '', csvSigned(c.change?.deltaKg));
    if (o.showCategory) v.push(c.e ? csvSigned(c.e.categoryDeltaKg) : '');
    if (o.showStatus) v.push(c.e ? c.e.status : 'MISSING');
    if (o.showHealth) v.push(w ? (w.healthy ? 'yes' : 'no') : '', w ? r.reasonLabel(w.healthReasonId) : '');
    if (o.showNotes) v.push(w?.notes ?? '');
    lines.push(v.map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
