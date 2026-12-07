/**
 * "Latest status" report: every athlete with their most recent weigh-in on or before an as-of date
 * (default today). Each row states the actual date of that weigh-in, so older data is never shown as current.
 */
import type { Athlete, Camp, HealthReason, WeighIn } from './types';
import { evaluateRecord, fullName, groupByAthlete, sortReadings, type EvaluatedRecord } from './calc';
import { daysBetween, fmtDate } from './dates';
import { csvSigned, describeRules, fmtKg, fmtSigned, type StatusOrMissing } from './weight';
import { groupOf, divTag } from './attendance';
import { csvCell } from './csv';
import { compareBy, type SortBy } from './sorting';

export interface LatestOptions {
  asOf: string;
  groupByDivision: boolean;
  showHealth: boolean;
  showNotes: boolean;
  includeRemoved: boolean;
  /** Only athletes marked as Squad (optional for older saved settings). */
  squadOnly?: boolean;
  /** Row order inside each group (optional for older saved settings). */
  sortBy?: SortBy;
}

export interface LatestRow {
  athlete: Athlete;
  e: EvaluatedRecord | null; // null = never weighed (up to asOf)
  daysAgo: number | null;
  status: StatusOrMissing; // MISSING = never weighed
}

export interface LatestGroup {
  group: string;
  rows: LatestRow[];
}

export interface Latest {
  camp: Camp;
  options: LatestOptions;
  groups: LatestGroup[];
  counts: Record<StatusOrMissing, number>;
  weighedOnDate: number;
  total: number;
  reasonLabel: (id?: string | null) => string;
  generatedAt: string;
}

const GROUP_ORDER = ['Youth', 'Junior', 'Senior'];

