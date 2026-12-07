import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { go, useApp, useRoute } from '../state';
import { addOrGetReason, currentRoundStart, nowTime, removeLastRound, saveWeighIn, startRound } from '../db/db';
import { dayReadings, evaluateRecord, fullName, groupByAthlete, inRound, intervalLabel, lastOfDay, sortName } from '../lib/calc';
import { kgToKeypad, keypadReduce, parseKeypad, type KeyAction } from '../lib/keypad';
import { categoryDelta, evaluateStatus, fmtKg, fmtSigned, isValidWeight, weightError } from '../lib/weight';
import { fmtDate, isIsoDate } from '../lib/dates';
import { classLabel } from '../lib/reference';
import { Empty, Modal, StatusBadge, Toggle } from '../ui/components';
import { HealthReasonPicker } from '../ui/HealthReasonPicker';
import type { Athlete, WeighIn } from '../lib/types';

/** Minutes between two 'HH:MM' times on the same day (b - a), or null. */
function minutesBetween(a?: string, b?: string): number | null {
  if (!a || !b) return null;
  const [ah, am] = a.split(':').map(Number);
  const [bh, bm] = b.split(':').map(Number);
  return bh * 60 + bm - (ah * 60 + am);
}

export function agoText(time: string | undefined, date: string, today: string, now: string): string {
  if (!time) return '';
  if (date !== today) return time;
  const m = minutesBetween(time, now);
  if (m === null || m < 0) return time;
  if (m < 1) return `${time} · just now`;
  if (m < 60) return `${time} · ${m} min ago`;
  return `${time} · ${Math.floor(m / 60)} h ${m % 60} min ago`;
}

