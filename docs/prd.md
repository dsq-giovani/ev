# PRD — EV Charger Reservation Feasibility Prototype

> **PRD v3.7 — 2026-07** · Status: Active — feasibility phase · Supersedes the AI Camp one-pager (PRD v2, 2026-07-09)
> Behavior source of truth: `reservation-flow-spec.md` (SPEC v2.4) — this PRD states *why* and *what*; the spec states *how*, exhaustively
> Visual scenario guide ("what happens if…", scenarios S1–S16): `reservation-flow-diagrams.md`
> Related: `ev-charger-lot-animation-v4.html` (simulator — a **UI test bed only**, not a logic reference) · `ev-charging-host-site-risks-ja.html` (host-site risk study)

## 1. What changed since v2 — and why this project exists

Born as an AI Camp teaching exercise, this is now a **real feasibility prototype**. The company's EV division dropped reservations from the production app's MVP (per "Camper-san" (Ito-san), PdM of the previous EV app: dynamic pricing makes reservation pricing a customer-claim magnet, and current EV penetration doesn't yet force reservations). Our mandate: **prove or disprove, ahead of demand, whether a soft reservation system works** — operationally, legally, UX-wise — so an evidence-backed design is ready when contention arrives.

Deliverables: (1) the exhaustive behavior **spec**, (2) a **simulator** that executes it visually — test bench + stakeholder showcase, (3) this PRD tying both to the business question. **Development is doc-driven**: behavior is decided in the spec first, then the simulator is updated to conform.

## 2. Problem & the two hard realities

Shirokuma operates public EV fast chargers on **third-party host sites** (konbini, commercial facilities), powered by **our own battery storage** (host electrical capacity is not our constraint). Chargers are scarce; the core problem is contention between reserved customers, walk-ins, and ordinary parkers. Everything is shaped by:

- **No physical enforcement is possible.** Barriers were deliberately abandoned (a blocked spot can turn away ~6 walk-ins — against host owners' interest in foot traffic), and in Japan cars illegally parked on private land cannot be towed by the operator or removed by police (risk R-01). Enforcement is information + social pressure only: lights, per-spot LCDs, app alerts, plate readers, staff escalation.
- **Reservations must not sterilize capacity.** A booking hours ahead may cost the lot only minutes of protected time.

## 3. The core concept (details: spec Part A–C)

- **Two-phase soft reservations**: booked up to 6–12 h ahead, the spot stays **OPEN** to walk-ins until an owner-set **hold margin** (minutes) before arrival, then **HELD**. A reservation is a **priority, not a guarantee** — stated to the user at booking.
- **Automatic remedy ladder**: spot taken at arrival → reallocate to any usable spot → else queue #1 with the next opening **pre-claimed** (decided: yes). Conflicts detected early (plate reader / calendar math) reroute the holder mid-drive.
- **The Golden Rule**: reservation holders win every tie — own spot first, otherwise the first spot that opens. Enforced deterministically by the spec's tick pipeline (§8 there).
- **One-slot bookings, owner-defined slots**: **the station owner sets each location's slot length** (e.g. 15/20/30 min) **and a re-book margin**; **every booking = exactly one slot** (the app shows the SoC one slot buys), and a user may book the same station again only after their slot ends + the margin. Slot times are fixed per location; if reservation holders end up waiting, the one who **booked first** is served first — arrival time is irrelevant. Walk-in sessions are capped at one slot too, so every car's parking time is fixed and known — and that window drives hold timing, LCD vacate-by deadlines, walk-in fit checks, queue estimates, overstay detection, and the per-spot window calendar (multiple non-overlapping reservations per spot per day, turnover-buffered).
- **SoC and time, not price**: this phase reasons in battery % and time-to-charge. All pricing — including the dynamic-pricing claim risk — is **deferred** until the feasibility verdict so it cannot distort the flow model.

## 4. Goals & non-goals

| # | Goal | Success signal |
|---|---|---|
| G1 | Prove the two-phase soft model operationally sound | Conformance checklist passes; high ★ Open-Phase Capture and near-zero lost reserved customers under realistic load (spec §13) |
| G2 | A spec exhaustive enough to hand to the EV app team | No behavior exists only in code — every event, edge case, invariant, and UI message is written down |
| G3 | A stakeholder-grade showcase | The contested-spot demo (guide S16) runs end-to-end; non-engineers follow it |

**Non-goals**: shipping into the production EV app; real hardware (chargers/OCPP, plate readers, LCDs), payments, or GPS (all mocked); physical enforcement; any pricing design.

## 5. Users

- **EV driver (reserved)** — books a one-slot window hours ahead; app shows what the slot buys (SoC), spot status, hold start, conflict notices, reroute instructions
- **EV driver (walk-up)** — charges wherever the **fit check** allows, incl. reserved-open spots (LCD shows the deadline); partial-charge offer for short gaps; queues when nothing fits
- **Non-EV / idle-EV driver** — may squat a bay; tolerated, warned, timed, escalated — never towed
- **Operations staff** — live board per location: spot states, calendars, queue, illegal-occupation alerts (the friendly animation), metrics
- **Host-site staff** — receives escalations (channel design per site — deferred)
- **Admin** — locations & chargers (count; **all spots are reservable** — decided)

## 6. Feature set

- **Chargers**: a single tier — every charger is **180 kW** (2.0 %/min). That output is what makes one-slot bookings workable: one slot covers a typical charge (≈ +40 % battery on a 20-min slot).
- **Reservations**: per spec — 6–12 h advance, one-slot bookings (owner-set slot length + re-book margin), OPEN→HELD, owner-set no-show grace, cancellation, app-only booking by registered users, per-spot window calendar. **Exclusive locking is the flagship CI test**: under concurrent overlapping bookings, exactly one succeeds. PENDING reservations (nothing bookable) get P1 priority queueing on arrival.
- **Walk-ins & waitlist**: fit-check placement with explicit partial-charge offers; queue priorities **P0 displaced → P1 pending → P2 walk-in**; within the reservation classes, whoever **booked first** goes first; walk-ins are FIFO by arrival but always served **after every waiting reservation holder**; cap 6, overflow = tracked lost customer. Queue members shop while they wait (konbini sites) — the app alerts them the moment their spot opens. Every bay is a hybrid **spot**; non-EV plain parking uses a separate lane routed only to reservation-free spots (TBD-5).
- **Signals & monitoring**: per-spot light + 3-line LCD with **exact UI texts from the spec's message catalog (§14)**. Ops dashboard per location with the illegal-occupation animation (ops + affected holder's app) and live metrics. Plate readers (mocked): early conflict detection → proactive reroute; evidence log for repeat offenders (policy deferred).
- **Registration, points, history** (retained from v2): registration is either **Quick Reg** (no points) or **Full Reg** (profile + card, 1 pt/¥100); mocked payment; one session/day baseline with visible surcharge disclosure for later sessions (amounts deferred with pricing); per-session and cumulative energy/time history.
- **The simulator** (the product of this phase): every spec event and edge case triggerable (spawn buttons + stochastic mode, incl. same-instant cases TIE-1…TIE-7); **event-sourced state → exact time setting with forward AND backward scrubbing**; speed controls; live metrics panel with the ★ headline metric prominent.

## 7. Open questions (tracked in spec §16)

**TBD-5** non-EV parking lane · **TBD-9** plate display on the spot LCD (privacy-gated). Deliberately deferred for later documentation: host-staff escalation channels, repeat-offender policy, and all pricing questions.

## 8. Acceptance criteria

- Concurrent overlapping bookings: exactly one succeeds — CI-proven (flagship)
- Every spec §11 edge case demonstrable; every §12 invariant holds under long stochastic runs **and** under replay (bit-for-bit identical)
- The Golden Rule observable in every same-tick contention; pre-claims prefer the holder's own spot
- Slot windows (the station owner's slot length) drive all displayed deadlines (LCD vacate-by, fit checks, overstay flags); one-booking-per-station-at-a-time and the re-book margin are enforced
- The remedy ladder never drops a holder silently; every failure is logged and counted (lost reserved customers)
- All messages render exactly per spec §14; hold starts at `start − HOLD_MARGIN` and no-show release fires at `start + NOSHOW_GRACE` — **both station-owner-set values** — except same-tick arrival wins (TIE-4)
- Illegal occupation triggers the full escalation timeline and never blocks remediation
- Registration/points/history per §6; metrics computed per their §13 formal definitions

## 9. Out of scope / pitfalls

**Out of scope**: real charger comms (OCPP), payment gateway, JEPX prices, identity verification, real GPS, occupancy sensors, enforcement hardware, production-app integration, all pricing design.
**Pitfalls**: locking "looks fine" until concurrency — reproduce with tests; simulator drift from the spec — the conformance checklist (spec §17) is part of definition-of-done for every simulator change; pricing complexity sneaking back in — resist until feasibility is settled.

## 10. Future (post-feasibility)

Pricing layer incl. the price-lock policy answering the EV division's dynamic-pricing objection · Premium plan (longer windows, more daily reservations, partner API — keep the plan a user attribute now, build nothing) · real LCD hardware, plate readers, GPS-ETA features · handover package to the EV app team if proven: spec + simulator + metrics + answered TBDs.

---

*Change log: v3.8 — queue order among waiting reservation holders = booking timestamp (when the reservation was made), never arrival time; slot times are fixed published times. v3.7 — Reservation Failure Rate removed (not accurately measurable); all spots reservable (decided); no ETA no-show suppression (a no-show is simply cancelled); registration is Quick or Full only; escalation channels / repeat-offender / pricing explicitly deferred. v3.6 — single tier (all chargers 180 kW); hold margin & no-show grace are station-owner-set; shop-while-waiting queue alert. v3.5 — one booking = exactly one slot (no driver-chosen counts); re-book at the same station only after the slot ends + owner-set margin. v3.4 — slot length is set by the land owner, not the driver; windows = whole slots. v3.3 — docs consolidated to English. v3.2 — compressed; duplication with the spec removed, all decisions retained. v3.1 — user-set windows replace slots; SoC-first; pricing deferred; Golden Rule + tick pipeline + pre-claim adopted; bilingual catalog & formal metrics normative; simulator demoted to UI test bed. v3 — repurposed from camp exercise to feasibility prototype.*
