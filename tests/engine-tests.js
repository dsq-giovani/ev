// Headless regression tests for sim/sim.js — run: node tests/engine-tests.js
// Covers QA fixes F1–F6 (plan 002-sim-qa-defect-fixes) under the plan-002-lcd/animation
// constants: SLOT_LENGTH 30, SLOT_GRID 10, HOLD_MARGIN 5, NOSHOW_GRACE 5.
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'sim', 'sim.js'), 'utf8');
eval(src.slice(src.indexOf("'use strict';") + 13, src.indexOf('// ===== Command / replay')));

let fails = 0;
function check(name, cond) { console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name); if (!cond) fails++; }

// T1 — F1: shopping toggle works in the pure engine
{
  const s = initState(1, 7);
  advanceTick(s, [{ seq: 1, tick: 481, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'accept' } }]);
  advanceTick(s, [{ seq: 2, tick: 482, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'decline' } }]);
  const qv = vehicleById(s, s.queue[0].vehicleId);
  check('T1a queued vehicle loc=queue (engine-set)', qv.loc === 'queue');
  advanceTick(s, [{ seq: 3, tick: 483, type: 'TOGGLE_SHOPPING', payload: { vehicleId: qv.id } }]);
  check('T1b toggle applies without render', qv.shopping === true);
}

// T2 — F1: renderless replay determinism with a toggle in the stream
{
  function runScenario() {
    const st = initState(1, 7);
    advanceTick(st, [{ seq: 1, tick: 481, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'accept' } }]);
    advanceTick(st, [{ seq: 2, tick: 482, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'decline' } }]);
    advanceTick(st, [{ seq: 3, tick: 483, type: 'TOGGLE_SHOPPING', payload: { vehicleId: st.queue[0].vehicleId } }]);
    for (let i = 0; i < 40; i++) advanceTick(st, []);
    return JSON.stringify(st);
  }
  check('T2 identical replays', runScenario() === runScenario());
}

// T3 — F2: rerouted no-show is released; spot returns to service
{
  const s = initState(1, 7);
  while (s.tick < 485) advanceTick(s, []);
  // walk-in on the empty-calendar spot: FULL fit, declaredEnd 486+30 = 516
  advanceTick(s, [{ seq: 1, tick: 486, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'accept' } }]);
  // BOOK slot 510 onto the charging spot; occupant ends 516 → HOLD-2 at 505 → reroute fails → remoteP0
  advanceTick(s, [{ seq: 2, tick: 487, type: 'BOOK', payload: { startTick: 510, targetSoC: 80, currentSoC: 30, arrivalPlan: 'noshow', userId: null } }]);
  const r = s.reservations[0];
  while (s.tick < 600) advanceTick(s, []);
  check('T3a released as noshow', r.state === 'RELEASED' && r.stateReason === 'noshow');
  check('T3b remoteP0 empty', s.remoteP0.length === 0);
  check('T3c no ghost claim', s.spots[0].claim === null);
  check('T3d stale window removed', s.spots[0].calendar.length === 0);
  advanceTick(s, [{ seq: 3, tick: s.tick + 1, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'accept' } }]);
  check('T3e walk-in can charge', s.vehicles[s.vehicles.length - 1].loc === 'spot');
}

// T4 — F3/F4: arrived holder never double-listed; never re-seated after FULFILLED
{
  const s = initState(2, 11);
  advanceTick(s, [{ seq: 1, tick: 481, type: 'BOOK', payload: { startTick: 540, targetSoC: 80, currentSoC: 30, arrivalPlan: 'noshow', userId: null } }]); // R1 spot 0
  advanceTick(s, [{ seq: 2, tick: 482, type: 'BOOK', payload: { startTick: 540, targetSoC: 80, currentSoC: 30, arrivalPlan: 'early', userId: null } }]);  // rE spot 1
  const rE = s.reservations[1];
  rE.arrivalTick = 525;   // fixture: inside the legal 5–15 min early draw
  advanceTick(s, [{ seq: 3, tick: 483, type: 'ILLEGAL', payload: {} }]);
  advanceTick(s, [{ seq: 4, tick: 484, type: 'ILLEGAL', payload: {} }]);
  for (const sp of s.spots) if (sp.illegal) sp.illegal.leaveTick = 9999;
  check('T4setup both spots illegal', s.spots.every(sp => sp.occupancy === 'ILLEGAL'));
  let doubled = false;
  while (s.tick < 545) {
    advanceTick(s, []);
    if (s.queue.some(e => e.resvId === rE.id) && s.remoteP0.some(e => e.resvId === rE.id)) doubled = true;
  }
  check('T4a never queue+remote at once', doubled === false);
  advanceTick(s, [{ seq: 5, tick: 546, type: 'CLEAR_ILLEGAL', payload: { spotIndex: 1 } }]);
  let refulfilled = false, doubleSession = false;
  while (s.tick < 575) {
    const cmds = (s.tick + 1 === 549) ? [{ seq: 6, tick: 549, type: 'CLEAR_ILLEGAL', payload: { spotIndex: 0 } }] : [];
    advanceTick(s, cmds);
    if (rE.state === 'PRECLAIMED' && s.tick > 548) refulfilled = true;   // ghost re-claim after service
    const ids = s.spots.filter(sp => sp.session).map(sp => sp.session.vehicleId);
    if (new Set(ids).size !== ids.length) doubleSession = true;
  }
  check('T4b fulfilled stays fulfilled', rE.state === 'FULFILLED' && refulfilled === false);
  check('T4c no duplicate sessions', doubleSession === false);
  check('T4d noshow R1 released by sweep', s.reservations[0].state === 'RELEASED');
}

