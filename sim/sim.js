/* EV Charging Lot — Spec v2.4 Simulator. Single classic script, no dependencies. */
(function () {
'use strict';

// ===== CONFIG (§1–§2) =====
const CONFIG = {
  RATE: 2.0,
  SLOT_LENGTH: 30,
  SLOT_GRID: 10,
  REBOOK_MARGIN: 10,
  HOLD_MARGIN: 5,
  NOSHOW_GRACE: 5,
  TURNOVER_BUFFER: 5,
  PRECLAIM_GRACE: 5,
  MIN_USEFUL_CHARGE: 10,
  MAX_QUEUE: 6,
  BOOK_AHEAD_MAX: 720,
  START_TICK: 480,
  SNAPSHOT_INTERVAL: 30,
  CLAIM_RESPOND_DELAY: 1,
  DEFAULT_TARGET_SOC: 80,
  LOG_CAP: 400,
  AUTO_P_WALKIN: 0.05, AUTO_P_BOOK: 0.03, AUTO_P_ILLEGAL: 0.010, AUTO_P_STEALER: 0.008,
};
const DEFAULT_SPEED_FACTOR = 60;
const DEFAULT_SPOT_COUNT = 6;
const SEED_DEFAULT = 42;

// ===== PRNG (§2.3) =====
function mulberry32Next(s) {
  s = (s + 0x6D2B79F5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, next: s };
}
function nextRand(state) {
  const r = mulberry32Next(state.rngState);
  state.rngState = r.next;
  return r.value;
}
function randInt(state, lo, hi) { return lo + Math.floor(nextRand(state) * (hi - lo + 1)); }

// ===== Time helpers (§2.4) =====
const pad2 = n => String(n).padStart(2, '0');
function fmtT(tick) { const m = ((tick % 1440) + 1440) % 1440; return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60); }
function fmtClock(tick) { return 'Day ' + (1 + Math.floor(tick / 1440)) + ', ' + fmtT(tick); }
function timeToTarget(soc, target) { return Math.ceil(Math.max(0, target - soc) / CONFIG.RATE); }
function needOf(v) { return Math.min(timeToTarget(v.soc, v.targetSoC), v.slotCap || CONFIG.SLOT_LENGTH); }

// ===== Message catalog (§14 — texts exact) =====
const MSG = {
  LCD_NOW_FREE:     ()                      => ({ short: 'NOW: — (free)',                          full: 'NOW: — (free)' }),
  LCD_NOW_OPEN:     (deadline)              => ({ short: `NOW: free til ${deadline}`,              full: `NOW: free until ${deadline}` }),
  LCD_NOW_HELD:     (id, time)              => ({ short: `NOW: HELD ${id} ~${time}`,               full: `NOW: HELD for ${id} · arrives ~${time}` }),
  LCD_NOW_PRECLAIM: (id)                    => ({ short: `NOW: RSVD ${id} — arriving`,             full: `NOW: RESERVED for ${id} — arriving now` }),
  LCD_NOW_CHARGING: (id, soc, target, end)  => ({ short: `NOW: ${id} ⚡${soc}→${target}% ~${end}`, full: `NOW: ${id} ⚡${soc}%→${target}% · ends ~${end}` }),
  LCD_NOW_ILLEGAL:  ()                      => ({ short: '⚠ Charging only — move',                 full: '⚠ Charging spot only — please move' }),
  LCD_OVERSTAY:     (time)                  => ({ short: `⚠ Time up — next ${time}`,               full: `⚠ Time over — next driver at ${time}` }),
  LCD_NEXT_RESV:    (id, time, deadline)    => ({ short: `NEXT: ${id} @${time} vac ${deadline}`,   full: `NEXT: ${id} at ${time} · vacate by ${deadline}` }),
  LCD_NEXT_QUEUE:   (id)                    => ({ short: `NEXT: ${id} (queue)`,                    full: `NEXT: ${id} (from queue)` }),
  LCD_NEXT_NONE:    ()                      => ({ short: 'NEXT: —',                                full: 'NEXT: —' }),
  LCD_Q:            (n, m)                  => ({ short: `Waiting ${n} · pending ${m}`,            full: `Waiting: ${n} · reservations pending: ${m}` }),
  APP_BOOK_OK: (spot, time, min, deadline) => `Reservation confirmed: ${spot}, ${time} for ${min} min. Others may use the spot until ${deadline}; it's protected for you after that. Note: reservations are prioritized, not physically guaranteed — if the spot is taken, we'll reassign you automatically.`,
  APP_HOLD_START: (spot, time) => `${spot} is now being held for you (yellow light on). See you at ${time}!`,
  APP_HOLD_RISK: (spot) => `Heads up: ${spot} is still in use. If it isn't free when you arrive, we'll reassign you automatically.`,
  APP_ARRIVE_OK: (spot) => `Welcome! ${spot} is ready — plug in to start.`,
  APP_REALLOC: (spot) => `Your reserved spot was occupied, so we moved you to ${spot} — it's free now. Sorry for the change!`,
  APP_QUEUE_1: () => `All spots are full right now. You're #1 in line — the first spot to open is yours. We'll ping you.`,
  APP_PRECLAIM: (spot, min) => `${spot} just opened and is held for you — please head there now (held for ${min} min).`,
  APP_NOSHOW_WARN: (spot, time, min) => `Your reservation at ${spot} started at ${time}. Please arrive within ${min} min or it will be released.`,
  APP_NOSHOW_CANCEL: (spot, min) => `Your reservation at ${spot} was released (no arrival within ${min} min of start).`,
  APP_ILLEGAL_MY_SPOT: () => `A car without a reservation is in your spot. We're already arranging an alternative — no action needed.`,
  APP_PARTIAL_OFFER: (need, spot, avail) => `No spot fits your full charge (${need} min). ${spot} is free for ${avail} min before the next reservation — charge partially now, or join the queue?`,
  APP_QUEUE_JOIN: (pos, min) => `You're #${pos} in the queue. Estimated wait: ~${min} min.`,
  APP_QUEUE_MOVED: (pos) => `You're now #${pos} in the queue.`,
  APP_SPOT_READY: (spot, min) => `It's your turn — ${spot} is ready for you. Please move your car within ${min} min.`,
  APP_QUEUE_FULL: (n) => `Sorry — the queue is full (${n} cars). Nearby locations: …`,
  APP_OVERSTAY: (time, id, deadline) => `Your session window ended at ${time}; ${id} arrives at ${deadline}. Please free the spot — thank you!`,
  OPS_ILLEGAL: (spot, id, kind) => `${spot}: illegal occupation by ${id} (${kind}). Escalation timer started.`,
  OPS_ILLEGAL_HELD: (spot, id2) => `${spot} was HELD for ${id2} and is illegally occupied — holder is being rerouted.`,
  OPS_HOLD_RISK: (spot, id, id2, time) => `${spot}: occupant ${id} may not finish before ${id2}'s window (${time}).`,
  OPS_QUEUE_OVERFLOW: (id, n) => `Queue overflow: ${id} left. Lost customers today: ${n}.`,
  OPS_STEALER: (id, spot, id2) => `${id} entered HELD ${spot} despite the light — plate logged; ${id2} rerouted.`,
};

// ===== State =====
function initState(spotCount, seed) {
  const state = {
    tick: CONFIG.START_TICK,
    rngState: seed >>> 0,
    spotCount: spotCount,
    autoTraffic: false,
    spots: [],
    vehicles: [],
    reservations: [],
    queue: [],
    remoteP0: [],
    lostLog: [],
    logs: [],
    metrics: {
      openPhaseMinutes: 0, openChargingMinutes: 0,
      chargingMinutes: 0, serviceMinutes: 0,
      bookedCount: 0, holdsEntered: 0, holdsFreeAtArrival: 0,
      holdersArrived: 0, fulfilledOwnSpot: 0, reallocSeated: 0, conflicts: 0,
      lostReserved: 0, walkinArrivals: 0, lostWalkin: 0, noshowReleased: 0,
      overstaySessions: 0, overstayMinutes: 0, sessionsEnded: 0,
      illegalEvents: 0, illegalClearedCount: 0, illegalClearMinutesSum: 0,
      preclaimsCreated: 0, preclaimsTaken: 0,
      waitSum: [0, 0, 0], seatedFromQueue: [0, 0, 0],
    },
    vehicleSeq: 1,
    entrySeq: 1,
  };
  for (let i = 0; i < spotCount; i++) {
    state.spots.push({ index: i, occupancy: 'FREE', session: null, illegal: null, calendar: [], claim: null });
  }
  log(state, 0, null, `Simulation ready — ${spotCount} spots · slot ${CONFIG.SLOT_LENGTH} min · hold ${CONFIG.HOLD_MARGIN} min · grace ${CONFIG.NOSHOW_GRACE} min.`);
  return state;
}

function log(state, phase, tag, text) {
  state.logs.unshift({ tick: state.tick, phase, tag, text });
  if (state.logs.length > CONFIG.LOG_CAP) state.logs.length = CONFIG.LOG_CAP;
}

// ===== lookups =====
const spotName = i => 'S' + (i + 1);
function vehicleById(state, id) { return state.vehicles.find(v => v.id === id) || null; }
function reservationById(state, id) { return state.reservations.find(r => r.id === id) || null; }

// ===== Spot phase & fit check (§2.5) =====
function nextWindow(spot, now, excludeResvId = null) {
  for (const w of spot.calendar) {
    if (w.resvId === excludeResvId) continue;
    if (now < w.start + CONFIG.NOSHOW_GRACE) return w;
  }
  return null;
}
function phaseOf(spot, now) {
  if (spot.claim !== null) return 'PRECLAIMED';
  const w = nextWindow(spot, now);
  if (w === null) return 'NONE';
  return now >= w.start - CONFIG.HOLD_MARGIN ? 'HELD' : 'OPEN';
}
function fitCheck(spot, need, now, excludeResvId = null) {
  if (spot.occupancy !== 'FREE' || spot.claim !== null) return { type: 'NONE', available: 0 };
  const wPh = nextWindow(spot, now, excludeResvId);
  // HELD check must also honor excludeResvId (an early holder's own promise never blocks them)
  if (wPh !== null && now >= wPh.start - CONFIG.HOLD_MARGIN) return { type: 'NONE', available: 0 };
  const deadline = wPh ? (wPh.start - CONFIG.HOLD_MARGIN) : Infinity;
  const available = deadline === Infinity ? Infinity : deadline - now - CONFIG.TURNOVER_BUFFER;
  if (available >= need) return { type: 'FULL', available };
  if (available >= CONFIG.MIN_USEFUL_CHARGE) return { type: 'PARTIAL', available };
  return { type: 'NONE', available: 0 };
}
function windowsConflict(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd + CONFIG.TURNOVER_BUFFER && bStart < aEnd + CONFIG.TURNOVER_BUFFER;
}

// ===== Deterministic selection (§2.6 / §7) =====
function pickSpotForBooking(state, start, end, excludeIndex = null) {
  const cands = state.spots.filter(s =>
    s.index !== excludeIndex &&
    s.occupancy !== 'ILLEGAL' &&
    !s.calendar.some(w => windowsConflict(start, end, w.start, w.end)));
  cands.sort((a, b) => (a.calendar.length - b.calendar.length) || (a.index - b.index));
  return cands.length ? cands[0].index : null;
}
function pickSpotForWalkin(state, need, now, excludeResvId = null) {
  const virgin = state.spots.filter(s => s.occupancy === 'FREE' && s.claim === null && s.calendar.length === 0);
  if (virgin.length) return { mode: 'FULL', index: virgin.sort((a, b) => a.index - b.index)[0].index };
  const fulls = [], partials = [];
  for (const s of state.spots) {
    if (s.occupancy !== 'FREE' || s.claim !== null || s.calendar.length === 0) continue;
    const fc = fitCheck(s, need, now, excludeResvId);
    if (fc.type === 'FULL') fulls.push({ s, fc });
    else if (fc.type === 'PARTIAL') partials.push({ s, fc });
  }
  const byAvail = (a, b) => (b.fc.available - a.fc.available) || (a.s.index - b.s.index);
  if (fulls.length) { fulls.sort(byAvail); return { mode: 'FULL', index: fulls[0].s.index }; }
  if (partials.length) { partials.sort(byAvail); return { mode: 'PARTIAL', index: partials[0].s.index, available: partials[0].fc.available }; }
  return null;
}
function pickSpotForRemedy(state, need, now) {
  const virgin = state.spots.filter(s => s.occupancy === 'FREE' && s.claim === null && s.calendar.length === 0);
  if (virgin.length) return virgin.sort((a, b) => a.index - b.index)[0].index;
  const opens = [];
  for (const s of state.spots) {
    if (s.occupancy !== 'FREE' || s.claim !== null) continue;
    if (phaseOf(s, now) !== 'OPEN') continue;
    const fc = fitCheck(s, need, now);
    if (fc.type === 'FULL') opens.push({ s, fc });
  }
  if (opens.length) {
    opens.sort((a, b) => (b.fc.available - a.fc.available) || (a.s.index - b.s.index));
    return opens[0].s.index;
  }
  return null;
}

// ===== Queue (§2.7 / §10 — §7.4 v2.4 comparator) =====
function cmp74(a, b) {
  if (a.prio !== b.prio) return a.prio - b.prio;
  if (a.prio <= 1) {
    const ab = a.bookedTick == null ? Infinity : a.bookedTick;
    const bb = b.bookedTick == null ? Infinity : b.bookedTick;
    if (ab !== bb) return ab - bb;
  }
  if (a.seq !== b.seq) return a.seq - b.seq;
  return String(a.vehicleId).localeCompare(String(b.vehicleId));
}
function resortQueue(state) { state.queue.sort(cmp74); }

function rebadgeQueue(state, phase) {
  state.queue.forEach((e, i) => {
    const pos = i + 1;
    if (e.pos !== undefined && e.pos !== pos) log(state, phase, null, `${e.vehicleId}: ` + MSG.APP_QUEUE_MOVED(pos));
    e.pos = pos;
  });
}
function estWait(state, now) {
  let best = Infinity;
  for (const s of state.spots) {
    const free = s.session ? s.session.declaredEndTick : (s.illegal ? s.illegal.leaveTick : now);
    best = Math.min(best, free);
  }
  return Math.max(0, (best === Infinity ? now : best) - now);
}
function loseEntrant(state, vehicleId, resvId, prio, phase) {
  log(state, phase, 'LOST', `${vehicleId}: ` + MSG.APP_QUEUE_FULL(state.queue.length));
  state.lostLog.push({ tick: state.tick, id: vehicleId, cls: resvId ? 'reserved' : 'walkin' });
  log(state, phase, 'LOST', MSG.OPS_QUEUE_OVERFLOW(vehicleId, state.lostLog.length));
  if (prio === 2) state.metrics.lostWalkin++; else state.metrics.lostReserved++;
  if (resvId) { const r = reservationById(state, resvId); if (r) r.state = 'LOST'; }
  const v = vehicleById(state, vehicleId);
  if (v) v.loc = 'gone';
}
function queueInsert(state, entry, phase) {
  if (state.queue.length >= CONFIG.MAX_QUEUE) {
    loseEntrant(state, entry.vehicleId, entry.resvId, entry.prio, phase);
    return false;
  }
  let idx = state.queue.findIndex(e => cmp74(entry, e) < 0);
  if (idx === -1) idx = state.queue.length;
  state.queue.splice(idx, 0, entry);
  const qv = vehicleById(state, entry.vehicleId);
  if (qv) qv.loc = 'queue';
  const pos = idx + 1;
  entry.pos = pos;
  const tag = entry.prio === 0 ? (pos === 1 ? 'FRONT-OF-QUEUE' : 'PRIORITY-Q') : (entry.prio === 1 ? 'PRIORITY-Q' : null);
  log(state, phase, tag, `${entry.vehicleId}: ` + MSG.APP_QUEUE_JOIN(pos, estWait(state, state.tick)));
  rebadgeQueue(state, phase);
  return true;
}
function removeFromQueue(state, entry) {
  const i = state.queue.indexOf(entry);
  if (i >= 0) state.queue.splice(i, 1);
}
function orderedWaiting(state) {
  const out = [];
  const p0q = state.queue.filter(e => e.prio === 0).map(e => ({ cls: 0, kind: 'q', ref: e, bookedTick: e.bookedTick, seq: e.seq }));
  const p0r = state.remoteP0.map(e => ({ cls: 0, kind: 'remote', ref: e, bookedTick: e.bookedTick, seq: e.seq }));
  const p0 = p0q.concat(p0r).sort((a, b) => (a.bookedTick - b.bookedTick) || (a.seq - b.seq));
  out.push(...p0);
  out.push(...state.queue.filter(e => e.prio === 1).map(e => ({ cls: 1, kind: 'q', ref: e, bookedTick: e.bookedTick, seq: e.seq })));
  out.push(...state.queue.filter(e => e.prio === 2).map(e => ({ cls: 2, kind: 'q', ref: e, bookedTick: null, seq: e.seq })));
  return out;
}

// ===== Sessions =====
function startSession(state, spotIndex, vehicle, cappedNeed) {
  const spot = state.spots[spotIndex];
  if (spot.occupancy !== 'FREE') throw new Error('INV-1 violation: startSession on occupied ' + spotName(spotIndex));
  const now = state.tick;
  spot.occupancy = 'CHARGING';
  spot.session = {
    vehicleId: vehicle.id, resvId: null,
    startTick: now, declaredEndTick: now + cappedNeed, actualEndTick: now + cappedNeed + vehicle.overstayExtra,
    overstayAnnounced: false, lastOverstayWarnTick: null,
  };
  spot.claim = null;
  vehicle.loc = 'spot';
  vehicle.spotIndex = spotIndex;
}
function endSession(state, spotIndex, reason) {
  const spot = state.spots[spotIndex];
  const sess = spot.session;
  if (!sess) return;
  state.metrics.sessionsEnded++;
  state.metrics.overstayMinutes += Math.max(0, state.tick - sess.declaredEndTick);
  const v = vehicleById(state, sess.vehicleId);
  spot.occupancy = 'FREE';
  spot.session = null;
  if (v) { v.loc = 'gone'; v.spotIndex = null; log(state, 1, null, `${v.id} finished at ${spotName(spotIndex)} (${Math.round(v.soc)}%) — spot free (${reason}).`); }
}
function spawnVehicle(state, kind, soc, targetSoC, id = null, slotCap = null) {
  const v = {
    id: id || (kind + (state.vehicleSeq++)),
    kind, soc, targetSoC,
    slotCap: slotCap || CONFIG.SLOT_LENGTH,
    loc: 'street', spotIndex: null, shopping: false,
    overstayExtra: nextRand(state) < 0.25 ? randInt(state, 5, 15) : 0,
    spawnTick: state.tick,
  };
  state.vehicles.push(v);
  return v;
}
function removeWindow(state, r) {
  for (const s of state.spots) {
    const i = s.calendar.findIndex(w => w.resvId === r.id);
    if (i >= 0) s.calendar.splice(i, 1);
  }
}
function needOfEntry(state, entry) {
  const v = vehicleById(state, entry.vehicleId);
  if (v) return needOf(v);
  const r = reservationById(state, entry.resvId);
  return Math.min(timeToTarget(r.currentSoC, r.targetSoC), r.window.end - r.window.start);
}

// ===== Claims =====
function hasLiveClaim(state, wrap) {
  return state.spots.some(s => s.claim !== null &&
    (wrap.kind === 'remote' ? (s.claim.remote && s.claim.resvId === wrap.ref.resvId)
                            : (s.claim.vehicleId === wrap.ref.vehicleId)));
}
function createClaim(state, spotIndex, wrap, now) {
  const spot = state.spots[spotIndex];
  const prio = wrap.cls;
  spot.claim = {
    resvId: wrap.kind === 'remote' ? wrap.ref.resvId : wrap.ref.resvId,
    vehicleId: wrap.kind === 'remote' ? null : wrap.ref.vehicleId,
    prio,
    createdTick: now, expiresTick: now + CONFIG.PRECLAIM_GRACE, respondTick: now + CONFIG.CLAIM_RESPOND_DELAY,
    remote: wrap.kind === 'remote',
  };
  if (prio === 0) {
    state.metrics.preclaimsCreated++;
    const r = reservationById(state, spot.claim.resvId);
    if (r) r.state = 'PRECLAIMED';
    log(state, 4, 'PRECLAIM', `${spot.claim.resvId}: ` + MSG.APP_PRECLAIM(spotName(spotIndex), CONFIG.PRECLAIM_GRACE));
  } else {
    log(state, 4, 'ASSIGNED', `${spot.claim.vehicleId}: ` + MSG.APP_SPOT_READY(spotName(spotIndex), CONFIG.PRECLAIM_GRACE));
  }
}
function recordWait(state, prio, waitedFrom, now) {
  state.metrics.waitSum[prio] += now - waitedFrom;
  state.metrics.seatedFromQueue[prio]++;
}

// ===== rerouteHolderEarly (S2 / HOLD-2/3 / STEAL / OVERSTAY-2) =====
function rerouteHolderEarly(state, r, now) {
  if (!r || r.earlyRerouted) return;
  r.earlyRerouted = true;
  const alt = pickSpotForBooking(state, r.window.start, r.window.end, r.spotIndex);
  if (alt !== null) {
    removeWindow(state, r);
    state.spots[alt].calendar.push({ resvId: r.id, start: r.window.start, end: r.window.end });
    state.spots[alt].calendar.sort((a, b) => a.start - b.start);
    r.spotIndex = alt;
    r.earlyRerouted = false;
    log(state, 7, 'REALLOCATED', `${r.id}: ` + MSG.APP_REALLOC(spotName(alt)));
    return;
  }
  if (r.vehicleId !== null) {
    log(state, 7, 'CONFLICT', `${r.id}'s spot is blocked but they're already on site — queue priority applies (remote reroute skipped).`);
    return;
  }
  state.remoteP0.push({ resvId: r.id, bookedTick: r.bookedTick, displacedTick: now, seq: state.entrySeq++ });
  state.remoteP0.sort((a, b) => (a.bookedTick - b.bookedTick) || (a.seq - b.seq));
  r.state = 'CONFLICT';
  log(state, 7, 'CONFLICT', `We're arranging an alternative for ${r.id} — the first spot that opens will be auto-held. (S2)`);
}

// ===== advanceTick — the §8 pipeline =====
function advanceTick(state, cmds) {
  state.tick += 1;
  const now = state.tick;

  // ⓪ physics + accounting + toggles
  for (const spot of state.spots) {
    if (spot.occupancy === 'CHARGING') {
      const v = vehicleById(state, spot.session.vehicleId);
      if (v) v.soc = Math.min(100, v.soc + CONFIG.RATE);
    }
  }
  state.metrics.serviceMinutes += state.spotCount;
  for (const spot of state.spots) {
    if (spot.occupancy === 'CHARGING') state.metrics.chargingMinutes++;
    if (phaseOf(spot, now) === 'OPEN') {
      state.metrics.openPhaseMinutes++;
      if (spot.occupancy === 'CHARGING') state.metrics.openChargingMinutes++;
    }
  }
  for (const c of cmds) {
    if (c.type === 'TOGGLE_SHOPPING') {
      const v = vehicleById(state, c.payload.vehicleId);
      if (v && v.loc === 'queue') { v.shopping = !v.shopping; log(state, 0, null, `${v.id} ${v.shopping ? 'went shopping 🛍 at the konbini' : 'is back from the konbini'}.`); }
    } else if (c.type === 'TOGGLE_AUTO') {
      state.autoTraffic = c.payload.on;
      log(state, 0, null, `Auto traffic ${c.payload.on ? 'ON' : 'OFF'}.`);
    }
  }
  const arrivalsNow = state.reservations.filter(r =>
    r.arrivalTick === now && ['BOOKED', 'HOLD', 'PENDING', 'CONFLICT', 'PRECLAIMED'].includes(r.state));

  // ① Releases
  for (const c of cmds) if (c.type === 'UNPLUG') {
    const s = state.spots[c.payload.spotIndex];
    if (s && s.occupancy === 'CHARGING') endSession(state, c.payload.spotIndex, 'early unplug');
  }
  for (const spot of state.spots) {
    if (spot.occupancy === 'CHARGING' && spot.session.actualEndTick <= now) endSession(state, spot.index, 'target reached');
  }
  for (const c of cmds) if (c.type === 'CLEAR_ILLEGAL') clearIllegal(state, c.payload.spotIndex, now, 'removed by staff');
  for (const spot of state.spots) {
    if (spot.occupancy === 'ILLEGAL' && spot.illegal.leaveTick <= now) clearIllegal(state, spot.index, now, 'left');
  }
  for (const c of cmds) if (c.type === 'CANCEL') cancelReservation(state, c.payload.resvId, now);
  // claim expiries (PRECLAIM-3)
  for (const spot of state.spots) {
    if (spot.claim !== null && spot.claim.expiresTick <= now) {
      const cl = spot.claim;
      spot.claim = null;
      const who = cl.resvId || cl.vehicleId;
      if (cl.prio === 0) {
        const r = reservationById(state, cl.resvId);
        if (r && r.state === 'PRECLAIMED') r.state = 'CONFLICT';
        log(state, 1, 'PRECLAIM', `Pre-claim on ${spotName(spot.index)} expired unused — ${who} keeps queue front; spot returns to service. (PRECLAIM-3)`);
      } else {
        log(state, 1, null, `Claim on ${spotName(spot.index)} for ${who} expired unused — spot returns to service.`);
      }
    }
  }
  purgeResolvedRemotes(state);
  noshowSweep(state, now, arrivalsNow);

  // ② Fulfillment
  resolveClaimResponses(state, now);
  earlyOwnSpotClaims(state, now);
  const ownArr = arrivalsNow
    .filter(r => r.spotIndex !== null && r.arrivalPlan !== 'early' && ['BOOKED', 'HOLD'].includes(r.state))
    .sort((a, b) => (a.bookedTick - b.bookedTick) || (a.id < b.id ? -1 : 1));
  for (const r of ownArr) {
    state.metrics.holdersArrived++;
    const v = spawnVehicle(state, 'R', r.currentSoC, r.targetSoC, r.id, r.window.end - r.window.start);
    r.vehicleId = v.id;
    const spot = state.spots[r.spotIndex];
    if (spot.occupancy === 'FREE' && (spot.claim === null || spot.claim.resvId === r.id)) {
      state.metrics.holdsFreeAtArrival++;
      removeWindow(state, r);
      spot.claim = null;
      startSession(state, r.spotIndex, v, Math.min(needOf(v), r.window.end - now));
      r.state = 'FULFILLED';
      state.metrics.fulfilledOwnSpot++;
      log(state, 2, 'ASSIGNED', `${r.id}: ` + MSG.APP_ARRIVE_OK(spotName(r.spotIndex)));
    } else {
      r._conflictNow = true;
    }
  }

  // ③ Remediation
  for (const r of arrivalsNow.filter(r => r._conflictNow).sort((a, b) => (a.bookedTick - b.bookedTick) || (a.id < b.id ? -1 : 1))) {
    r._conflictNow = false;
    remedyLadder(state, r, now);
  }
  matureEarlyHolders(state, now);

  // ④ Queue service — Golden Rule
  serveQueue(state, now);

  // ⑤ New arrivals: holders first, then walk-ins & rule-breakers
  for (const r of arrivalsNow.filter(r => r.state === 'PENDING').sort((a, b) => (a.bookedTick - b.bookedTick) || (a.id < b.id ? -1 : 1)))
    pendingArrive(state, r, now);
  for (const r of arrivalsNow.filter(r => r.arrivalPlan === 'early' && r.spotIndex !== null && ['BOOKED', 'HOLD'].includes(r.state))
      .sort((a, b) => (a.bookedTick - b.bookedTick) || (a.id < b.id ? -1 : 1)))
    earlyHolderArrive(state, r, now);
  // remote P0 conversion: rerouted holder physically arrives with no claim yet → join queue as P0
  for (const r of arrivalsNow.filter(r => r.state === 'CONFLICT' && state.remoteP0.some(e => e.resvId === r.id))) {
    const ei = state.remoteP0.findIndex(e => e.resvId === r.id);
    const remote = state.remoteP0.splice(ei, 1)[0];
    const v = r.vehicleId ? vehicleById(state, r.vehicleId) : spawnVehicle(state, 'R', r.currentSoC, r.targetSoC, r.id, r.window.end - r.window.start);
    r.vehicleId = v.id;
    queueInsert(state, {
      vehicleId: v.id, resvId: r.id, prio: 0, entryKind: 'displaced', bookedTick: r.bookedTick,
      seq: remote.seq, enqueuedTick: now, displacedTick: remote.displacedTick,
    }, 5);
  }
  for (const c of cmds) if (c.type === 'WALKIN') walkinArrive(state, c.payload, now);
  for (const c of cmds) if (c.type === 'ILLEGAL') illegalPark(state, now);
  for (const c of cmds) if (c.type === 'STEALER') stealerPark(state, now);
  if (state.autoTraffic) {
    if (nextRand(state) < CONFIG.AUTO_P_WALKIN) walkinArrive(state, { currentSoC: null, targetSoC: CONFIG.DEFAULT_TARGET_SOC, partialPolicy: 'random' }, now);
    if (nextRand(state) < CONFIG.AUTO_P_ILLEGAL) illegalPark(state, now);
    if (nextRand(state) < CONFIG.AUTO_P_STEALER) stealerPark(state, now);
  }

  // ⑥ New bookings
  for (const c of cmds) if (c.type === 'BOOK') book(state, c.payload, now);
  if (state.autoTraffic && nextRand(state) < CONFIG.AUTO_P_BOOK) {
    const startTick = Math.ceil((now + randInt(state, 15, 90)) / CONFIG.SLOT_GRID) * CONFIG.SLOT_GRID;
    const plan = ['early', 'ontime', 'late', 'noshow'][randInt(state, 0, 3)];
    book(state, { startTick, targetSoC: CONFIG.DEFAULT_TARGET_SOC, currentSoC: null, arrivalPlan: plan, userId: null }, now);
  }

  // ⑦ Transitions
  noshowWarnings(state, now);
  holdStarts(state, now);
  overstayChecks(state, now);
  illegalEscalations(state, now);
  // ⑧ render happens outside the engine
}

// ---- ① helpers ----
function clearIllegal(state, spotIndex, now, how) {
  const spot = state.spots[spotIndex];
  if (!spot || spot.occupancy !== 'ILLEGAL') return;
  state.metrics.illegalClearedCount++;
  state.metrics.illegalClearMinutesSum += now - spot.illegal.startTick;
  const v = vehicleById(state, spot.illegal.vehicleId);
  spot.occupancy = 'FREE';
  spot.illegal = null;
  if (v) { v.loc = 'gone'; v.spotIndex = null; }
  log(state, 1, null, `${spotName(spotIndex)} cleared (${v ? v.id : '?'} ${how}) — spot FREE.`);
}
function cancelReservation(state, resvId, now) {
  const r = reservationById(state, resvId);
  if (!r || !['BOOKED', 'HOLD', 'PENDING', 'CONFLICT', 'PRECLAIMED'].includes(r.state)) return;
  removeWindow(state, r);
  for (const s of state.spots) if (s.claim && s.claim.resvId === r.id) s.claim = null;
  const qe = state.queue.find(e => e.resvId === r.id);
  if (qe) {
    removeFromQueue(state, qe);
    const v = vehicleById(state, qe.vehicleId);
    if (v) v.loc = 'gone';
    rebadgeQueue(state, 1);
  }
  const ri = state.remoteP0.findIndex(e => e.resvId === r.id);
  if (ri >= 0) state.remoteP0.splice(ri, 1);
  r.state = 'RELEASED';
  r.stateReason = 'cancelled';
  log(state, 1, null, `${r.id} cancelled — reservation released.`);
}
function purgeResolvedRemotes(state) {
  state.remoteP0 = state.remoteP0.filter(e => {
    const r = reservationById(state, e.resvId);
    return r !== null && (r.state === 'CONFLICT' || r.state === 'PRECLAIMED');
  });
}
function noshowSweep(state, now, arrivalsNow) {
  for (const spot of state.spots) {
    for (const w of spot.calendar.slice()) {
      if (now < w.start + CONFIG.NOSHOW_GRACE) continue;
      const r = reservationById(state, w.resvId);
      if (!r || !['BOOKED', 'HOLD'].includes(r.state)) continue;   // state guard: CONFLICT/PRECLAIMED windows are kept for TIE-7
      if (arrivalsNow.includes(r)) continue;                        // TIE-4: served, not swept
      const i = spot.calendar.indexOf(w);
      if (i >= 0) spot.calendar.splice(i, 1);
      r.state = 'RELEASED';
      r.stateReason = 'noshow';
      state.metrics.noshowReleased++;
      log(state, 1, 'NO-SHOW', `${r.id}: ` + MSG.APP_NOSHOW_CANCEL(spotName(spot.index), CONFIG.NOSHOW_GRACE));
    }
  }
  for (const r of state.reservations) {
    if (r.state === 'PENDING' && r.arrivalPlan === 'noshow' && now >= r.window.start + CONFIG.NOSHOW_GRACE) {
      r.state = 'RELEASED';
      r.stateReason = 'noshow';
      state.metrics.noshowReleased++;
      log(state, 1, 'NO-SHOW', `${r.id}: pending reservation released (no arrival within ${CONFIG.NOSHOW_GRACE} min of start).`);
    }
  }
  for (const entry of state.remoteP0.slice()) {
    const r = reservationById(state, entry.resvId);
    if (!r) { state.remoteP0.splice(state.remoteP0.indexOf(entry), 1); continue; }
    if (r.vehicleId !== null) continue;                 // physically arrived — not a no-show
    if (arrivalsNow.includes(r)) continue;              // TIE-4 symmetry: arriving this tick
    if (now < r.window.start + CONFIG.NOSHOW_GRACE) continue;
    state.remoteP0.splice(state.remoteP0.indexOf(entry), 1);
    for (const sp of state.spots) if (sp.claim && sp.claim.resvId === r.id) sp.claim = null;
    removeWindow(state, r);
    r.state = 'RELEASED';
    r.stateReason = 'noshow';
    state.metrics.noshowReleased++;
    log(state, 1, 'NO-SHOW', `${r.id}: ` + MSG.APP_NOSHOW_CANCEL(r.spotIndex !== null ? spotName(r.spotIndex) : 'the station', CONFIG.NOSHOW_GRACE));
  }
}

// ---- ② helpers ----
function resolveClaimResponses(state, now) {
  for (const spot of state.spots) {
    const cl = spot.claim;
    if (cl === null || cl.respondTick > now || spot.occupancy !== 'FREE') continue;
    if (cl.remote) {
      const r = reservationById(state, cl.resvId);
      if (!r || r.state !== 'CONFLICT' && r.state !== 'PRECLAIMED') { spot.claim = null; continue; }
      if (r.arrivalTick === null || r.arrivalTick > now) continue;
      const v = r.vehicleId ? vehicleById(state, r.vehicleId) : spawnVehicle(state, 'R', r.currentSoC, r.targetSoC, r.id, r.window.end - r.window.start);
      r.vehicleId = v.id;
      const ri = state.remoteP0.findIndex(e => e.resvId === r.id);
      const remote = ri >= 0 ? state.remoteP0.splice(ri, 1)[0] : null;
      seatClaimed(state, spot, v, r, cl, remote ? remote.displacedTick : now, now);
    } else {
      const entry = state.queue.find(e => e.vehicleId === cl.vehicleId);
      if (!entry) { spot.claim = null; continue; }
      const v = vehicleById(state, entry.vehicleId);
      if (v.shopping) continue;                       // not ready — claim keeps ticking toward expiry
      removeFromQueue(state, entry);
      rebadgeQueue(state, 2);
      const r = entry.resvId ? reservationById(state, entry.resvId) : null;
      seatClaimed(state, spot, v, r, cl, entry.enqueuedTick, now);
    }
  }
}
function seatClaimed(state, spot, v, r, cl, waitedFrom, now) {
  spot.claim = null;
  let need = needOf(v);
  if (r) {
    removeWindow(state, r);
    if (spot.index === r.spotIndex) state.metrics.fulfilledOwnSpot++; else state.metrics.reallocSeated++;
    r.state = 'FULFILLED';
  }
  startSession(state, spot.index, v, need);
  if (cl.prio === 0) state.metrics.preclaimsTaken++;
  recordWait(state, cl.prio, waitedFrom, now);
  log(state, 2, 'ASSIGNED', `${v.id} took ${spotName(spot.index)} from the queue${cl.prio === 0 ? ' (pre-claim honored)' : ''}.`);
}
function earlyOwnSpotClaims(state, now) {
  for (const entry of state.queue.slice()) {
    if (entry.entryKind !== 'early') continue;
    const r = reservationById(state, entry.resvId);
    const spot = state.spots[r.spotIndex];
    if (now >= r.window.start - CONFIG.HOLD_MARGIN &&
        spot.occupancy === 'FREE' && (spot.claim === null || spot.claim.resvId === r.id)) {
      removeFromQueue(state, entry);           // out-of-FIFO exit BY DESIGN (INV-3: the held spot is exclusively theirs)
      const v = vehicleById(state, entry.vehicleId);
      removeWindow(state, r);
      spot.claim = null;
      startSession(state, r.spotIndex, v, Math.min(needOf(v), r.window.end - now));
      r.state = 'FULFILLED';
      state.metrics.fulfilledOwnSpot++;
      recordWait(state, entry.prio, entry.enqueuedTick, now);
      log(state, 2, 'ASSIGNED', `${r.id} left the queue for their reserved ${spotName(r.spotIndex)} (hold began).`);
      rebadgeQueue(state, 2);
    }
  }
}

// ---- ③ helpers ----
function remedyLadder(state, r, now) {
  r.state = 'CONFLICT';
  state.metrics.conflicts++;
  const spot = state.spots[r.spotIndex];
  const occupantId = spot.session ? spot.session.vehicleId : (spot.illegal ? spot.illegal.vehicleId : (spot.claim ? (spot.claim.vehicleId || spot.claim.resvId) : '?'));
  log(state, 3, 'CONFLICT', `${r.id} arrived — ${spotName(r.spotIndex)} occupied by ${occupantId}.`);
  const v = vehicleById(state, r.vehicleId);
  const alt = pickSpotForRemedy(state, needOf(v), now);
  if (alt !== null) {
    removeWindow(state, r);
    startSession(state, alt, v, needOf(v));
    r.state = 'FULFILLED';
    state.metrics.reallocSeated++;
    log(state, 3, 'REALLOCATED', `${r.id}: ` + MSG.APP_REALLOC(spotName(alt)));
  } else if (queueInsert(state, {
      vehicleId: v.id, resvId: r.id, prio: 0, entryKind: 'displaced', bookedTick: r.bookedTick,
      seq: state.entrySeq++, enqueuedTick: now, displacedTick: now }, 3)) {
    log(state, 3, 'FRONT-OF-QUEUE', `${r.id}: ` + MSG.APP_QUEUE_1());   // window stays on calendar for TIE-7
  } else {
    r.state = 'LOST';                                                    // ARRIVE-4; metrics inside queueInsert
  }
}
function matureEarlyHolders(state, now) {
  for (const entry of state.queue.slice()) {
    if (entry.entryKind !== 'early') continue;
    const r = reservationById(state, entry.resvId);
    if (r.window.start !== now) continue;
    r.state = 'CONFLICT';
    state.metrics.conflicts++;
    log(state, 3, 'CONFLICT', `${r.id}'s reservation time arrived while queued — ${spotName(r.spotIndex)} is blocked.`);
    const alt = pickSpotForRemedy(state, needOfEntry(state, entry), now);
    if (alt !== null) {
      removeFromQueue(state, entry);
      removeWindow(state, r);
      startSession(state, alt, vehicleById(state, entry.vehicleId), needOfEntry(state, entry));
      r.state = 'FULFILLED';
      state.metrics.reallocSeated++;
      recordWait(state, entry.prio, entry.enqueuedTick, now);
      log(state, 3, 'REALLOCATED', `${r.id}: ` + MSG.APP_REALLOC(spotName(alt)));
      rebadgeQueue(state, 3);
    } else {
      entry.prio = 0;
      entry.displacedTick = now;
      entry.entryKind = 'displaced';        // bookedTick unchanged — ranks within P0 by booking time (§7.4)
      resortQueue(state);
      rebadgeQueue(state, 3);
      log(state, 3, 'FRONT-OF-QUEUE', `${r.id}: ` + MSG.APP_QUEUE_1());  // window stays (TIE-7)
    }
  }
}

// ---- ④ Queue service — two passes ----
function serveQueue(state, now) {
  const freeUnclaimed = i => { const s = state.spots[i]; return s.occupancy === 'FREE' && s.claim === null; };
  // pass 1 — TIE-7 own-spot claims first
  for (const wrap of orderedWaiting(state)) {
    if (wrap.cls !== 0) continue;
    if (hasLiveClaim(state, wrap)) continue;
    const r = reservationById(state, wrap.ref.resvId);
    if (r && (r.state === 'CONFLICT' || r.state === 'PRECLAIMED') && r.spotIndex !== null && freeUnclaimed(r.spotIndex)) createClaim(state, r.spotIndex, wrap, now);
  }
  // pass 2 — general: earlier booking first within P0/P1; a walk-in is never served while any holder waits
  for (const wrap of orderedWaiting(state)) {
    if (wrap.kind === 'remote') {
      const rr = reservationById(state, wrap.ref.resvId);
      if (!rr || rr.state !== 'CONFLICT' && rr.state !== 'PRECLAIMED') continue;
    }
    if (hasLiveClaim(state, wrap)) continue;
    let target = null;
    let need;
    if (wrap.kind === 'remote') {
      const rr = reservationById(state, wrap.ref.resvId);
      need = Math.min(timeToTarget(rr.currentSoC, rr.targetSoC), rr.window.end - rr.window.start);
    } else {
      need = needOfEntry(state, wrap.ref);
    }
    if (wrap.cls === 0) {
      target = pickSpotForRemedy(state, need, now);
    } else {
      const pick = pickSpotForWalkin(state, need, now, wrap.ref.entryKind === 'early' ? wrap.ref.resvId : null);
      if (pick !== null && pick.mode === 'FULL') target = pick.index;
    }
    if (target !== null) createClaim(state, target, wrap, now);   // claims exclude the spot for later entries (INV-3)
  }
}

// ---- ⑤ helpers ----
function pendingArrive(state, r, now) {
  const v = spawnVehicle(state, 'R', r.currentSoC, r.targetSoC, r.id, r.window.end - r.window.start);
  r.vehicleId = v.id;
  const pick = pickSpotForWalkin(state, needOf(v), now);
  if (pick !== null && pick.mode === 'FULL') {
    startSession(state, pick.index, v, needOf(v));
    r.state = 'FULFILLED';
    log(state, 5, 'ASSIGNED', `${r.id} (pending) arrived — seated at open ${spotName(pick.index)}. (PENDING-1)`);
  } else {
    queueInsert(state, {
      vehicleId: v.id, resvId: r.id, prio: 1, entryKind: 'pending', bookedTick: r.bookedTick,
      seq: state.entrySeq++, enqueuedTick: now, displacedTick: null }, 5);
  }
}
function earlyHolderArrive(state, r, now) {
  state.metrics.holdersArrived++;
  const v = spawnVehicle(state, 'R', r.currentSoC, r.targetSoC, r.id, r.window.end - r.window.start);
  r.vehicleId = v.id;
  const need = needOf(v);
  const spot = state.spots[r.spotIndex];
  const ownFree = spot.occupancy === 'FREE' && (spot.claim === null || spot.claim.resvId === r.id);
  if (ownFree && (now >= r.window.start - CONFIG.HOLD_MARGIN || fitCheck(spot, need, now, r.id).type === 'FULL')) {
    removeWindow(state, r);
    spot.claim = null;
    startSession(state, r.spotIndex, v, need);
    r.state = 'FULFILLED';
    state.metrics.fulfilledOwnSpot++;
    log(state, 5, 'ASSIGNED', `${r.id} arrived early — their reserved ${spotName(r.spotIndex)} was open, seated now.`);
  } else {
    const pick = pickSpotForWalkin(state, need, now, r.id);       // PARTIAL never offered to holders
    if (pick !== null && pick.mode === 'FULL') {
      removeWindow(state, r);
      startSession(state, pick.index, v, need);
      r.state = 'FULFILLED';
      state.metrics.reallocSeated++;
      log(state, 5, 'ASSIGNED', `${r.id} arrived early — redirected to open ${spotName(pick.index)}.`);
    } else {
      const ok = queueInsert(state, {
        vehicleId: v.id, resvId: r.id, prio: 1, entryKind: 'early', bookedTick: r.bookedTick,
        seq: state.entrySeq++, enqueuedTick: now, displacedTick: null }, 5);
      // window STAYS on the calendar — their spot still turns HELD at start−margin
      if (ok) log(state, 5, null, `${r.id} arrived early — waiting in queue until their ${fmtT(r.window.start)} reservation.`);
    }
  }
}
function queueOrLose(state, v, prio, now) {
  queueInsert(state, {
    vehicleId: v.id, resvId: null, prio, entryKind: 'walkin', bookedTick: null,
    seq: state.entrySeq++, enqueuedTick: now, displacedTick: null }, 5);
}
function walkinArrive(state, payload, now) {
  state.metrics.walkinArrivals++;
  const v = spawnVehicle(state, 'W', payload.currentSoC ?? randInt(state, 15, 45), payload.targetSoC);
  const need = needOf(v);
  const pick = pickSpotForWalkin(state, need, now);
  if (pick === null) {
    queueOrLose(state, v, 2, now);                                        // QUEUE-1/2
  } else if (pick.mode === 'FULL') {
    startSession(state, pick.index, v, need);                             // WALK-1
    log(state, 5, null, `${v.id} walked in — charging at ${spotName(pick.index)} (${need} min).`);
  } else {
    log(state, 5, null, `${v.id}: ` + MSG.APP_PARTIAL_OFFER(need, spotName(pick.index), pick.available));
    const accept = payload.partialPolicy === 'accept' ||
                   (payload.partialPolicy === 'random' && nextRand(state) < 0.6);
    if (accept) {
      startSession(state, pick.index, v, Math.min(need, pick.available)); // WALK-2 (capped by deadline)
      log(state, 5, null, `${v.id} accepted the partial offer at ${spotName(pick.index)} (${pick.available} min).`);
    } else {
      log(state, 5, null, `${v.id} declined the partial offer — joining the queue.`);
      queueOrLose(state, v, 2, now);                                      // WALK-3
    }
  }
}
function illegalPark(state, now) {
  const free = state.spots.filter(s => s.occupancy === 'FREE');
  const reserved = free.filter(s => s.calendar.length > 0 || s.claim !== null);
  const candidates = reserved.length ? reserved : free;
  if (!candidates.length) {
    log(state, 5, null, 'Illegal-park attempt — no unoccupied spot; the car drove off. (ILLEGAL-4)');
    return;
  }
  const spot = candidates[Math.floor(nextRand(state) * candidates.length)];
  const kind = nextRand(state) < 0.5 ? 'N' : 'E';
  const wasHeld = phaseOf(spot, now) === 'HELD';
  const stolenClaim = spot.claim;
  const heldFor = wasHeld ? nextWindow(spot, now) : null;
  const v = spawnVehicle(state, kind, 0, 0);
  v.loc = 'spot';
  v.spotIndex = spot.index;
  spot.occupancy = 'ILLEGAL';
  spot.illegal = { vehicleId: v.id, kind, startTick: now, leaveTick: now + randInt(state, 20, 60), escalationStep: 0 };
  state.metrics.illegalEvents++;
  log(state, 5, 'ALERT', MSG.OPS_ILLEGAL(spotName(spot.index), v.id, kind === 'N' ? 'Non-EV' : 'EV not charging'));
  if (wasHeld || stolenClaim) {
    const wrongedId = stolenClaim ? stolenClaim.resvId : (heldFor ? heldFor.resvId : null);
    if (stolenClaim) spot.claim = null;                                    // beneficiary keeps front
    if (wrongedId) {
      log(state, 5, 'ALERT', MSG.OPS_ILLEGAL_HELD(spotName(spot.index), wrongedId));
      log(state, 5, 'ALERT', `${wrongedId}: ` + MSG.APP_ILLEGAL_MY_SPOT());
      rerouteHolderEarly(state, reservationById(state, wrongedId), now);
    }
  }
}
function stealerPark(state, now) {
  const target = state.spots.find(s => s.occupancy === 'FREE' && (phaseOf(s, now) === 'HELD' || s.claim !== null));
  if (!target) {
    log(state, 5, null, 'Stealer spawned but no HELD spot exists — drove off.');
    return;
  }
  const stolenClaim = target.claim;
  const w = nextWindow(target, now);
  const wrongedId = stolenClaim ? stolenClaim.resvId : (w ? w.resvId : null);
  const v = spawnVehicle(state, 'X', randInt(state, 15, 45), CONFIG.DEFAULT_TARGET_SOC);
  target.claim = null;
  startSession(state, target.index, v, needOf(v));
  log(state, 5, 'SOFT-ENFORCE', MSG.OPS_STEALER(v.id, spotName(target.index), wrongedId || (stolenClaim ? stolenClaim.vehicleId : '?')));
  if (wrongedId) rerouteHolderEarly(state, reservationById(state, wrongedId), now);
}

// ---- ⑥ booking ----
function book(state, payload, now) {
  const dur = payload.durationMin || CONFIG.SLOT_LENGTH;
  const startTick = payload.startTick;
  if (!(now < startTick && startTick <= now + CONFIG.BOOK_AHEAD_MAX && startTick % CONFIG.SLOT_GRID === 0)) {
    log(state, 6, 'ALERT', `Booking rejected: ${fmtClock(startTick)} is not a valid slot time (10-min grid) within 12 h. (§1.3/BOOK-1)`);
    return;
  }
  if (payload.userId) {
    const blocked = state.reservations.some(r => r.userId === payload.userId && (
      ['BOOKED', 'PENDING', 'HOLD', 'CONFLICT', 'PRECLAIMED'].includes(r.state) ||
      (r.state === 'FULFILLED' && state.spots.some(s => s.session && s.session.vehicleId === r.vehicleId)) ||
      r.window.end + CONFIG.REBOOK_MARGIN > now));
    if (blocked) {
      log(state, 6, 'ALERT', `Booking rejected for ${payload.userId}: one reservation per station at a time; re-book allowed from ${fmtT(0)}. (BOOK-7)`.replace(fmtT(0), fmtT((state.reservations.filter(r => r.userId === payload.userId).map(r => r.window.end + CONFIG.REBOOK_MARGIN).sort((a, b) => b - a)[0]) || now)));
      return;
    }
  }
  const id = 'R' + (state.vehicleSeq++);
  const r = {
    id, userId: payload.userId || id,
    spotIndex: null,
    window: { start: startTick, end: startTick + dur },
    currentSoC: payload.currentSoC ?? randInt(state, 15, 45),
    targetSoC: payload.targetSoC,
    state: 'BOOKED', stateReason: '',
    arrivalPlan: payload.arrivalPlan,
    arrivalTick: null, vehicleId: null, earlyRerouted: false,
    bookedTick: now,
  };
  if (r.arrivalPlan === 'early') {
    const t = Math.max(now + 1, startTick - randInt(state, 5, 15));
    if (t >= startTick) { r.arrivalPlan = 'ontime'; r.arrivalTick = startTick; }
    else r.arrivalTick = t;
  } else if (r.arrivalPlan === 'ontime') r.arrivalTick = startTick;
  else if (r.arrivalPlan === 'late') r.arrivalTick = startTick + randInt(state, 1, CONFIG.NOSHOW_GRACE - 1);
  else r.arrivalTick = null;
  state.reservations.push(r);
  state.metrics.bookedCount++;
  const spot = pickSpotForBooking(state, r.window.start, r.window.end);
  if (spot === null) {
    r.state = 'PENDING';
    log(state, 6, 'RESV-PENDING', `${r.id}: no spot can host ${fmtT(r.window.start)}–${fmtT(r.window.end)} — reservation is PENDING; priority entry on arrival.`);
  } else {
    r.spotIndex = spot;
    state.spots[spot].calendar.push({ resvId: r.id, start: r.window.start, end: r.window.end });
    state.spots[spot].calendar.sort((a, b) => a.start - b.start);
    log(state, 6, 'RESV', `${r.id}: ` + MSG.APP_BOOK_OK(spotName(spot), fmtT(r.window.start), dur, fmtT(r.window.start - CONFIG.HOLD_MARGIN)));
  }
}

// ---- ⑦ transitions ----
function noshowWarnings(state, now) {
  for (const r of state.reservations) {
    if (r.window.start === now && ['BOOKED', 'HOLD'].includes(r.state) && (r.arrivalTick === null || r.arrivalTick > now)) {
      log(state, 7, 'ALERT', `${r.id}: ` + MSG.APP_NOSHOW_WARN(r.spotIndex !== null ? spotName(r.spotIndex) : 'the station', fmtT(r.window.start), CONFIG.NOSHOW_GRACE));
    }
  }
}
function holdStarts(state, now) {
  for (const spot of state.spots) {
    for (const w of spot.calendar) {
      const r = reservationById(state, w.resvId);
      if (!r || r.state !== 'BOOKED') continue;
      if (now < w.start - CONFIG.HOLD_MARGIN || now >= w.start + CONFIG.NOSHOW_GRACE) continue;
      r.state = 'HOLD';
      state.metrics.holdsEntered++;
      if (spot.occupancy === 'FREE') {
        log(state, 7, 'HOLD', `${r.id}: ` + MSG.APP_HOLD_START(spotName(spot.index), fmtT(w.start)));       // HOLD-1
      } else if (spot.occupancy === 'CHARGING') {
        if (spot.session.declaredEndTick + CONFIG.TURNOVER_BUFFER <= w.start) {
          log(state, 7, null, `${spotName(spot.index)} entering hold for ${r.id}; occupant ${spot.session.vehicleId} should finish by ${fmtT(spot.session.declaredEndTick)} — low risk.`);
        } else {                                                                                             // HOLD-2
          log(state, 7, 'HOLD-RISK', `${r.id}: ` + MSG.APP_HOLD_RISK(spotName(spot.index)));
          log(state, 7, 'HOLD-RISK', MSG.OPS_HOLD_RISK(spotName(spot.index), spot.session.vehicleId, r.id, fmtT(w.start)));
          rerouteHolderEarly(state, r, now);
        }
      } else {                                                                                               // HOLD-3
        log(state, 7, 'ALERT', `${spotName(spot.index)} is illegally occupied at hold start for ${r.id} — proactive reroute.`);
        rerouteHolderEarly(state, r, now);
      }
    }
  }
}
function overstayChecks(state, now) {
  for (const spot of state.spots) {
    if (spot.occupancy !== 'CHARGING') continue;
    const sess = spot.session;
    if (now < sess.declaredEndTick || sess.actualEndTick <= now) continue;
    const v = vehicleById(state, sess.vehicleId);
    const w = nextWindow(spot, now);
    const nextHoldStart = w ? w.start - CONFIG.HOLD_MARGIN : Infinity;
    if (!sess.overstayAnnounced) {
      sess.overstayAnnounced = true;
      state.metrics.overstaySessions++;
      if (nextHoldStart >= now + CONFIG.TURNOVER_BUFFER) {
        log(state, 7, 'OVERSTAY', `${v.id} is past their window at ${spotName(spot.index)} — no upcoming pressure, allowed to continue. (OVERSTAY-1)`);
      } else {
        log(state, 7, 'OVERSTAY', `${v.id}: ` + MSG.APP_OVERSTAY(fmtT(sess.declaredEndTick), w.resvId, fmtT(w.start)));
        sess.lastOverstayWarnTick = now;
        rerouteHolderEarly(state, reservationById(state, w.resvId), now);
      }
    } else if (nextHoldStart < now + CONFIG.TURNOVER_BUFFER && w &&
               (sess.lastOverstayWarnTick === null || now - sess.lastOverstayWarnTick >= 2)) {
      log(state, 7, 'OVERSTAY', `${v.id}: ` + MSG.APP_OVERSTAY(fmtT(sess.declaredEndTick), w.resvId, fmtT(w.start)));
      sess.lastOverstayWarnTick = now;
    }
  }
}
function illegalEscalations(state, now) {
  for (const spot of state.spots) {
    if (spot.occupancy !== 'ILLEGAL') continue;
    const il = spot.illegal;
    const age = now - il.startTick;
    if (age >= 5 && il.escalationStep < 2) {
      il.escalationStep = 2;
      log(state, 7, 'ALERT', `${spotName(spot.index)}: illegal occupation ongoing (5 min) — ops escalation step 2.`);
    }
    if (age >= 10 && il.escalationStep < 3) {
      il.escalationStep = 3;
      log(state, 7, 'ALERT', `Host staff / security notified about ${spotName(spot.index)}.`);
    }
  }
}

// ===== Command / replay / snapshot system (§2.10) =====
function deepCopy(s) {
  try { return structuredClone(s); } catch (e) { return JSON.parse(JSON.stringify(s)); }
}

let engineState = initState(DEFAULT_SPOT_COUNT, SEED_DEFAULT);
let commandLog = [];
let snapshots = [{ tick: engineState.tick, state: deepCopy(engineState) }];
let cmdSeq = 0;
let simSec = CONFIG.START_TICK * 60;
let running = false;
let speedFactor = DEFAULT_SPEED_FACTOR;
let scrubDir = 0, scrubMult = 1;
let seed = SEED_DEFAULT;
let lastTs = null;
let wasRunningBeforeScrub = false;

function commandsAt(tick) { return commandLog.filter(c => c.tick === tick); }
function maybeSnapshot(state) {
  if (state.tick % CONFIG.SNAPSHOT_INTERVAL === 0 && !snapshots.some(s => s.tick === state.tick)) {
    snapshots.push({ tick: state.tick, state: deepCopy(state) });
  }
}
function ensureForward(targetTick) {
  let steps = 0;
  while (engineState.tick < targetTick && steps < 600) {
    advanceTick(engineState, commandsAt(engineState.tick + 1));
    maybeSnapshot(engineState);
    steps++;
  }
  if (steps === 600) simSec = engineState.tick * 60;
}
function seekTo(targetTick) {
  let base = snapshots[0];
  for (const s of snapshots) if (s.tick <= targetTick && s.tick > base.tick) base = s;
  engineState = deepCopy(base.state);
  while (engineState.tick < targetTick) advanceTick(engineState, commandsAt(engineState.tick + 1));
  // branching timeline: the rewound-away future is ERASED — one truth only
  commandLog = commandLog.filter(c => c.tick <= targetTick);
  snapshots = snapshots.filter(s => s.tick <= targetTick);
}
function issueCommand(type, payload) {
  const cmd = { seq: ++cmdSeq, tick: engineState.tick + 1, type, payload };
  let idx = commandLog.findIndex(c => c.tick > cmd.tick || (c.tick === cmd.tick && c.seq > cmd.seq));
  if (idx === -1) idx = commandLog.length;
  commandLog.splice(idx, 0, cmd);
  if (!running && scrubDir === 0) {
    simSec = (engineState.tick + 1) * 60;     // paused: auto-step 1 min so the action is visible
    ensureForward(engineState.tick + 1);
    render(engineState);
  }
}
function fullReset(count) {
  commandLog = [];
  cmdSeq = 0;
  engineState = initState(count, seed);
  snapshots = [{ tick: engineState.tick, state: deepCopy(engineState) }];
  simSec = CONFIG.START_TICK * 60;
  running = false;
  scrubDir = 0;
  buildSpotDom(count);
  for (const id in carEls) { carEls[id].remove(); delete carEls[id]; }
  anchorsDirty = true;
  lastLogHead = null;
  render(engineState);
}

// ===== View layer =====
const $ = id => document.getElementById(id);
const lot = $('lot'), rowTop = $('rowTop'), rowBottom = $('rowBottom'), carLayer = $('carLayer');
const queueSlots = $('queueSlots'), queueHeader = $('queueHeader');
const carEls = {};
const CAR_HALF_W = 23, CAR_HALF_H = 13;
const ENTRY_X = -40;                              // off-screen left, on the lane
const exitX = () => anchorCache.lotW + 80;        // off-screen right, on the lane
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');
const carMotion = {};
let anchorsDirty = true;
let anchorCache = { spots: [], qslots: [], laneY: 60, lotW: 1000 };
let lastLogHead = null;
let lastQueueLen = 0;
let bookTimeTouched = false;

function buildSpotDom(count) {
  rowTop.innerHTML = '';
  rowBottom.innerHTML = '';
  rowBottom.style.display = count <= 6 ? 'none' : 'flex';
  const cols = Math.min(count, 6);
  const cellW = Math.max(88, Math.min(156, Math.floor((1080 - (cols - 1) * 12) / cols)));
  for (let i = 0; i < count; i++) {
    const bottom = i >= 6;
    const cell = document.createElement('div');
    cell.className = 'spot-cell' + (bottom ? ' flip' : '');
    cell.style.width = cellW + 'px';
    cell.dataset.index = i;
    cell.innerHTML =
      `<div class="charger">⚡<span class="light l-off"></span></div>` +
      `<div class="spot-zone st-free"><button class="clear-btn" style="display:none">Clear ⚠</button><span class="spot-label">${spotName(i)} · 180 kW</span></div>` +
      `<div class="lcd"><div class="lcd-line lcd-now"></div><div class="lcd-line lcd-next"></div><div class="lcd-line lcd-q"></div></div>`;
    cell.querySelector('.clear-btn').addEventListener('click', () => issueCommand('CLEAR_ILLEGAL', { spotIndex: i }));
    (bottom ? rowBottom : rowTop).appendChild(cell);
  }
  anchorsDirty = true;
}

function measureAnchors() {
  const lotRect = lot.getBoundingClientRect();
  anchorCache.lotW = lot.clientWidth;
  anchorCache.spots = [];
  document.querySelectorAll('.spot-cell').forEach(cell => {
    const zone = cell.querySelector('.spot-zone');
    const zr = zone.getBoundingClientRect();
    anchorCache.spots[Number(cell.dataset.index)] = {
      x: zr.left - lotRect.left + zr.width / 2,
      y: zr.top - lotRect.top + zr.height / 2,
    };
  });
  const laneR = $('lane').getBoundingClientRect();
  anchorCache.laneY = laneR.top - lotRect.top + laneR.height / 2;
  anchorCache.qslots = [];
  queueSlots.querySelectorAll('.qslot').forEach((q, i) => {
    const qr = q.getBoundingClientRect();
    anchorCache.qslots[i] = { x: qr.left - lotRect.left + qr.width / 2, y: qr.top - lotRect.top + qr.height / 2 };
  });
  anchorsDirty = false;
}

function placeCar(el, id, x, y) {
  if (carMotion[id] && carMotion[id].anim) carMotion[id].anim.cancel();
  el.style.left = (x - CAR_HALF_W) + 'px';
  el.style.top = (y - CAR_HALF_H) + 'px';
  carMotion[id] = { key: carMotion[id] ? carMotion[id].key : null, x, y, anim: null };
}
function visualPos(el) {
  const cs = getComputedStyle(el);
  return { x: parseFloat(cs.left) + CAR_HALF_W, y: parseFloat(cs.top) + CAR_HALF_H };
}
function buildPath(from, to, direct) {
  if (direct === true || Math.abs(from.y - to.y) < 1) return [from, to];
  const laneY = anchorCache.laneY;
  const raw = [from, { x: from.x, y: laneY }, { x: to.x, y: laneY }, to];
  const pts = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(raw[i].x - prev.x, raw[i].y - prev.y) >= 1) pts.push(raw[i]);
  }
  return pts.length >= 2 ? pts : [from, to];
}
function animateCar(el, id, path, onDone = null) {
  const segLens = [];
  for (let i = 1; i < path.length; i++) segLens.push(Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const total = segLens.reduce((a, b) => a + b, 0);
  if (total < 1) {
    placeCar(el, id, path[path.length - 1].x, path[path.length - 1].y);
    if (onDone) onDone();
    return;
  }
  const duration = Math.max(350, Math.min(1300, total * 1.1));
  let cum = 0;
  const keyframes = path.map((p, i) => {
    if (i > 0) cum += segLens[i - 1];
    return { left: (p.x - CAR_HALF_W) + 'px', top: (p.y - CAR_HALF_H) + 'px', offset: cum / total };
  });
  const anim = el.animate(keyframes, { duration, easing: 'ease-in-out', fill: 'forwards' });
  const dest = path[path.length - 1];
  anim.onfinish = () => {
    el.style.left = (dest.x - CAR_HALF_W) + 'px';
    el.style.top = (dest.y - CAR_HALF_H) + 'px';
    anim.cancel();
    if (carMotion[id]) carMotion[id].anim = null;
    if (onDone) onDone();
  };
  carMotion[id] = { key: carMotion[id] ? carMotion[id].key : null, x: dest.x, y: dest.y, anim };
}

const TAG_FAMILY = {
  'RESV': 'book', 'RESV-PENDING': 'book', 'HOLD': 'book', 'PRECLAIM': 'book', 'REALLOCATED': 'book',
  'ALERT': 'alert', 'CONFLICT': 'alert', 'NO-SHOW': 'alert', 'LOST': 'alert', 'SOFT-ENFORCE': 'alert', 'HOLD-RISK': 'alert', 'OVERSTAY': 'alert',
  'FRONT-OF-QUEUE': 'wait', 'PRIORITY-Q': 'wait',
  'ASSIGNED': 'ok',
};
const PH_GLYPH = ['⓪', '①', '②', '③', '④', '⑤', '⑥', '⑦'];

function fmtRatio(num, den, pct = true) {
  if (!den) return '—';
  return pct ? Math.round(100 * num / den) + '%' : (num / den).toFixed(1);
}

function render(state) {
  $('clock').textContent = fmtClock(state.tick);
  const now = state.tick;

  // spots
  const pendingCount = state.reservations.filter(r => r.state === 'PENDING').length;
  document.querySelectorAll('.spot-cell').forEach(cell => {
    const i = Number(cell.dataset.index);
    const spot = state.spots[i];
    if (!spot) return;
    const light = cell.querySelector('.light');
    const zone = cell.querySelector('.spot-zone');
    const clearBtn = cell.querySelector('.clear-btn');
    const [lnNow, lnNext, lnQ] = cell.querySelectorAll('.lcd-line');
    const phase = phaseOf(spot, now);
    let lightCls = 'l-off', zoneCls = 'st-free', nowMsg = MSG.LCD_NOW_FREE(), alert = false;
    if (spot.occupancy === 'ILLEGAL') {
      lightCls = 'l-illegal'; zoneCls = 'st-illegal'; nowMsg = MSG.LCD_NOW_ILLEGAL(); alert = true;
    } else if (spot.occupancy === 'CHARGING') {
      const sess = spot.session;
      const v = vehicleById(state, sess.vehicleId);
      lightCls = 'l-charge';
      zoneCls = 'st-charging' + (phase === 'HELD' ? ' st-next-held' : '');
      if (now >= sess.declaredEndTick) {
        zoneCls += ' st-overstay';
        const w = nextWindow(spot, now);
        nowMsg = MSG.LCD_OVERSTAY(w ? fmtT(w.start) : '—');
        alert = true;
      } else {
        nowMsg = MSG.LCD_NOW_CHARGING(v.id, Math.round(v.soc), v.targetSoC, fmtT(sess.declaredEndTick));
      }
    } else if (spot.claim !== null) {
      lightCls = 'l-hold'; zoneCls = 'st-held';
      nowMsg = MSG.LCD_NOW_PRECLAIM(spot.claim.resvId || spot.claim.vehicleId);
    } else if (phase === 'HELD') {
      const w = nextWindow(spot, now);
      lightCls = 'l-hold'; zoneCls = 'st-held';
      nowMsg = MSG.LCD_NOW_HELD(w.resvId, fmtT(w.start));
    } else if (phase === 'OPEN') {
      const w = nextWindow(spot, now);
      lightCls = 'l-dim'; zoneCls = 'st-open';
      nowMsg = MSG.LCD_NOW_OPEN(fmtT(w.start - CONFIG.HOLD_MARGIN));
    }
    light.className = 'light ' + lightCls;
    zone.className = 'spot-zone ' + zoneCls;
    clearBtn.style.display = spot.occupancy === 'ILLEGAL' ? '' : 'none';
    const w0 = spot.calendar.length ? spot.calendar[0] : null;
    const nextMsg = w0 ? MSG.LCD_NEXT_RESV(w0.resvId, fmtT(w0.start), fmtT(w0.start - CONFIG.HOLD_MARGIN))
                       : (state.queue.length ? MSG.LCD_NEXT_QUEUE(state.queue[0].vehicleId) : MSG.LCD_NEXT_NONE());
    const qMsg = MSG.LCD_Q(state.queue.length, pendingCount);
    lnNow.textContent = nowMsg.short;   lnNow.title = nowMsg.full;
    lnNow.classList.toggle('lcd-alert', alert);
    lnNext.textContent = nextMsg.short; lnNext.title = nextMsg.full;
    lnQ.textContent = qMsg.short;       lnQ.title = qMsg.full;
  });

  // queue zone
  queueHeader.textContent = `WAITLIST QUEUE · ${state.queue.length}/${CONFIG.MAX_QUEUE} · P0 → P1 → P2 · holders ranked by booking time`;
  if (queueSlots.children.length !== state.queue.length) {
    queueSlots.innerHTML = '';
    for (let i = 0; i < state.queue.length; i++) {
      const q = document.createElement('div');
      q.className = 'qslot';
      queueSlots.appendChild(q);
    }
    anchorsDirty = true;
  }
  if (state.queue.length !== lastQueueLen) { anchorsDirty = true; lastQueueLen = state.queue.length; }

  if (anchorsDirty) measureAnchors();

  // cars
  const seen = new Set();
  for (const v of state.vehicles) {
    if (v.loc === 'gone') continue;
    seen.add(v.id);
    let el = carEls[v.id];
    let fresh = false;
    if (!el) {
      el = document.createElement('div');
      el.className = 'car kind-' + v.kind;
      el.innerHTML = `<span class="cid">${v.id}</span>`;
      el.dataset.vid = v.id;
      carLayer.appendChild(el);
      carEls[v.id] = el;
      fresh = true;
      el.addEventListener('click', () => {
        const st = engineState;
        const cv = st.vehicles.find(x => x.id === v.id);
        if (!cv) return;
        if (cv.loc === 'spot' && st.spots[cv.spotIndex] && st.spots[cv.spotIndex].occupancy === 'CHARGING')
          issueCommand('UNPLUG', { spotIndex: cv.spotIndex });
        else if (cv.loc === 'queue') issueCommand('TOGGLE_SHOPPING', { vehicleId: cv.id });
      });
    }
    const qi = state.queue.findIndex(e => e.vehicleId === v.id);
    const key =
      qi >= 0 && anchorCache.qslots[qi]                    ? 'queue:' + qi :
      v.loc === 'spot' && anchorCache.spots[v.spotIndex]   ? 'spot:' + v.spotIndex :
                                                             'street';
    const anchor =
      key.indexOf('spot:') === 0  ? anchorCache.spots[v.spotIndex] :
      key.indexOf('queue:') === 0 ? anchorCache.qslots[qi] :
                                    { x: ENTRY_X, y: anchorCache.laneY };
    const snap = lot.classList.contains('scrubbing') || REDUCED_MOTION.matches;
    let m = carMotion[v.id];
    if (fresh) {
      placeCar(el, v.id, ENTRY_X, anchorCache.laneY);
      m = carMotion[v.id];
      m.key = 'street';
    }
    if (snap) {
      placeCar(el, v.id, anchor.x, anchor.y);
      carMotion[v.id].key = key;
    } else if (m.key !== key) {
      const from = m.anim ? visualPos(el) : { x: m.x, y: m.y };
      if (m.anim) m.anim.cancel();
      const direct = String(m.key).indexOf('queue:') === 0 && key.indexOf('queue:') === 0;  // queue shuffles slide directly
      animateCar(el, v.id, buildPath(from, anchor, direct));
      carMotion[v.id].key = key;
    } else if (m.anim === null && (m.x !== anchor.x || m.y !== anchor.y)) {
      placeCar(el, v.id, anchor.x, anchor.y);   // anchors re-measured (resize/spot-count) — resync
      carMotion[v.id].key = key;
    }
    // extras
    let extra = '';
    if (v.loc === 'spot' && state.spots[v.spotIndex] && state.spots[v.spotIndex].occupancy === 'CHARGING')
      extra += `<span class="soc-pill">${Math.round(v.soc)}%→${v.targetSoC}%</span>`;
    if (qi >= 0) {
      const e = state.queue[qi];
      extra += `<span class="badge b${e.prio}">${qi + 1}</span>`;
      if (v.shopping) extra += `<span class="glyph">🛍</span>`;
    }
    if (v.loc === 'spot' && state.spots[v.spotIndex] && state.spots[v.spotIndex].occupancy === 'ILLEGAL')
      extra += `<span class="glyph">💤</span>`;
    el.innerHTML = `<span class="cid">${v.id}</span>` + extra;
  }
  for (const id in carEls) {
    if (!seen.has(id)) {
      const el = carEls[id];
      const m = carMotion[id];
      delete carEls[id];
      if (lot.classList.contains('scrubbing') || REDUCED_MOTION.matches || !m) {
        if (m && m.anim) m.anim.cancel();
        el.remove();
        delete carMotion[id];
      } else {
        const from = m.anim ? visualPos(el) : { x: m.x, y: m.y };
        if (m.anim) m.anim.cancel();
        const out = { x: exitX(), y: anchorCache.laneY };
        animateCar(el, id, buildPath(from, out, false), () => { el.remove(); delete carMotion[id]; });
        setTimeout(() => { el.remove(); delete carMotion[id]; }, 2500);   // safety net if onfinish never fires
      }
    }
  }

  // reservations panel
  const resList = $('resList');
  const rows = state.reservations.slice().reverse();
  resList.innerHTML = rows.map(r => {
    const glyph = { early: '🏃', ontime: '🕐', late: '🐢', noshow: '👻' }[r.arrivalPlan];
    const cancellable = ['BOOKED', 'PENDING', 'HOLD', 'CONFLICT', 'PRECLAIMED'].includes(r.state);
    return `<div class="res-row"><span class="chip kind-R">${r.id}</span>` +
      `<span>${r.spotIndex !== null ? spotName(r.spotIndex) : 'PENDING'}</span>` +
      `<span>${fmtT(r.window.start)}–${fmtT(r.window.end)}</span>` +
      `<span class="rs rs-${r.state}">${r.state}${r.stateReason ? ' · ' + r.stateReason : ''}</span>` +
      `<span title="${r.arrivalPlan}">${glyph}</span>` +
      (cancellable ? `<button class="cancel-btn" data-resv="${r.id}">✕ Cancel</button>` : '') +
      `</div>`;
  }).join('');

  // log (cheap diff)
  const head = state.logs.length ? state.logs[0] : null;
  const logKey = (head ? head.tick + '|' + head.text : '') + '#' + state.logs.length;
  if (logKey !== lastLogHead) {
    lastLogHead = logKey;
    $('log').innerHTML = state.logs.map(l => {
      const fam = l.tag ? TAG_FAMILY[l.tag] || 'book' : null;
      return `<div class="log-line"><span class="log-time">[${fmtClock(l.tick)}]</span>` +
        `<span class="ph">${PH_GLYPH[l.phase]}</span>` +
        (l.tag ? `<span class="tag tagf-${fam}">${l.tag}</span>` : '') +
        escapeHtml(l.text) + `</div>`;
    }).join('');
  }

  // metrics
  const m = state.metrics;
  const tiles = [
    ['★ Open-Phase Capture', fmtRatio(m.openChargingMinutes, m.openPhaseMinutes), true],
    ['Lost Reserved', String(m.lostReserved)],
    ['Resv Fulfillment (own spot)', fmtRatio(m.fulfilledOwnSpot, m.holdersArrived)],
    ['Reallocation Rate', fmtRatio(m.reallocSeated, m.holdersArrived)],
    ['Hold Effectiveness', fmtRatio(m.holdsFreeAtArrival, m.holdsEntered)],
    ['Conflict Rate', fmtRatio(m.conflicts, m.holdsEntered)],
    ['Lost Walk-in Rate', fmtRatio(m.lostWalkin, m.walkinArrivals)],
    ['Mean Wait P0/P1/P2 (min)', [0, 1, 2].map(k => m.seatedFromQueue[k] ? (m.waitSum[k] / m.seatedFromQueue[k]).toFixed(1) : '—').join(' / ')],
    ['Spot Utilization', fmtRatio(m.chargingMinutes, m.serviceMinutes)],
    ['No-show Rate', fmtRatio(m.noshowReleased, m.bookedCount)],
    ['Overstay Rate · mean min', fmtRatio(m.overstaySessions, m.sessionsEnded) + ' · ' + (m.overstaySessions ? (m.overstayMinutes / m.overstaySessions).toFixed(1) : '—')],
    ['Illegal count · MTTC', m.illegalEvents + ' · ' + (m.illegalClearedCount ? (m.illegalClearMinutesSum / m.illegalClearedCount).toFixed(1) + ' min' : '—')],
    ['Pre-claim Success', fmtRatio(m.preclaimsTaken, m.preclaimsCreated)],
  ];
  $('metricsGrid').innerHTML = tiles.map(([label, val, star]) =>
    `<div class="metric-tile${star ? ' star' : ''}"><div class="mv">${val}</div><div class="ml">${label}</div></div>`).join('');

  // booking form defaults & user select
  if (!bookTimeTouched && document.activeElement !== $('bookTime')) {
    $('bookTime').value = fmtT(Math.ceil((now + 30) / CONFIG.SLOT_GRID) * CONFIG.SLOT_GRID);
  }
  const userSel = $('bookUser');
  const users = [...new Set(state.reservations.map(r => r.userId))];
  const cur = userSel.value;
  const want = '<option value="">new user</option>' + users.map(u => `<option value="${u}">${u}</option>`).join('');
  if (userSel.innerHTML !== want) { userSel.innerHTML = want; userSel.value = users.includes(cur) ? cur : ''; }

  // stealer button
  $('btnStealer').disabled = !state.spots.some(s => s.occupancy === 'FREE' && (phaseOf(s, now) === 'HELD' || s.claim !== null));
  // auto-traffic checkbox mirrors state
  $('autoTrafficToggle').checked = state.autoTraffic;
  $('spotCountVal').textContent = state.spotCount;
}
function escapeHtml(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// ===== Master clock loop (§2.11) =====
function frame(ts) {
  const dtReal = lastTs === null ? 0 : Math.max(0, Math.min(0.25, (ts - lastTs) / 1000));
  lastTs = ts;
  if (scrubDir !== 0) {
    simSec = Math.max(CONFIG.START_TICK * 60, simSec + scrubDir * scrubMult * speedFactor * dtReal);
  } else if (running) {
    simSec += speedFactor * dtReal;
  }
  const targetTick = Math.floor(simSec / 60);
  if (targetTick > engineState.tick) ensureForward(targetTick);
  else if (targetTick < engineState.tick) seekTo(targetTick);
  render(engineState);
  requestAnimationFrame(frame);
}

// ===== UI wiring =====
function setPlayLabel() { $('btnPlay').textContent = running ? '⏸ Pause' : '▶ Play'; }
$('btnPlay').addEventListener('click', () => {
  if (scrubDir !== 0) return;
  running = !running;
  setPlayLabel();
});
function wireHold(id, dir, mult) {
  const btn = $(id);
  btn.addEventListener('pointerdown', (e) => {
    if (scrubDir !== 0) return;
    wasRunningBeforeScrub = running;
    scrubDir = dir; scrubMult = mult;
    lot.classList.add('scrubbing');
    btn.setPointerCapture(e.pointerId);
  });
  const release = () => {
    if (scrubDir === 0) return;
    scrubDir = 0;
    lot.classList.remove('scrubbing');
    running = wasRunningBeforeScrub;
    setPlayLabel();
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('pointerleave', release);
}
wireHold('btnBack1', -1, 1);
wireHold('btnBack5', -1, 5);
wireHold('btnFwd5', 1, 5);

$('speedInput').addEventListener('change', () => {
  const el = $('speedInput');
  const raw = String(el.value).trim();
  const n = Number(raw);
  speedFactor = (raw === '' || !Number.isFinite(n)) ? 60 : Math.max(1, Math.min(600, Math.round(n)));
  el.value = speedFactor;
});
$('holdBeforeInput').addEventListener('change', () => {
  const el = $('holdBeforeInput');
  const holdMin = Number.isFinite(Number(el.value)) && el.value !== ''
    ? Math.max(0, Math.min(30, Math.round(Number(el.value)))) : 5;
  el.value = holdMin;
  if (holdMin !== CONFIG.HOLD_MARGIN) { CONFIG.HOLD_MARGIN = holdMin; fullReset(engineState.spotCount); }
});
$('graceAfterInput').addEventListener('change', () => {
  const el = $('graceAfterInput');
  const graceMin = Number.isFinite(Number(el.value)) && el.value !== ''
    ? Math.max(2, Math.min(30, Math.round(Number(el.value)))) : 5;
  el.value = graceMin;
  if (graceMin !== CONFIG.NOSHOW_GRACE) { CONFIG.NOSHOW_GRACE = graceMin; fullReset(engineState.spotCount); }
});
$('spotCountMinus').addEventListener('click', () => { if (engineState.spotCount > 1) fullReset(engineState.spotCount - 1); });
$('spotCountPlus').addEventListener('click', () => { if (engineState.spotCount < 12) fullReset(engineState.spotCount + 1); });
$('btnReset').addEventListener('click', () => fullReset(engineState.spotCount));
$('autoTrafficToggle').addEventListener('change', (e) => issueCommand('TOGGLE_AUTO', { on: e.target.checked }));

$('bookTime').addEventListener('input', () => { bookTimeTouched = true; });
function stepBookTime(deltaMin) {
  const tv = $('bookTime').value;
  let mins;
  if (/^\d{2}:\d{2}$/.test(tv)) { const [h, mnt] = tv.split(':').map(Number); mins = h * 60 + mnt; }
  else { mins = (Math.ceil((engineState.tick + 30) / CONFIG.SLOT_GRID) * CONFIG.SLOT_GRID) % 1440; }
  mins = ((mins + deltaMin) % 1440 + 1440) % 1440;   // wrap across midnight both directions
  $('bookTime').value = fmtT(mins);
  bookTimeTouched = true;
}
$('bookTimeUp').addEventListener('click', () => stepBookTime(10));
$('bookTimeDown').addEventListener('click', () => stepBookTime(-10));
$('btnBook').addEventListener('click', () => {
  const errEl = $('bookError');
  const tv = $('bookTime').value;
  if (!/^\d{2}:\d{2}$/.test(tv)) { errEl.textContent = 'Pick a time.'; return; }
  const [h, mnt] = tv.split(':').map(Number);
  const now = engineState.tick;
  let candidate = Math.floor(now / 1440) * 1440 + h * 60 + mnt;
  candidate = Math.ceil(candidate / CONFIG.SLOT_GRID) * CONFIG.SLOT_GRID;   // snap up to the published grid (§1.3)
  if (candidate <= now) candidate = Math.ceil((candidate + 1440) / CONFIG.SLOT_GRID) * CONFIG.SLOT_GRID;
  if (candidate > now + CONFIG.BOOK_AHEAD_MAX) { errEl.textContent = 'Max 12 h ahead.'; return; }
  errEl.textContent = '';
  $('bookTime').value = fmtT(candidate);   // show the actual slot time booked
  const curSoc = $('bookCurrentSoc').value;
  issueCommand('BOOK', {
    startTick: candidate,
    durationMin: Math.max(10, Math.min(120, Math.round((Number($('bookDuration').value) || 30) / 10) * 10)),
    targetSoC: Math.max(50, Math.min(100, Number($('bookTargetSoc').value) || CONFIG.DEFAULT_TARGET_SOC)),
    currentSoC: curSoc === '' ? null : Math.max(0, Math.min(99, Number(curSoc))),
    arrivalPlan: $('bookArrival').value,
    userId: $('bookUser').value || null,
  });
  bookTimeTouched = false;
});
$('btnWalkin').addEventListener('click', () => issueCommand('WALKIN', {
  currentSoC: null, targetSoC: CONFIG.DEFAULT_TARGET_SOC, partialPolicy: $('walkinPolicy').value,
}));
$('btnIllegal').addEventListener('click', () => issueCommand('ILLEGAL', {}));
$('btnStealer').addEventListener('click', () => issueCommand('STEALER', {}));
$('resList').addEventListener('click', (e) => {
  const b = e.target.closest('.cancel-btn');
  if (b) issueCommand('CANCEL', { resvId: b.dataset.resv });
});
$('btnLogExpand').addEventListener('click', () => $('log').classList.toggle('expanded'));
window.addEventListener('resize', () => { anchorsDirty = true; });

// ===== boot =====
buildSpotDom(DEFAULT_SPOT_COUNT);
render(engineState);
requestAnimationFrame(frame);

})();
