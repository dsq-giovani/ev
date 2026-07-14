# EV Charger Reservation & Walk-in Flow — Technical Specification

> **SPEC v2.4 — 2026-07** · Status: Source of Truth
> The simulator conforms to this spec — never the reverse (the v4 animation was a UI test bed).
> Visual companion: `reservation-flow-diagrams.md` — a "what happens if…" scenario guide with diagrams; its scenarios are numbered S1–S16 and each one links back to the sections here.
> Requirements: `prd-ev-reservation-feasibility.md`
> **[PROPOSED]** = sensible default where the team hasn't decided — flagged for Gio's review.

---

## Find It Fast

| You want to know… | Section in this spec | Scenario in the visual guide |
|---|---|---|
| The 4 rules everything derives from | §0 | — |
| Charge rate, SoC → time math | §1.1–1.2 | — |
| How slots work (owner-set length; 1 booking = 1 slot; re-book margin) | §1.3 | S1 |
| What each light / LCD state means | §1.7, §14.1 | S16 |
| All timing constants (margins, buffers, grace) | §2 | — |
| What happens when a reservation is booked | §5.1 | S1, S6 |
| What happens when a walk-in shows up | §5.2, §6 | S7–S10 |
| **Holder arrives and their spot is taken** | §5.4, §5.6 | **S3, S4** |
| Conflict spotted before the holder arrives | §4 note, §5.3 | S2 |
| Late arrival / no-show | §5.5 | S5 |
| Someone ignores the yellow light | §5.7 | S11 |
| Non-EV parked in a bay | §5.8 | S12 |
| Occupant stays past their window | §5.11 | S13 |
| A spot frees — who gets it, in what order | §8, §10 | S14 |
| Two things happen at the same instant | §8 | S15 |
| How double-booking is made impossible | §9 | — |
| Every edge case as Given/When/Then | §11 | index in each S |
| Testable invariants for CI | §12 | — |
| Metric formulas & targets | §13 | — |
| Exact UI text of every message (LCD / app / ops) | §14 | — |
| What we changed vs the old PRD / what's still open | §15–16 | — |

**Structure:** Part A = the model (§0–4) · Part B = behavior (§5–7) · Part C = guarantees (§8–10) · Part D = reference (§11–17).

**How to read the codes** — every ID says what it's about:

| Prefix | Means | Example |
|---|---|---|
| `BOOK-` / `WALK-` / `HOLD-` / `ARRIVE-` | edge cases: booking · walk-in · hold phase · holder arrival & no-show | ARRIVE-2 = "spot taken → reallocated" |
| `PRECLAIM-` / `STEAL-` / `ILLEGAL-` / `OVERSTAY-` / `CHARGE-` | edge cases: pre-claim · light ignored · non-EV squatting · time exceeded · charging session | ILLEGAL-3 = "illegal park in a HELD spot" |
| `QUEUE-` / `PENDING-` / `TIE-` | edge cases: waitlist · spotless reservation · same-instant contention | TIE-4 = "arrives exactly at the no-show deadline" |
| `INV-` | invariant a CI test must guarantee (§12) | INV-3 |
| `TBD-` | open question awaiting a team decision (§16) | TBD-5 = non-EV parking lane |
| `S1…S16` | scenario number in the visual guide (`reservation-flow-diagrams.md`) | S3 = "car in my reserved spot" |

---

# PART A — THE MODEL

## §0. Four rules that generate everything