export function WeighInScreen() {
  const { snap, today, run, toast } = useApp();
  const route = useRoute();
  const camp = snap.camp!;
  const athletes = useMemo(
    () => snap.athletes.filter((a) => a.active).sort((a, b) => sortName(a).localeCompare(sortName(b))),
    [snap.athletes],
  );
  const byAthlete = useMemo(() => groupByAthlete(snap.weighIns), [snap.weighIns]);

  const qAthlete = route.query.get('athlete');
  const qDate = route.query.get('date');
  const qReading = route.query.get('reading');
  const returnTo = route.query.get('return');
  const [date, setDate] = useState(qDate && isIsoDate(qDate) ? qDate : today);
  const [selectedId, setSelectedId] = useState<string | null>(qAthlete ?? null);
  const [editingId, setEditingId] = useState<string | null>(qReading ?? null);
  const [value, setValue] = useState('');
  const [time, setTime] = useState(nowTime());
  const [healthy, setHealthy] = useState(true);
  const [reasonId, setReasonId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [overOnly, setOverOnly] = useState(false);
  const [roundAsk, setRoundAsk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState<string | null>(null);
  const [clock, setClock] = useState(nowTime());
  const notesRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const t = setInterval(() => setClock(nowTime()), 20_000);
    return () => clearInterval(t);
  }, []);

  // sync with route params (e.g. "Edit" from history)
  useEffect(() => {
    if (qAthlete) setSelectedId(qAthlete);
    if (qDate && isIsoDate(qDate)) setDate(qDate);
    setEditingId(qReading ?? null);
  }, [qAthlete, qDate, qReading]);

  const roundStart = currentRoundStart(camp, date);
  const doneIds = useMemo(
    () => new Set(snap.weighIns.filter((w) => inRound(w, date, roundStart)).map((w) => w.athleteId)),
    [snap.weighIns, date, roundStart],
  );
  const doneCount = athletes.filter((a) => doneIds.has(a.id)).length;

  // latest reading of the date per athlete (for list, over-limit filter)
  const latestOnDate = useCallback(
    (id: string) => {
      const w = lastOfDay(byAthlete.get(id) ?? [], date);
      return w ? { w, status: evaluateStatus(categoryDelta(w.weightKg, w.weightClassKgAtTime), camp.thresholds), cd: categoryDelta(w.weightKg, w.weightClassKgAtTime), n: dayReadings(byAthlete.get(id) ?? [], date).length } : null;
    },
    [byAthlete, date, camp.thresholds],
  );

  // default selection: first athlete without a reading in the current round
  useEffect(() => {
    if (selectedId && snap.athletes.some((a) => a.id === selectedId)) return;
    if (qAthlete && snap.athletes.some((a) => a.id === qAthlete)) return setSelectedId(qAthlete);
    if (!athletes.length) return;
    const first = athletes.find((a) => !doneIds.has(a.id)) ?? athletes[0];
    setSelectedId(first?.id ?? null);
  }, [athletes, doneIds, selectedId, snap.athletes, qAthlete]);

  const athlete = snap.athletes.find((a) => a.id === selectedId) ?? null;
  const history = useMemo(() => (athlete ? (byAthlete.get(athlete.id) ?? []) : []), [athlete, byAthlete]);
  const todays = useMemo(() => dayReadings(history, date), [history, date]);
  const editing = editingId ? (history.find((w) => w.id === editingId) ?? null) : null;

  // load the reading being edited, or prepare a NEW reading (health carried over from today's last reading)
  useEffect(() => {
    if (editing) {
      setValue(kgToKeypad(editing.weightKg));
      setTime(editing.time ?? '');
      setHealthy(editing.healthy);
      setReasonId(editing.healthReasonId ?? null);
      setNotes(editing.notes ?? '');
      setShowNotes(!!editing.notes);
    } else {
      const last = todays[todays.length - 1];
      setValue('');
      setTime(nowTime());
      setHealthy(last ? last.healthy : true);
      setReasonId(last && !last.healthy ? (last.healthReasonId ?? null) : null);
      setNotes('');
      setShowNotes(false);
    }
    // only when the identity of what we are entering changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athlete?.id, date, editing?.id]);

  // switching athlete or date always starts a new reading (unless deep-linked to a reading)
  const selectAthlete = (id: string) => {
    setSelectedId(id);
    setEditingId(null);
  };

  const weight = parseKeypad(value);
  const valid = isValidWeight(weight);
  const err = value ? weightError(weight) : null;
  // Saving snapshots the athlete's current class onto the reading.
  const classKg = athlete?.weightClassKg;
  const preview = useMemo(() => {
    if (!athlete || !valid) return null;
    const rec: WeighIn = {
      ...(editing ?? {
        id: '__new__',
        campId: camp.id,
        athleteId: athlete.id,
        healthy: true,
        ageDivisionAtTime: athlete.ageDivision,
        createdAt: '\uffff',
        updatedAt: '',
      }),
      date,
      ...(time ? { time } : {}),
      weightKg: weight,
      weightClassKgAtTime: athlete.weightClassKg,
    } as WeighIn;
    if (!time) delete (rec as Partial<WeighIn>).time;
    const others = history.filter((w) => w.id !== rec.id);
    return evaluateRecord(rec, [...others, rec], camp.thresholds);
  }, [athlete, valid, editing, camp.id, date, time, weight, history, camp.thresholds]);
  const catDelta = valid && classKg !== undefined ? categoryDelta(weight, classKg) : null;
  const status = catDelta !== null ? evaluateStatus(catDelta, camp.thresholds) : null;
  const isFirstOfDay = preview ? preview.indexInDay === 1 : todays.length === 0;
  const dirty =
    !editing ||
    value !== kgToKeypad(editing.weightKg) ||
    (time || '') !== (editing.time ?? '') ||
    healthy !== editing.healthy ||
    (reasonId ?? null) !== (editing.healthReasonId ?? null) ||
    notes.trim() !== (editing.notes ?? '') ||
    editing.weightClassKgAtTime !== athlete?.weightClassKg;

  const press = useCallback((a: KeyAction) => setValue((v) => keypadReduce(v, a)), []);

  const overIds = useMemo(
    () => new Set(athletes.filter((a) => {
      const l = latestOnDate(a.id);
      return l && (l.status === 'RED' || l.status === 'YELLOW');
    }).map((a) => a.id)),
    [athletes, latestOnDate],
  );

  const visible = athletes.filter(
    (a) =>
      (!pendingOnly || !doneIds.has(a.id)) &&
      (!overOnly || overIds.has(a.id)) &&
      (!search || fullName(a).toLowerCase().includes(search.toLowerCase()) || a.id.toLowerCase().includes(search.toLowerCase())),
  );

  const nextAthlete = useCallback(
    (fromId: string, done: Set<string>): Athlete | null => {
      // within the over-limit filter: cycle through that group (hourly cut)
      const pool = overOnly ? athletes.filter((a) => overIds.has(a.id) || a.id === fromId) : athletes;
      const i = pool.findIndex((a) => a.id === fromId);
      for (let k = 1; k <= pool.length; k++) {
        const a = pool[(i + k) % pool.length];
        if (!done.has(a.id)) return a;
      }
      if (overOnly && pool.length > 1) return pool[(i + 1) % pool.length];
      return null;
    },
    [athletes, overOnly, overIds],
  );

  const save = useCallback(async () => {
    if (!athlete || !valid || saving || (editing && !dirty)) return;
    setSaving(true);
    const res = await run((d) =>
      saveWeighIn(d, {
        campId: camp.id,
        athleteId: athlete.id,
        date,
        weightKg: weight,
        healthy,
        healthReasonId: healthy ? null : reasonId,
        notes,
        id: editing?.id,
        time: time || null,
      }),
    );
    setSaving(false);
    if (!res) return;
    const msg = `${res.created ? 'Saved' : 'Corrected'} ${fullName(athlete)} — ${fmtKg(res.record.weightKg)} kg${res.record.time ? ' · ' + res.record.time : ''}`;
    toast('ok', msg);
    setJustSaved(msg);
    setEditingId(null);
    if (returnTo === 'history') {
      go(`athlete/${encodeURIComponent(athlete.id)}`);
      return;
    }
    if (!res.created) return; // a correction stays on the athlete
    const done = new Set(doneIds);
    done.add(athlete.id);
    const nxt = nextAthlete(athlete.id, done);
    if (nxt) selectAthlete(nxt.id);
    else {
      setValue('');
      setTime(nowTime());
      toast('info', roundStart ? `Everyone has a reading since ${roundStart}` : 'All active athletes have a weigh-in for this date');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [athlete, valid, saving, editing, dirty, run, camp.id, date, weight, healthy, reasonId, notes, time, toast, returnTo, doneIds, nextAthlete, roundStart]);

  // physical keyboard support (iPad keyboards, desktop testing)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (/^[0-9]$/.test(e.key)) press({ type: 'digit', d: e.key });
      else if (e.key === '.' || e.key === ',') press({ type: 'dot' });
      else if (e.key === 'Backspace') press({ type: 'back' });
      else if (e.key === 'Escape') press({ type: 'clear' });
      else if (e.key === 'Enter') save();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [press, save]);

  if (!athletes.length && !athlete)
    return (
      <Empty title="No athletes in the roster">
        <p>Import a roster JSON file or add athletes manually.</p>
        <button className="btn btn-primary" onClick={() => go('roster')}>
          Go to Roster
        </button>
      </Empty>
    );

  const idx = athlete ? athletes.findIndex((a) => a.id === athlete.id) : -1;
  const step = (d: number) => {
    if (!athletes.length) return;
    const i = (idx + d + athletes.length) % athletes.length;
    selectAthlete(athletes[i].id);
  };
  const isToday = date === today;
  const prevRef = preview ? (isFirstOfDay ? preview.daily : preview.prev) : null;
  const lastBeforeNew = todays.length ? todays[todays.length - 1] : (history.filter((w) => w.date < date).sort((a, b) => (a.date + (a.time ?? '') < b.date + (b.time ?? '') ? 1 : -1))[0] ?? null);

  const list = (
    <div className="ath-list">
      <div className="ath-list-tools">
        <input type="search" placeholder="Search athlete" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search athlete" />
        <button className={`chip ${pendingOnly ? 'chip-on' : ''}`} onClick={() => setPendingOnly(!pendingOnly)} data-testid="filter-pending">
          Pending
        </button>
        <button className={`chip chip-over ${overOnly ? 'chip-on' : ''}`} onClick={() => setOverOnly(!overOnly)} data-testid="filter-over" title="Athletes whose latest reading on this date is RED or YELLOW">
          Over limit{overIds.size ? ` (${overIds.size})` : ''}
        </button>
      </div>
      <ul>
        {visible.map((a) => {
          const l = latestOnDate(a.id);
          const pending = !doneIds.has(a.id);
          return (
            <li key={a.id}>
              <button
                className={`ath-item ${a.id === athlete?.id ? 'ath-item-on' : ''}`}
                onClick={() => {
                  selectAthlete(a.id);
                  setListOpen(false);
                }}
                data-testid={`pick-${a.id}`}
              >
                <span className="ath-item-name">
                  {a.squad && <span className="star-mark">★ </span>}
                  {fullName(a)}
                  <small>
                    {a.ageDivision} · {fmtKg(a.weightClassKg)}
                    {l?.w.time ? ` · ${agoText(l.w.time, date, today, clock)}` : ''}
                  </small>
                </span>
                {l ? (
                  <span className="ath-item-val">
                    <span>
                      {fmtKg(l.w.weightKg)}
                      {l.n > 1 && <small className="muted"> ×{l.n}</small>}
                    </span>
                    {overOnly && <small className={`cat-${l.status.toLowerCase()} strong`}>{fmtSigned(l.cd)}</small>}
                    <StatusBadge status={l.status} size="sm" />
                    {roundStart && pending && <small className="ath-item-pending">not in round</small>}
                  </span>
                ) : (
                  <span className="ath-item-pending">pending</span>
                )}
              </button>
            </li>
          );
        })}
        {!visible.length && <li className="muted pad">{overOnly ? 'Nobody is over the limit on this date' : 'No matching athletes'}</li>}
      </ul>
    </div>
  );

  return (
    <div className="weigh">
      <aside className="weigh-side">{list}</aside>

      <section className="weigh-main">
        <div className="weigh-topline">
          <div className="weigh-date">
            <input type="date" value={date} max={today} onChange={(e) => e.target.value && (setDate(e.target.value), setEditingId(null))} aria-label="Weigh-in date" />
            {!isToday && (
              <button className="chip chip-warn" onClick={() => setDate(today)}>
                Not today · back to today
              </button>
            )}
          </div>
          <div className="round-box">
            <span className="progress" data-testid="progress">
              {doneCount}/{athletes.length} {roundStart ? `since ${roundStart}` : 'weighed'}
            </span>
            {isToday && (
              <button className="btn btn-sm" onClick={() => setRoundAsk(true)} data-testid="start-round">
                Start new round
              </button>
            )}
            {roundStart && (
              <button className="link-btn small" onClick={() => run((d) => removeLastRound(d, camp.id, date), `Round ${roundStart} removed`)} data-testid="undo-round">
                undo round
              </button>
            )}
          </div>
        </div>

        <div className="ath-bar">
          <button className="icon-btn big" onClick={() => step(-1)} aria-label="Previous athlete">
            ‹
          </button>
          <button className="ath-bar-name" onClick={() => setListOpen(true)} data-testid="athlete-picker" data-athlete-id={athlete?.id ?? ''}>
            <strong data-testid="current-athlete">{athlete ? fullName(athlete) : 'Select athlete'}</strong>
            {athlete && (
              <span>
                {athlete.ageDivision} · {classLabel(snap.reference, athlete.ageDivision, athlete.weightClassKg)}
                {!athlete.active && ' · removed from roster'}
              </span>
            )}
          </button>
          <button className="icon-btn big" onClick={() => step(1)} aria-label="Next athlete">
            ›
          </button>
        </div>

        {athlete && (
          <>
            {todays.length > 0 && (
              <div className="readings" data-testid="readings">
                <span className="readings-k">{fmtDate(date)}:</span>
                {todays.map((w, i) => {
                  const d = i > 0 ? w.weightKg - todays[i - 1].weightKg : null;
                  return (
                    <button
                      key={w.id}
                      className={`reading ${editing?.id === w.id ? 'reading-on' : ''}`}
                      onClick={() => setEditingId(editing?.id === w.id ? null : w.id)}
                      title="Tap to correct this reading"
                      data-testid={`reading-${i + 1}`}
                    >
                      <small>{w.time ?? '—'}</small> <b>{fmtKg(w.weightKg)}</b>
                      {d !== null && <small className="muted"> {fmtSigned(Math.round(d * 100) / 100)}</small>}
                    </button>
                  );
                })}
                {editing && (
                  <button className="reading reading-new" onClick={() => setEditingId(null)} data-testid="reading-new">
                    + New reading
                  </button>
                )}
              </div>
            )}

            <div className={`mode ${editing ? 'mode-edit' : 'mode-new'}`} data-testid="mode">
              <span>
                {editing
                  ? `EDITING reading ${editing.time ?? ''} · ${fmtDate(date, { weekday: true })}`
                  : `NEW ${todays.length ? `reading #${todays.length + 1}` : 'weigh-in'} · ${fmtDate(date, { weekday: true })}`}
              </span>
              <label className="mode-time">
                at
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Reading time" data-testid="reading-time" />
              </label>
            </div>

            <div className="weigh-grid">
              <div className="weigh-info">
                <div className={`readout ${err ? 'readout-err' : ''}`}>
                  <span className="readout-val" data-testid="readout">
                    {value || <span className="placeholder">––.–</span>}
                  </span>
                  <span className="readout-unit">kg</span>
                  {status && <StatusBadge status={status} size="lg" />}
                </div>
                {err && (
                  <div className="readout-msg" role="alert">
                    {err}
                  </div>
                )}

                <div className="deltas">
                  <div className="delta">
                    <span className="delta-k">Previous</span>
                    {(() => {
                      const p = preview ? (isFirstOfDay ? null : preview.prev?.previous) : lastBeforeNew;
                      const trendBase = preview && isFirstOfDay && preview.daily ? preview.daily : null;
                      if (trendBase)
                        return (
                          <>
                            <span className="delta-v">{fmtKg(trendBase.previousKg)} kg</span>
                            <span className="delta-s">{fmtDate(trendBase.previousDate)} (first)</span>
                          </>
                        );
                      return (
                        <>
                          <span className="delta-v">{p ? `${fmtKg(p.weightKg)} kg` : '—'}</span>
                          <span className="delta-s">{p ? (p.date === date ? (p.time ?? 'earlier') : fmtDate(p.date)) : 'no earlier record'}</span>
                        </>
                      );
                    })()}
                  </div>
                  <div className="delta">
                    <span className="delta-k">Change</span>
                    <span className="delta-v" data-testid="daily-delta">
                      {prevRef ? `${fmtSigned(prevRef.deltaKg)} kg` : '—'}
                    </span>
                    <span className={`delta-s ${preview && isFirstOfDay && preview.daily && preview.daily.days > 1 ? 'delta-gap' : ''}`}>
                      {preview && isFirstOfDay
                        ? preview.daily
                          ? intervalLabel(preview.daily)
                          : 'no previous'
                        : preview?.prev
                          ? `vs ${preview.prev.previous.time ?? 'previous'}${preview.fromFirst !== null && preview.indexInDay > 2 ? ` · ${fmtSigned(preview.fromFirst)} since first` : ''}`
                          : lastBeforeNew
                            ? 'enter weight'
                            : 'no previous'}
                    </span>
                  </div>
                  <div className={`delta delta-cat ${status ? 'cat-' + status.toLowerCase() : ''}`}>
                    <span className="delta-k">Vs limit</span>
                    <span className="delta-v" data-testid="category-delta">
                      {catDelta !== null ? `${fmtSigned(catDelta)} kg` : '—'}
                    </span>
                    <span className="delta-s">
                      limit {fmtKg(classKg)}
                      {catDelta === null ? '' : catDelta > 0 ? ' · above' : catDelta < 0 ? ' · below' : ' · at limit'}
                    </span>
                  </div>
                </div>

                <div className="health">
                  <Toggle checked={healthy} onChange={setHealthy} label={healthy ? 'Healthy' : 'Not healthy'} testId="healthy" />
                  {lastBeforeNew && !lastBeforeNew.healthy && !editing && (
                    <span className="hint">
                      Last reading ({lastBeforeNew.date === date ? (lastBeforeNew.time ?? 'today') : fmtDate(lastBeforeNew.date)}): not healthy
                      {lastBeforeNew.healthReasonId ? ` — ${snap.reasons.find((r) => r.id === lastBeforeNew.healthReasonId)?.label ?? ''}` : ''}
                    </span>
                  )}
                  {!healthy && (
                    <HealthReasonPicker
                      reasons={snap.reasons}
                      value={reasonId}
                      onChange={setReasonId}
                      onCreate={async (label) => {
                        const r = await run((d) => addOrGetReason(d, label));
                        if (r) setReasonId(r.id);
                      }}
                    />
                  )}
                  {showNotes ? (
                    <textarea
                      ref={notesRef}
                      className="notes"
                      placeholder="Notes (optional)"
                      value={notes}
                      rows={2}
                      maxLength={500}
                      onChange={(e) => setNotes(e.target.value)}
                      onFocus={() => setTimeout(() => notesRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300)}
                      data-testid="notes"
                    />
                  ) : (
                    <button className="link-btn" onClick={() => setShowNotes(true)}>
                      + Add note
                    </button>
                  )}
                </div>
              </div>

              <div className="weigh-pad">
                <Keypad onKey={press}>
                  <button className="btn btn-primary btn-save" disabled={!valid || saving || (!!editing && !dirty)} onClick={save} data-testid="save">
                    {editing ? (dirty ? 'Save correction' : 'Saved ✓') : 'Save & Next'}
                  </button>
                </Keypad>
                {editing && editing.weightClassKgAtTime !== athlete.weightClassKg && (
                  <div className="small warn-text">Class changed since this reading was saved ({fmtKg(editing.weightClassKgAtTime)} → {fmtKg(athlete.weightClassKg)}). Save to update it.</div>
                )}
                {justSaved && (
                  <div className="saved-line" data-testid="last-saved">
                    Last: {justSaved}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {roundAsk && (
        <Modal
          title="Start a new weigh-in round?"
          onClose={() => setRoundAsk(false)}
          footer={
            <>
              <button className="btn" onClick={() => setRoundAsk(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                data-testid="confirm-round"
                onClick={async () => {
                  const t = nowTime();
                  const ok = await run((d) => startRound(d, camp.id, date, t), `Round started at ${t}`);
                  setRoundAsk(false);
                  if (ok) {
                    setPendingOnly(false);
                    const first = athletes[0];
                    if (first) selectAthlete(first.id);
                  }
                }}
              >
                Start round at {clock}
              </button>
            </>
          }
        >
          <p>
            Progress and “pending” will count readings taken from <b>{clock}</b>. Earlier readings are kept and stay in the history.
          </p>
          <p className="small muted">Weight-status thresholds are unchanged — adjust them in Settings if this round needs different rules.</p>
        </Modal>
      )}

      {listOpen && (
        <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setListOpen(false)}>
          <div className="sheet" role="dialog" aria-label="Select athlete">
            <div className="sheet-head">
              <strong>Select athlete</strong>
              <button className="icon-btn" onClick={() => setListOpen(false)} aria-label="Close">
                ✕
              </button>
            </div>
            {list}
          </div>
        </div>
      )}
    </div>
  );
}

const KEYS: { k: string; a: KeyAction; cls?: string; label?: string }[] = [
  { k: '7', a: { type: 'digit', d: '7' } },
  { k: '8', a: { type: 'digit', d: '8' } },
  { k: '9', a: { type: 'digit', d: '9' } },
  { k: 'back', a: { type: 'back' }, cls: 'key-fn key-back', label: '⌫' },
  { k: '4', a: { type: 'digit', d: '4' } },
  { k: '5', a: { type: 'digit', d: '5' } },
  { k: '6', a: { type: 'digit', d: '6' } },
  { k: '1', a: { type: 'digit', d: '1' } },
  { k: '2', a: { type: 'digit', d: '2' } },
  { k: '3', a: { type: 'digit', d: '3' } },
  { k: 'clear', a: { type: 'clear' }, cls: 'key-fn key-clear', label: 'Clear' },
  { k: '0', a: { type: 'digit', d: '0' }, cls: 'key-zero' },
  { k: 'dot', a: { type: 'dot' }, label: '.' },
];

export function Keypad({ onKey, children }: { onKey: (a: KeyAction) => void; children?: React.ReactNode }) {
  return (
    <div className="keypad" role="group" aria-label="Weight keypad">
      {KEYS.map((x) => (
        <button
          key={x.k}
          type="button"
          className={`key ${x.cls ?? ''}`}
          style={{ gridArea: `k${x.k}` }}
          onClick={() => onKey(x.a)}
          data-testid={`key-${x.k}`}
          aria-label={x.k === 'back' ? 'Backspace' : x.k === 'dot' ? 'Decimal point' : x.label ?? x.k}
        >
          {x.label ?? x.k}
        </button>
      ))}
      {children}
    </div>
  );
}