export function buildLatest(
  camp: Camp,
  athletes: Athlete[],
  weighIns: WeighIn[],
  reasons: HealthReason[],
  o: LatestOptions,
  now = new Date(),
): Latest {
  const by = groupByAthlete(weighIns.filter((w) => w.date <= o.asOf));
  const rmap = new Map(reasons.map((r) => [r.id, r.label]));
  const counts: Record<StatusOrMissing, number> = { RED: 0, YELLOW: 0, GREEN: 0, MISSING: 0 };
  const groups = new Map<string, LatestRow[]>();
  let weighedOnDate = 0;
  const list = athletes.filter((a) => (a.active || o.includeRemoved) && (!o.squadOnly || a.squad));
  for (const a of list) {
    const recs = by.get(a.id) ?? [];
    const sorted = sortReadings(recs);
    const last = sorted[sorted.length - 1] ?? null; // latest READING on or before as-of (time-aware)
    const e = last ? evaluateRecord(last, recs, camp.thresholds) : null;
    const row: LatestRow = { athlete: a, e, daysAgo: last ? daysBetween(last.date, o.asOf) : null, status: e ? e.status : 'MISSING' };
    counts[row.status]++;
    if (last?.date === o.asOf) weighedOnDate++;
    const g = o.groupByDivision ? groupOf(a.ageDivision) : 'All athletes';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(row);
  }
  const rank = (g: string) => (GROUP_ORDER.includes(g) ? GROUP_ORDER.indexOf(g) : 9);
  const out = [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([group, rows]) => ({
      group,
      rows: rows.sort((x, y) =>
        compareBy(o.sortBy ?? 'division')(
          { athlete: x.athlete, status: x.e?.status, catDelta: x.e?.categoryDeltaKg ?? null },
          { athlete: y.athlete, status: y.e?.status, catDelta: y.e?.categoryDeltaKg ?? null },
        ),
      ),
    }));
  return {
    camp,
    options: o,
    groups: out,
    counts,
    weighedOnDate,
    total: list.length,
    reasonLabel: (id) => (id ? (rmap.get(id) ?? '') : ''),
    generatedAt: now.toISOString(),
  };
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const BADGE: Record<StatusOrMissing, string> = {
  RED: 'background:#d42b2b;color:#fff',
  YELLOW: 'background:#f2a900;color:#2b1d00',
  GREEN: 'background:#12863f;color:#fff',
  MISSING: 'border:1.5px dashed #7a8599;color:#7a8599',
};
const badge = (s: StatusOrMissing, label?: string) => `<span class="rb" style="${BADGE[s]}">${label ?? s}</span>`;
const col = (s: StatusOrMissing) => (s === 'RED' ? '#d42b2b' : s === 'YELLOW' ? '#9a6700' : s === 'GREEN' ? '#12863f' : '#7a8599');

export const LATEST_CSS = `.rdoc .rtime{color:#1f6feb;font-weight:700}.rdoc .lat-t{table-layout:fixed;min-width:640px}.rdoc .lat-t th:nth-child(1){width:19%}.rdoc .lat-t th:nth-child(2){width:7%}.rdoc .lat-t th:nth-child(3){width:7%}.rdoc .lat-t th:nth-child(4){width:14%}.rdoc .lat-t th:nth-child(5){width:8%}.rdoc .lat-t th:nth-child(6){width:9%}.rdoc .lat-t th:nth-child(7){width:8%}.rdoc .lat-t th:nth-child(8){width:9%}`;

export function agoLabel(days: number | null): string {
  if (days === null) return '';
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

const divLabel = (a: Athlete, group: string) => (group === 'Youth' ? divTag(a.ageDivision) : a.ageDivision);

export function latestHtml(r: Latest): string {
  const o = r.options;
  const h: string[] = [];
  h.push(`<header class="rh"><div class="att-kicker">LATEST STATUS</div>`);
  h.push(`<h1 class="att-date">${o.squadOnly ? 'Squad' : 'All athletes'} — latest weigh-in as of ${esc(fmtDate(o.asOf, { weekday: true, year: true }))}</h1>`);
  h.push(
    `<div class="rmeta">${esc(r.camp.name)} · ${r.total} athletes · weighed on this date: <b>${r.weighedOnDate}</b> · Generated ${esc(new Date(r.generatedAt).toLocaleString())}</div>`,
  );
  h.push(
    `<div class="rmeta">Status rules (current): ${describeRules(r.camp.thresholds)
      .map((x) => `${x.status}: ${esc(x.rule.replace('Category delta ', ''))}`)
      .join(' · ')}</div></header>`,
  );
  h.push(
    `<div class="rcounts">${(['RED', 'YELLOW', 'GREEN'] as StatusOrMissing[]).map((k) => `${badge(k)} <b>${r.counts[k]}</b>`).join(' &nbsp; ')} &nbsp; ${badge('MISSING', 'NO DATA')} <b>${r.counts.MISSING}</b></div>`,
  );
  for (const g of r.groups) {
    h.push(`<h2>${esc(g.group)} <small class="rmuted">(${g.rows.length})</small></h2>`);
    h.push(
      `<table class="rt lat-t"><thead><tr><th>Athlete</th><th>Div.</th><th class="n">Class</th><th>Last weigh-in</th><th class="n">Weight</th><th class="n">Change</th><th class="n">Cat. Δ</th><th>Status</th>${
        o.showHealth ? '<th>Health</th>' : ''
      }${o.showNotes ? '<th>Notes</th>' : ''}</tr></thead><tbody>`,
    );
    for (const row of g.rows) {
      const a = row.athlete;
      const e = row.e;
      const name = `<b>${esc(fullName(a))}</b>${a.active ? '' : ' <small class="rmuted">(removed)</small>'}`;
      if (!e) {
        h.push(
          `<tr class="rmiss"><td>${name}</td><td>${esc(divLabel(a, g.group))}</td><td class="n">${fmtKg(a.weightClassKg)}</td><td colspan="4" class="rmuted">no weigh-ins yet</td><td>${badge('MISSING', 'NO DATA')}</td>${
            o.showHealth ? '<td></td>' : ''
          }${o.showNotes ? '<td></td>' : ''}</tr>`,
        );
        continue;
      }
      const w = e.record;
      const stale = (row.daysAgo ?? 0) > 0;
      h.push(
        `<tr><td>${name}</td><td>${esc(divLabel(a, g.group))}</td><td class="n">${fmtKg(w.weightClassKgAtTime)}</td>` +
          `<td>${esc(fmtDate(w.date))}${w.time ? ` <b class="rtime">${esc(w.time)}</b>` : ''} <small class="${stale ? 'rgap' : 'rmuted'}">${agoLabel(row.daysAgo)}${e.countInDay > 1 ? ` · ×${e.countInDay}` : ''}</small></td>` +
          `<td class="n b">${fmtKg(w.weightKg)}</td>` +
          `<td class="n">${
            e.prev
              ? fmtSigned(e.prev.deltaKg) +
                (e.prev.sameDay ? ` <small class="rmuted">vs ${esc(e.prev.previous.time ?? 'earlier')}</small>` : e.prev.days > 1 ? ` <small class="rgap">/${e.prev.days}d</small>` : '')
              : '—'
          }</td>` +
          `<td class="n b" style="color:${col(e.status)}">${fmtSigned(e.categoryDeltaKg)}</td><td>${badge(e.status)}</td>` +
          (o.showHealth
            ? `<td>${w.healthy ? '<span style="color:#12863f">✓</span>' : `<b style="color:#7b3fbf">✚ ${esc(r.reasonLabel(w.healthReasonId) || 'Not healthy')}</b>`}</td>`
            : '') +
          (o.showNotes ? `<td class="rnotes">${esc(w.notes ?? '')}</td>` : '') +
          '</tr>',
      );
    }
    h.push('</tbody></table>');
  }
  h.push(
    `<p class="rfoot">Each row shows the athlete's most recent weigh-in on or before the as-of date, with its actual date. Change = vs the reading before it (same day: “vs HH:MM”).${
      o.showHealth || o.showNotes ? ' Contains health information — confidential.' : ''
    }</p>`,
  );
  return h.join('');
}

/** WhatsApp-style text. */
export function latestText(r: Latest): string {
  const o = r.options;
  const d = o.asOf.split('-');
  const L: string[] = [];
  L.push(`*Latest weights${o.squadOnly ? ' — Squad' : ''}* as of ${d[2]}/${d[1]}/${d[0].slice(2)}`);
  L.push(`RED ${r.counts.RED} · YELLOW ${r.counts.YELLOW} · GREEN ${r.counts.GREEN}${r.counts.MISSING ? ` · no data ${r.counts.MISSING}` : ''}`);
  for (const g of r.groups) {
    L.push('');
    L.push(`*${g.group}* (${g.rows.length})`);
    g.rows.forEach((row, i) => {
      const a = row.athlete;
      const head = `${i + 1}. ${divLabel(a, g.group)} / ${fullName(a)} / ${fmtKg(row.e?.record.weightClassKgAtTime ?? a.weightClassKg)}`;
      if (!row.e) return L.push(`${head} — no data`);
      const w = row.e.record;
      let s = `${head} → ${fmtKg(w.weightKg)} kg (${fmtSigned(row.e.categoryDeltaKg)}) ${row.e.status}`;
      if (row.daysAgo) s += ` [${fmtDate(w.date)}${w.time ? ' ' + w.time : ''}]`;
      else if (w.time && row.e.countInDay > 1) s += ` [${w.time}]`;
      if (o.showHealth && !w.healthy) s += ` ✚ ${r.reasonLabel(w.healthReasonId) || 'not healthy'}`;
      if (o.showNotes && w.notes) s += ` — ${w.notes}`;
      L.push(s);
    });
  }
  return L.join('\n');
}

export function latestCsv(r: Latest): string {
  const o = r.options;
  const head = ['as_of', 'group', 'athlete_id', 'first_name', 'last_name', 'age_division', 'weight_class_kg', 'last_date', 'last_time', 'days_ago', 'weight_kg', 'previous_date', 'previous_time', 'change_kg', 'category_delta_kg', 'status'];
  if (o.showHealth) head.push('healthy', 'health_reason');
  if (o.showNotes) head.push('notes');
  const lines = [head.join(',')];
  for (const g of r.groups)
    for (const row of g.rows) {
      const a = row.athlete;
      const e = row.e;
      const w = e?.record;
      const v: (string | number)[] = [
        o.asOf, g.group, a.id, a.firstName, a.lastName, a.ageDivision, csvSigned(w?.weightClassKgAtTime ?? a.weightClassKg),
        w?.date ?? '', w?.time ?? '', row.daysAgo ?? '', csvSigned(w?.weightKg), e?.prev?.previous.date ?? '', e?.prev?.previous.time ?? '', csvSigned(e?.prev?.deltaKg),
        csvSigned(e?.categoryDeltaKg), e ? e.status : 'NO_DATA',
      ];
      if (o.showHealth) v.push(w ? (w.healthy ? 'yes' : 'no') : '', w ? r.reasonLabel(w.healthReasonId) : '');
      if (o.showNotes) v.push(w?.notes ?? '');
      lines.push(v.map(csvCell).join(','));
    }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

export function latestStandaloneHtml(r: Latest, css: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Latest status — ${esc(fmtDate(r.options.asOf, { year: true }))} — ${esc(r.camp.name)}</title>
<style>body{margin:16px}${css}${LATEST_CSS}@media print{body{margin:0}}</style></head>
<body><div class="rdoc">${latestHtml(r)}</div></body></html>`;
}