1. **Reservations are SOFT.** No barriers (a blocked spot could turn away ~6 walk-ins — against host owners' interest) and no legal power to remove violators (in Japan, cars on private land can't be towed by the operator; police don't intervene — risk R-01). Enforcement = information + social pressure only: lights, per-spot LCDs, app alerts, plate readers, staff escalation. The system must stay correct when rules are ignored.
2. **Two phases maximize utilization.** A reserved spot stays **OPEN** to walk-ins until a short **hold margin** before arrival, then becomes **HELD**. Booking hours ahead costs the lot only minutes of protected time.
3. **Remediation over prevention.** A broken promise is repaired automatically: reallocate the holder, or pre-claim the first spot that opens for them.
4. **THE GOLDEN RULE: reservation holders win every tie.** Whenever capacity and demand meet in the same instant, waiting holders are served first — own spot if free, otherwise the first spot that opens — before any walk-in. §8 operationalizes this.

## §1. Domain model

### 1.1 Chargers & charge rate

**Single tier: every charger is 180 kW.** `RATE = 2.0 SoC-%/min`, linear for v1. **[PROPOSED]** taper (rate × 0.5 above 80 %) is a later refinement.

### 1.2 Charging-time math (SoC-first — pricing is out of scope this phase)

```
time_to_target(vehicle)  = ceil( (targetSoC − currentSoC) / RATE )   [min]
soc_gain_per_slot        = RATE × SLOT_LENGTH                        [SoC %]
```
`currentSoC` from app/vehicle (mocked) or driver input; `targetSoC` driver-chosen (default 80 %). Since a booking is one fixed slot, the app uses these to show the driver what that slot achieves.
**Calibration note:** at 180 kW, **one slot covers a typical charge** (2.0 %/min × a 20-min slot ≈ 40 SoC %), so re-booking (§1.3) is the exception, not the norm.

### 1.3 Slots & windows — the universal scheduling unit

**The station owner sets the slot length** for their location — `SLOT_LENGTH`, e.g. 15/20/30 min (§2). **One booking = exactly one slot.** Every use of a spot is a **window** `[start, start + SLOT_LENGTH]`:

- The driver cannot change the duration — not the length, not the count. The app simply shows what one slot buys: `soc_gain_per_slot` (§1.2).
- **Re-booking rule:** a user holds at most one active/upcoming reservation per station; they may book the same station again only after their window ends **+ `REBOOK_MARGIN`** (also set by the station owner). At 180 kW one slot covers most real charging needs — re-booking is a fallback, not the normal flow (§1.2).
- **Slot times are fixed.** Bookings are made for set slot window times published per location; several users may hold reservations for the same slot time (on different spots, or as PENDING). Among waiting holders, **the earlier booking wins** (§10).
- The slot window drives **everything**: hold timing, LCD vacate-by deadlines, walk-in fit checks (§6), queue estimates, overstay detection, calendar non-overlap.
- Each spot has a **window calendar** of future reservations; windows may not overlap, including a `TURNOVER_BUFFER` between them. (Supersedes the simulator's one-reservation-per-spot model.)
- Walk-in sessions are also capped at one slot, so the LCD can always show "expected free at HH:MM".
- So: **every car in a bay — reserved or walk-in — has the same, owner-defined parking time.** "1 slot" always means the station owner's unit.

### 1.4 Actors

| Code | Actor | Sim color | Rule-aware? |
|---|---|---|---|
| `R` | Reserved EV | blue | yes |
| `W` | Walk-up EV | green | yes |
| `X` | "Stealer" EV — enters a HELD spot despite the light | orange | no |
| `N` | Non-EV (parking only) | gray | no |
| `E` | Idle EV (parked, not plugged) | purple | no |

`N`/`E` in a bay = **illegal occupation**: tolerated physically, but flagged, timed, escalated.

### 1.5 Spot state = occupancy × calendar phase

- **Occupancy**: `FREE` | `CHARGING` | `ILLEGAL`
- **Phase** (from the *next* calendar window): **RESERVED-OPEN** (`now < start − margin`, walk-ins welcome via fit check) → **HELD** (`start − margin ≤ now < start + grace`, protected) · plus **PRE-CLAIMED** (system micro-hold for a rerouted holder, §5.6)

### 1.6 Reservation object

`{ id, spot|null, window[start,end], currentSoC, targetSoC, margin, state }`
`state ∈ BOOKED / PENDING / HOLD / FULFILLED / CONFLICT / PRECLAIMED / RELEASED / LOST`

### 1.7 Signals — the entire enforcement layer

| Signal | Meaning |
|---|---|
| ⚫ off, white dashed zone | Free |
| 🟡 dim, yellow dashed | RESERVED-OPEN — usable; LCD shows the vacate-by deadline |
| 🟡 blinking, yellow solid | HELD / PRE-CLAIMED — protected |
| 🟢, green solid | Charging |
| 🔴 blinking, pink solid | Illegal occupation |
| LCD, 3 lines | `NOW` / `NEXT` / `Q` — exact texts §14 |

Per-spot LCD is a hard requirement (Gio/Ebu): whoever stands at the spot sees "reserved from HH:MM — stay until HH:MM" without an app.

## §2. Parameters

| Param | Default | Meaning |
|---|---|---|
| `BOOK_AHEAD_MAX` | 12 h (6–12 configurable) | Max lead time — supersedes old "1 h before" |
| `SLOT_LENGTH` | 20 min (15–30 typical) | **Set by the station owner per location** — every window is exactly one slot |
| `REBOOK_MARGIN` | 10 min **[PROPOSED default]** | **Set by the station owner** — wait required after a user's window ends before they may book the same station again |
| `HOLD_MARGIN` | 7 min **[PROPOSED default]** | **Set by the station owner** — protection lead before `start` |
| `NOSHOW_GRACE` | 5 min **[PROPOSED default]** | **Set by the station owner** — unclaimed hold released after `start + grace` |
| `TURNOVER_BUFFER` | 5 min **[PROPOSED]** | Gap between consecutive windows (unplug/out/in) |
| `PRECLAIM_GRACE` | 5 min **[PROPOSED]** | How long a pre-claimed spot waits (holder is usually already on site — could be shorter) |
| `MIN_USEFUL_CHARGE` | 10 min **[PROPOSED]** | Smallest partial-charge offer |
| `MAX_QUEUE` | 6 | Waitlist cap; overflow = tracked lost customer |

## §3. Spot state machine

```
book window ────► FREE (calendar grows) ◄──── no-show release / pre-claim expiry
    phase of the same FREE spot, by clock vs next window:
    FREE → RESERVED-OPEN → HELD → (holder arrives | no-show)
                         └► PRE-CLAIMED (system reroute)

FREE ── walk-in (fit check) / queue assign / holder arrival ──► CHARGING
CHARGING ── target SoC reached or early unplug ──► FREE   (⇒ queue service §8-④)
unoccupied FREE/OPEN/HELD ── N or E parks ──► ILLEGAL ── cleared / leaves ──► FREE
```

- Entering HELD **never evicts** a current occupant — it only redirects new arrivals and raises risk visibility.
- `CHARGING`/`ILLEGAL` coexist with future windows (a reservation is a promise about the future).
- Every transition to `FREE` triggers queue service in the same tick (§8).

## §4. Reservation lifecycle

```
BOOKED(spot) ──start−margin──► HOLD ── arrive, spot free ─────► FULFILLED          (S1)
   │                            ├── arrive, spot occupied ────► CONFLICT           (S3)
   │                            │     ├─ another spot free ───► FULFILLED (realloc)
   │                            │     ├─ nothing free ────────► QUEUED P0 = #1     (S4)
   │                            │     │    └─ next opening ───► PRE-CLAIMED ► FULFILLED
   │                            │     └─ queue full ──────────► LOST
   │                            └── no arrival by start+grace ► RELEASED (no-show) (S5)
   └─(no spot at booking)──► PENDING ── arrive ──► direct entry │ QUEUED P1        (S6)
```

**Early-conflict detection [PROPOSED]** (S2): if the plate reader or calendar math shows the spot can't be free in time (illegal occupant, overstaying session), the holder is rerouted **before arrival** — reassignment or pre-claim, pushed via APP-REALLOC mid-drive. Discovering the conflict physically is the fallback, not the plan.

---

# PART B — BEHAVIOR

## §5. Event catalog (normative; messages per §14)

### 5.1 `BOOK` — driver requests a reservation *(S1, S6)*
Input: `window.start` — one of the location's published slot times (§1.3), ≤ `BOOK_AHEAD_MAX` ahead — plus `currentSoC`, `targetSoC`. `duration = SLOT_LENGTH` — always exactly one slot.
Precondition: the user holds no other active/upcoming reservation at this station, and their previous window here ended ≥ `REBOOK_MARGIN` ago — else `REJECTED_REBOOK` (BOOK-7).
```
candidates = spots with no calendar overlap of [start−BUFFER, end+BUFFER], status != ILLEGAL
if none: create PENDING (P1 priority on arrival)                       # BOOK-3
else:    spot = pickSpotForBooking(candidates)                          # §7.1
         insert window ATOMICALLY (§9); notify APP-BOOK-OK
```
- Booking is **app-only, by registered users** (Quick or Full Reg — account rules such as points and the daily-session surcharge live in the PRD §6 and never alter flow behavior).
- A `CHARGING` spot is a valid candidate; the occupant's LCD deadline updates live (BOOK-2).
- Illegal-occupied spots are excluded while occupied (BOOK-4).
- Cancellation removes the window atomically; if it was in HOLD → queue service.

### 5.2 `WALKIN_ARRIVE` *(S7–S10)*
```
need = min(time_to_target, SLOT_LENGTH)      # a session never exceeds one slot
i = pickSpotForWalkin(need)                                             # §7.2 + fit check §6
full fit    → start session                                             # WALK-1
partial fit → APP-PARTIAL-OFFER: accept → session capped at deadline;
              decline → queue                                           # WALK-2/W3
none        → queueInsert(P2); full queue → lost customer               # QUEUE-1/2
```
The system **never seats a walk-in in a HELD or PRE-CLAIMED spot** (only rule-ignorers enter, §5.7).

### 5.3 `HOLD_START` — clock hits `start − margin` *(S1, S2)*
```
spot FREE     → HELD; 🟡 blinking; APP-HOLD-START                       # HOLD-1
spot CHARGING → occupant's declared end + BUFFER ≤ start ? low-risk countdown
                : HOLD-RISK — warn both sides; attempt early reroute    # HOLD-2
spot ILLEGAL  → red overrides; reroute holder proactively               # HOLD-3
```
Never an eviction — HOLD only redirects new arrivals.

### 5.4 `HOLDER_ARRIVE` — within `[start, start + grace)` *(S1, S3, S4)*
```
own spot FREE → session; FULFILLED; APP-ARRIVE-OK                       # ARRIVE-1
else CONFLICT:
    alt = pickSpotForRemedy()          # §7.3 — any spot
    alt found        → reallocate; APP-REALLOC                          # ARRIVE-2
    queue has room   → queueInsert(P0) = position #1; APP-QUEUE-1       # ARRIVE-3
    queue full       → LOST; lost-customer (reserved) metric++          # ARRIVE-4
```

### 5.5 `NOSHOW_SWEEP` — `start + grace` reached, holder absent *(S5)*
```
precondition: no arrival event for this holder in the current tick (tie rule TIE-4)
remove window; RELEASED; APP-NOSHOW-CANCEL; 🟡 off; queue service fires
```
APP-NOSHOW-WARN is pushed at `start` as a countdown. No exceptions beyond the same-tick tie rule (TIE-4): an unclaimed hold is simply cancelled and the system moves on.

### 5.6 `PRECLAIM` — a spot frees while a P0 (or P1) holder waits *(S3, S4, S14)*
The Golden Rule's mechanism — Gio: *"the first one that opens automatically gets reserved to me and the app tells me to go there."*
```
trigger: any spot → FREE while a P0/P1 queue entry exists (P0 first; own spot preferred, TIE-7)
spot = PRE-CLAIMED (🟡 blinking, LCD-NOW-PRECLAIM); APP-PRECLAIM
holder arrives within PRECLAIM_GRACE → FULFILLED                        # PRECLAIM-2
timer expires → pre-claim removed; holder keeps queue front; spot to queue service  # PRECLAIM-3
```

### 5.7 `STEALER_PARK` — driver ignores the yellow light *(S11)*
```
becomes a normal CHARGING session (physically unstoppable); log SOFT-ENFORCE
plate reader records the violation [PROPOSED: repeat-offender registry — deferred]
the wronged holder is rerouted immediately (§5.4/§5.6) — before their arrival when detected early
```

### 5.8 `ILLEGAL_PARK` / `ILLEGAL_CLEAR` — `N` or `E` occupies a bay *(S12)*
```
any unoccupied spot (incl. OPEN/HELD) → ILLEGAL; 🔴; escalation:
 1. 🔴 + LCD-NOW-ILLEGAL (polite move request)
 2. OPS-ILLEGAL; if HELD → OPS-ILLEGAL-HELD + APP-ILLEGAL-MY-SPOT (friendly animation)
    + proactive reroute of the holder
 3. host-staff / security notification (channel design per site — deferred)
 4. plate-reader evidence; repeat offenders flagged
exit: staff clears (ILLEGAL-5) or occupant leaves (ILLEGAL-6) → FREE → queue service
never towing, never clamping (R-01)
```

### 5.9 `PENDING_RESV_ARRIVE` — spotless reservation's holder arrives *(S6)*
```
i = pickSpotForWalkin(need)      # never had a spot → walk-in eligibility
full fit → direct entry (PENDING-1)  ·  else → queueInsert(P1) — ahead of all walk-ins (PENDING-2)
```

### 5.10 `SESSION_END` — target SoC reached or early unplug
```
spot → FREE; record actual vs declared duration (overstay metrics); queue service (§8-④)
```

### 5.11 `OVERSTAY` — occupant exceeds their declared window *(S13)*
```
at window.end, still there:
  no upcoming pressure (next hold ≥ now + BUFFER) → OVERSTAY-SOFT: allowed, LCD-OVERSTAY, metric++   # OVERSTAY-1
  next hold approaching → OVERSTAY-HARD: escalating LCD+app warnings;
                          upcoming holder rerouted early; at arrival it's a CONFLICT                  # OVERSTAY-2
never forced removal — remediation absorbs it
```

## §6. Fit check (walk-in & queue placement)

A vehicle fits a spot when its needed time ends before protection begins:
```
deadline(spot)  = next window.start − margin      (∞ if calendar empty)
available(spot) = deadline(spot) − now − BUFFER
FULL FIT: available ≥ need · PARTIAL: MIN_USEFUL_CHARGE ≤ available < need (driver chooses) · NO FIT otherwise
```
This replaces the simulator's "latest hold start" heuristic with a promise-safe rule: placement itself prevents most conflicts instead of hoping.

## §7. Deterministic selection & tie-breaking

Same inputs ⇒ same choice (required for replay & CI).

**7.1 `pickSpotForBooking`** — ① fewest future windows on the calendar → ② **lowest spot index**.

**7.2 `pickSpotForWalkin(need)`** — ① FREE + empty calendar, full fit → lowest index; ② FREE + RESERVED-OPEN, full fit → largest `available` → lowest index; ③ best partial fit (largest `available ≥ MIN_USEFUL_CHARGE`) → offer; ④ none.

**7.3 `pickSpotForRemedy`** (displaced holders) — ① FREE + empty calendar → lowest index; ② FREE + RESERVED-OPEN with full fit for the holder's remaining need → largest `available`; ③ none → queue P0 → pre-claim on next opening. Never into another HELD/PRE-CLAIMED spot (that just displaces the next holder).

**7.4 Universal tie-break chain**: priority class → **earlier booking timestamp** (P0/P1 — when the reservation was *made*, never when the car arrived) → queue insertion order → vehicle ID ascending. **Booking earlier pays.**

---

# PART C — GUARANTEES

## §8. Simultaneous events — the tick pipeline *(S14, S15)*

Events in the same tick are processed in **fixed phases**; within a phase, order by §7.4. This is the Golden Rule, operationalized.

| Phase | Runs | Why this order |
|---|---|---|
| ① Releases | session ends, departures, illegal clears, cancellations, pre-claim expiries, no-show releases* | free all capacity first |
| ② Fulfillment | holders entering their **own** free spot | promises honored first |
| ③ Remediation | displaced holders: reallocate / pre-claim / queue-front | the system's debt paid next |
| ④ Queue service | freed spots → **all P0, then P1, then P2**; within P0/P1: earlier booking first; within P2: FIFO | the waiting outrank everyone |
| ⑤ New walk-ins | placed or queued | never beat anyone already waiting |
| ⑥ New bookings | calendar inserts | the future never disturbs the present |
| ⑦ Transitions | hold-starts, overstay checks | set up the next tick |
| ⑧ Render | lights/LCD/badges — pure function of state | determinism, no stale pixels |

\* **Tie rule (TIE-4)**: a holder whose arrival shares the tick with their no-show deadline is **served, not swept**.

| Case | Same tick | Winner |
|---|---|---|
| TIE-1 | spot frees + queued P0 + new walk-in | **P0** (④ before ⑤) |
| TIE-2 | spot frees + queued P1 + queued P2 | **P1** |
| TIE-3 | two reservation holders waiting, one spot | **earlier booking** — the reservation made first; arrival time is irrelevant |
| TIE-4 | holder arrives exactly at `start+grace` | **holder** |
| TIE-5 | hold-start + walk-in on that spot | **hold** (fit check fails) |
| TIE-6 | booking + walk-in plug-in on same open spot | **both** — plug-in proceeds, booking inserts if calendar allows; occupant's LCD deadline updates |
| TIE-7 | holder's own spot frees while they sit queued P0 | routed to **their own spot** (pre-claim targets it first) |

## §9. Concurrency & exclusive locking (data layer — the flagship CI objective)

- **Booking = atomic check-and-insert** on the window calendar: N concurrent overlapping requests (± BUFFER) → **exactly one succeeds**, rest get `REJECTED_OVERLAP`, no partial state.
- **One active session per charger**: plug-in is an atomic claim; a concurrent second claim fails cleanly.
- **Pre-claims** are atomic system-created micro-windows under the same rules.
- **Idempotency keys** on every client mutation: retries return the original outcome, never a duplicate.
- **Single ordered event log** (event-sourcing) feeds the §8 pipeline ⇒ deterministic replay = the CI strategy **and** the simulator's backward time scrubbing.

## §10. Waitlist queue

| Prio | Who | Remedy strength |
|---|---|---|
| `P0` | Displaced holder (we broke the promise) | queue front + pre-claim on next opening (own spot preferred) |
| `P1` | PENDING holder arriving to a full lot | ahead of all walk-ins |
| `P2` | Walk-in | FIFO baseline |

Insert by class — **the class order is absolute: a walk-in is never served while any reservation holder is waiting**. Within P0/P1: earlier booking timestamp first — ordered by when the reservation was made, not when the car arrived. Within P2: FIFO by arrival. Re-badge on every change (APP-QUEUE-MOVED). At `MAX_QUEUE`: entrant leaves → **lost customer** metric + APP-QUEUE-FULL with nearby-location suggestions. Queue members needn't wait in their cars — at konbini sites they shop while waiting; APP-SPOT-READY alerts them when a spot is assigned, and it's held for them for `PRECLAIM_GRACE` **[PROPOSED]**. Queue service runs only via §8-④. Wait estimate for APP-QUEUE-JOIN: min expected free time across spots, from declared windows **[PROPOSED, advisory]**. Non-EV parking waitlist = separate lane → empty-calendar spots only, never counted against the EV queue (TBD-5).

---

# PART D — REFERENCE

## §11. Edge-case matrix (Given / When / Then) — every row must be simulator-triggerable and CI-covered

**Booking** *(S1, S6)*
| ID | Given | When | Then |
|---|---|---|---|
| BOOK-1 | ≥1 spot calendar-free for the window | BOOK | window inserted; spot stays open; LCD `NEXT` updates |
| BOOK-2 | candidate currently CHARGING | BOOK | allowed; occupant's vacate-by deadline updates live |
| BOOK-3 | no spot can host the window | BOOK | PENDING; P1 on arrival |
| BOOK-4 | spot ILLEGAL | BOOK | excluded while occupied |
| BOOK-5 | N identical concurrent bookings | BOOK | exactly one succeeds (§9) |
| BOOK-6 | holder cancels during HOLD | CANCEL | window removed; queue service |
| BOOK-7 | user's previous window at this station still active or ended < `REBOOK_MARGIN` ago | BOOK | `REJECTED_REBOOK` — one slot per station at a time |

**Walk-in & fit** *(S7–S10)*
| ID | Given | When | Then |
|---|---|---|---|
| WALK-1 | full fit exists | walk-in | seated per §7.2; LCD shows expected end |
| WALK-2 | only partial fit | walk-in | APP-PARTIAL-OFFER; accept → capped session |
| WALK-3 | partial declined | walk-in | queue P2 |
| WALK-4 | every free spot HELD/PRE-CLAIMED | walk-in | queue P2 — never seated in a protected spot |

**Hold & arrival** *(S1–S5)*
| ID | Given | When | Then |
|---|---|---|---|
| HOLD-1 | spot FREE | hold start | 🟡 blinking; APP-HOLD-START |
| HOLD-2 | occupant's end > start − BUFFER | hold start | HOLD-RISK; warn both; try early reroute |
| HOLD-3 | spot ILLEGAL | hold start | red overrides; proactive reroute |
| ARRIVE-1 | own spot FREE | holder arrives | FULFILLED at own spot |
| ARRIVE-2 | occupied; remedy spot exists | holder arrives | reallocated to any spot; APP-REALLOC |
| ARRIVE-3 | nothing free | holder arrives | queue **#1** (P0); next opening pre-claimed |
| ARRIVE-4 | + queue full | holder arrives | LOST; lost-customer (reserved) metric++ |
| ARRIVE-5 | no arrival | `start+grace` | RELEASED; queue service |

**Pre-claim & violations** *(S3, S4, S11, S12)*
| ID | Given | When | Then |
|---|---|---|---|
| PRECLAIM-1 | P0 in queue | any spot frees | PRE-CLAIMED for them; APP-PRECLAIM |
| PRECLAIM-2 | PRE-CLAIMED | holder arrives in grace | FULFILLED |
| PRECLAIM-3 | PRE-CLAIMED | grace expires | pre-claim removed; holder keeps front; spot to queue service |
| STEAL-1 | HELD/PRE-CLAIMED, free | rule-ignorer parks | normal session physically; SOFT-ENFORCE; wronged holder rerouted immediately |
| ILLEGAL-1/2 | any unoccupied spot | `N`/`E` parks | ILLEGAL; escalation §5.8 |
| ILLEGAL-3 | spot was HELD | illegal park | + OPS-ILLEGAL-HELD + holder animation + proactive reroute |
| ILLEGAL-4 | no unoccupied spot | illegal attempt | vehicle leaves; no event |
| ILLEGAL-5/6 | ILLEGAL | cleared / leaves | FREE; queue service |

**Overstay & sessions** *(S13)*
| ID | Given | When | Then |
|---|---|---|---|
| OVERSTAY-1 | no upcoming pressure | `window.end` passes | OVERSTAY-SOFT; allowed; metric++ |
| OVERSTAY-2 | next hold approaching | `window.end` passes | OVERSTAY-HARD; escalating warnings; upcoming holder rerouted early |
| CHARGE-1 | charging | target SoC / early unplug | FREE; actual-vs-declared recorded; queue service |
| CHARGE-2 | charging | time passes | SoC advances at `RATE` only while plugged |

**Queue & pending** *(S6, S14)*
| ID | Given | When | Then |
|---|---|---|---|
| QUEUE-1 | mixed-class queue | insertion | class order; P0/P1 by booking timestamp, P2 by arrival; badges re-render |
| QUEUE-2 | queue at MAX | insertion | lost customer; APP-QUEUE-FULL |
| PENDING-1 | PENDING, fit exists | `window.start` | direct entry |
| PENDING-2 | PENDING, lot full | `window.start` | queue P1 |
| TIE-1…T7 | — | same tick | §8 table *(S15)* |

## §12. Invariants (CI targets)

| # | Invariant |
|---|---|
| INV-1 | ≤1 occupant per spot at any instant |
| INV-2 | no two windows (+BUFFER) overlap on one calendar |
| INV-3 | the system never seats anyone in a HELD/PRE-CLAIMED spot except its beneficiary |
| INV-4 | displaced-holder remedy is always reallocate → queue #1 + pre-claim → (queue full) LOST — never silent |
| INV-5 | `queue ≤ MAX_QUEUE`, always sorted by class; within P0/P1 by booking timestamp, within P2 by arrival order |
| INV-6 | an OPEN-phase window never blocks a fitting walk-in |
| INV-7 | unclaimed holds release exactly at `start+grace` — unless the arrival shares the tick (TIE-4) |
| INV-8 | same-tick contention resolves by §8 phases + §7.4 chain; replaying the event stream reproduces state bit-for-bit |
| INV-9 | every spot→FREE is followed in the same tick by queue service |
| INV-10 | signals are a pure function of state — no stale renders |
| INV-11 | exactly one winner under concurrent overlapping bookings |
| INV-12 | a pre-claim never outlives `PRECLAIM_GRACE`, never targets an occupied spot |
| INV-13 | a user holds ≤1 active/upcoming reservation per station; re-booking only ≥ `REBOOK_MARGIN` after their previous window ends |

## §13. Metrics (formal; per day + rolling 24 h, per location; targets **[PROPOSED]**)

| Metric | numerator / denominator | Target |
|---|---|---|
| **★ Open-Phase Capture** | charging-minutes inside OPEN phases / total OPEN-phase minutes | maximize — the two-phase model's whole point |
| Lost Reserved Customers | count of ARRIVE-4 events (queue full at holder arrival) | ~0 |
| Reservation Fulfillment | holders charging at own spot / holders arrived | ≥ 85 % |
| Reallocation Rate | seated via realloc or pre-claim / holders arrived | ≤ 12 % |
| Hold Effectiveness | holds whose spot was free at arrival / holds entered | ≥ 90 % |
| Conflict Rate | CONFLICT events / holds entered | ≤ 10 % |
| Lost-Customer Rate (walk-in) | turned away by full queue / walk-in arrivals | ≤ 5 % |
| Mean Wait per class | Σ(seated − queued) / seated, split P0/P1/P2 | P0 ≤ 5 min |
| Spot Utilization | charging-minutes / (spots × service-minutes) | maximize |
| No-show Rate | RELEASED / booked | monitor |
| Overstay Rate / Mean Overstay | sessions past declared window / sessions; mean minutes over | monitor |
| Illegal Occupancy / MTTC | events per spot-day; mean 🔴→FREE | MTTC ≤ 20 min |
| Pre-claim Success | taken within grace / created | ≥ 90 % |

★ = the headline number the feasibility verdict hangs on.

## §14. Message catalog (normative — the exact UI text of every LCD line, app notification, and ops alert)

Placeholders: `{id}` vehicle/holder · `{spot}` · `{time}/{deadline}/{end}` HH:MM · `{min}` minutes · `{soc}/{target}` % · `{pos}` position · `{n}/{m}` counts · `{need}/{avail}` minutes.

### 14.1 Per-spot LCD (lines `NOW` / `NEXT` / `Q`)
| ID | State | Text |
|---|---|---|
| LCD-NOW-FREE | free, empty calendar | `NOW: — (free)` |
| LCD-NOW-OPEN | reserved-open | `NOW: free until {deadline}` |
| LCD-NOW-HELD | held | `NOW: HELD for {id} · arrives ~{time}` |
| LCD-NOW-PRECLAIM | pre-claimed | `NOW: RESERVED for {id} — arriving now` |
| LCD-NOW-CHARGING | session | `NOW: {id} ⚡{soc}%→{target}% · ends ~{end}` |
| LCD-NOW-ILLEGAL | illegal | `⚠ Charging spot only — please move` |
| LCD-OVERSTAY | past declared end | `⚠ Time over — next driver at {time}` |
| LCD-NEXT-RESV | next window | `NEXT: {id} at {time} · vacate by {deadline}` |
| LCD-NEXT-QUEUE | next from queue | `NEXT: {id} (from queue)` |
| LCD-NEXT-NONE | nothing next | `NEXT: —` |
| LCD-Q | queue line | `Waiting: {n} · reservations pending: {m}` |

### 14.2 Driver app (reservation lifecycle · walk-in · queue)
| ID | Trigger | Text |
|---|---|---|
| APP-BOOK-OK | §5.1 | `Reservation confirmed: {spot}, {time} for {min} min. Others may use the spot until {deadline}; it's protected for you after that. Note: reservations are prioritized, not physically guaranteed — if the spot is taken, we'll reassign you automatically.` |
| APP-HOLD-START | §5.3 | `{spot} is now being held for you (yellow light on). See you at {time}!` |
| APP-HOLD-RISK | §5.3 | `Heads up: {spot} is still in use. If it isn't free when you arrive, we'll reassign you automatically.` |
| APP-ARRIVE-OK | §5.4 | `Welcome! {spot} is ready — plug in to start.` |
| APP-REALLOC | §5.3/5.4 | `Your reserved spot was occupied, so we moved you to {spot} — it's free now. Sorry for the change!` |
| APP-QUEUE-1 | §5.4 | `All spots are full right now. You're #1 in line — the first spot to open is yours. We'll ping you.` |
| APP-PRECLAIM | §5.6 | `{spot} just opened and is held for you — please head there now (held for {min} min).` |
| APP-NOSHOW-WARN | at `start` | `Your reservation at {spot} started at {time}. Please arrive within {min} min or it will be released.` |
| APP-NOSHOW-CANCEL | §5.5 | `Your reservation at {spot} was released (no arrival within {min} min of start).` |
| APP-ILLEGAL-MY-SPOT | §5.8 | `A car without a reservation is in your spot. We're already arranging an alternative — no action needed.` *(friendly animation)* |

| APP-PARTIAL-OFFER | §5.2 | `No spot fits your full charge ({need} min). {spot} is free for {avail} min before the next reservation — charge partially now, or join the queue?` |
| APP-QUEUE-JOIN | §10 | `You're #{pos} in the queue. Estimated wait: ~{min} min.` |
| APP-QUEUE-MOVED | re-badge | `You're now #{pos} in the queue.` |
| APP-SPOT-READY | §8-④ | `It's your turn — {spot} is ready for you. Please move your car within {min} min.` |
| APP-QUEUE-FULL | §10 | `Sorry — the queue is full ({n} cars). Nearby locations: …` |
| APP-OVERSTAY | §5.11 | `Your session window ended at {time}; {id} arrives at {deadline}. Please free the spot — thank you!` |

### 14.3 Ops dashboard
| ID | Trigger | Text |
|---|---|---|
| OPS-ILLEGAL | §5.8 | `{spot}: illegal occupation by {id} ({kind}). Escalation timer started.` |
| OPS-ILLEGAL-HELD | §5.8 | `{spot} was HELD for {id2} and is illegally occupied — holder is being rerouted.` |
| OPS-HOLD-RISK | §5.3 | `{spot}: occupant {id} may not finish before {id2}'s window ({time}).` |
| OPS-QUEUE-OVERFLOW | §10 | `Queue overflow: {id} left. Lost customers today: {n}.` |
| OPS-STEALER | §5.7 | `{id} entered HELD {spot} despite the light — plate logged; {id2} rerouted.` |
| kind values | — | `Non-EV` / `EV not charging` |

### 14.4 Event-log tags
`RESV / RESV-PENDING / HOLD / HOLD-RISK / PRECLAIM / SOFT-ENFORCE / CONFLICT / REALLOCATED / FRONT-OF-QUEUE / PRIORITY-Q / NO-SHOW / OVERSTAY / ASSIGNED / ALERT / LOST` — each log line renders the matching §14 sentence.

## §15. Superseded decisions

| Old | New | Source |
|---|---|---|
| fixed 30-min grid → driver-chosen durations → driver-chosen slot counts | **one booking = exactly one slot; slot length & re-book margin set by the station owner**; per-spot calendar with turnover buffer | Gio |
| booking 1 h ahead only | 6–12 h ahead (two-phase makes lead time harmless) | Gio/Ebu DM |
| reservation = guarantee | priority + remedy ladder + pre-claim | Gio/Ebu DM |
| physical barriers (future) | abandoned — lights, LCD, plate readers, escalation | Gio DM, host feedback via Kanchan |
| pricing as core mechanic | deferred — SoC/time/windows are the core | Gio |
| simulator as reference | UI test bed; this spec is the only truth | Gio |
| pre-claim question (old Q7): open | decided **yes** — first opening auto-held for the displaced holder | Gio (Golden Rule) |
| reservable vs non-reservable pools (old TBD-1) | decided: **ALL spots are reservable** — anyone can physically use any spot anyway; a split only shrinks the remediation pool | Gio |
| two tiers, then three (Ultra/Super/Hybrid) | **single tier — every charger 180 kW**; the output is what makes one-slot bookings sufficient | Gio |
| host power capacity risk | moot — own battery storage | Gio |

## §16. Open questions

*(TBD numbers are kept from the old Q1–Q8 list so past chat references still match.)*

| # | Question | Lean |
|---|---|---|
| TBD-5 | non-EV parking waitlist lane | separate lane, empty-calendar spots only |
| TBD-9 | show the arriving holder's plate on the spot LCD? | **[PROPOSED]** show vehicle ID only; plate display, if ever, only after on-site arrival (privacy) |

Deliberately deferred — to be documented later, not open questions now: host-staff escalation channels · repeat-offender policy · all pricing (incl. the dynamic-pricing claim risk).

## §17. Simulator conformance checklist

- [ ] every §5 event with its §14.4 tag + §14 sentence
- [ ] every §11 edge case triggerable (spawn buttons + stochastic), incl. TIE-1…TIE-7
- [ ] fit check + partial-offer flow visible (WALK-1…WALK-3)
- [ ] pre-claim lifecycle visible (PRECLAIM-1…PRECLAIM-3), own-spot preference (TIE-7)
- [ ] all §1.7 signals per INV-10; window deadlines on every LCD
- [ ] queue badges per §10 at all times
- [ ] tick-pipeline order verifiable in the log (phase-tagged entries)
- [ ] event-sourced state: exact time set + forward **and backward** scrubbing (replay)
- [ ] live metrics panel: all §13, ★ metric prominent

---

*Maintenance: chat decisions land here first (§15/§16), then the simulator. **[PROPOSED]** items await Gio's review.*