// T5 — F5: OPS_QUEUE_OVERFLOW logged on overflow
{
  const s = initState(1, 7);
  advanceTick(s, [{ seq: 1, tick: 481, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'accept' } }]);
  for (let k = 0; k < 7; k++) {
    advanceTick(s, [{ seq: 2 + k, tick: s.tick + 1, type: 'WALKIN', payload: { currentSoC: 20, targetSoC: 80, partialPolicy: 'decline' } }]);
  }
  check('T5a queue capped', s.queue.length === 6 && s.metrics.lostWalkin === 1);
  check('T5b ops overflow line', s.logs.some(l => l.text.indexOf('Queue overflow:') === 0));
}

// T6 — F6: last-minute booking still enters HOLD (hold margin 5)
{
  const s = initState(1, 42);
  while (s.tick < 508) advanceTick(s, []);
  advanceTick(s, [{ seq: 1, tick: 509, type: 'BOOK', payload: { startTick: 510, targetSoC: 80, currentSoC: 30, arrivalPlan: 'ontime', userId: null } }]);
  const r = s.reservations[0];
  check('T6a HOLD same tick', r.state === 'HOLD' && s.metrics.holdsEntered === 1);
  check('T6b hold-start message', s.logs.some(l => l.text.indexOf('is now being held for you') >= 0));
  advanceTick(s, []);   // tick 510: arrival
  check('T6c fulfilled, metrics balanced', r.state === 'FULFILLED' && s.metrics.holdsFreeAtArrival <= s.metrics.holdsEntered);
}

// T7 — core regression: canonical booking lifecycle unchanged (HOLD at start−5)
{
  const s = initState(3, 42);
  advanceTick(s, [{ seq: 1, tick: 481, type: 'BOOK', payload: { startTick: 540, targetSoC: 80, currentSoC: 30, arrivalPlan: 'ontime', userId: null } }]);
  const r = s.reservations[0];
  while (s.tick < 534) advanceTick(s, []);
  check('T7a BOOKED before margin', r.state === 'BOOKED');
  advanceTick(s, []);
  check('T7b HOLD at start-5', r.state === 'HOLD');
  while (s.tick < 540) advanceTick(s, []);
  check('T7c fulfilled own spot', r.state === 'FULFILLED' && s.metrics.fulfilledOwnSpot === 1);
}

// T8 — soak with per-tick invariants (30 sim-hours, auto traffic)
{
  const s = initState(6, 42);
  s.autoTraffic = true;
  const violations = [];
  try {
    for (let i = 0; i < 1800; i++) {
      advanceTick(s, []);
      if (s.queue.length > 6) violations.push('queue>6@' + s.tick);
      for (const e of s.remoteP0) {
        const r = reservationById(s, e.resvId);
        if (!(r && (r.state === 'CONFLICT' || r.state === 'PRECLAIMED'))) violations.push('ghostRemote@' + s.tick);
      }
      const ids = s.spots.filter(sp => sp.session).map(sp => sp.session.vehicleId);
      if (new Set(ids).size !== ids.length) violations.push('dupSession@' + s.tick);
      for (const e of s.queue) {
        const v = vehicleById(s, e.vehicleId);
        if (!(v && v.loc === 'queue')) violations.push('locDrift@' + s.tick);
      }
    }
  } catch (err) { violations.push('THROW ' + err.message); }
  if (violations.length) console.log('  T8 violations:', violations.slice(0, 5));
  check('T8 soak clean', violations.length === 0);
}

console.log(fails === 0 ? '\nALL TESTS PASSED' : '\n' + fails + ' FAILURES');
process.exit(fails ? 1 : 0);
