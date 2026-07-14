# EV Reservation Flow — Visual Scenario Guide ("what happens if…")

> Companion to `reservation-flow-spec.md` (SPEC v2.4). This doc answers **"X just happened — what happens next?"** one scenario at a time. Diagrams explain; the spec is the law. Every scenario ends with a plain-language pointer to the exact spec section.
>
> **Navigation:** every scenario has a code (S1…S16). Search the code (Ctrl+F → "S3") to jump.

## Index — find your situation

| | Code | Situation |
|---|---|---|
| 🔵 **I have a reservation** | S1 | Everything goes right (the normal life of a reservation) |
| | S2 | A problem at my spot is spotted BEFORE I arrive |
| | **S3 ⭐** | **I arrive and there's a car in my spot** |
| | S4 | I arrive and the whole lot is full |
| | S5 | I'm running late / I never show up |
| | S6 | I booked when everything was already reserved |
| 🟢 **I'm a walk-in** | S7 | A free spot exists |
| | S8 | Only reserved-but-open spots exist (the fit check) |
| | S9 | Only a short gap fits (partial-charge offer) |
| | S10 | Nothing fits — the queue (and the full queue) |
| 🔴 **Rules got broken** | S11 | Someone parks in a HELD spot anyway |
| | S12 | A non-EV (or unplugged EV) squats a bay |
| | S13 | The current occupant overstays their time |
| ⚙️ **Behind the scenes** | S14 | A spot frees up — who gets it? |
| | S15 | Several things happen at the same instant |
| | S16 | Cheat sheets: lights, demo timeline, scoreboard |

**The two ideas behind every scenario:**

> **1.** A reservation is a **priority, not a guarantee** — but when it breaks, the system fixes it for you automatically.
> **2. The Golden Rule:** reservation holders win every tie — own spot first, otherwise the first spot that opens.

### The whole system on one map

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold

    B["📱 BOOK"] --> O["🟡 dim<br>OPEN<br>walk-ins welcome"]
    O -->|"minutes<br>before arrival"| H["🟡 blink<br>HOLD<br>protected"]
    H --> Q1{"spot free<br>on arrival?"}
    Q1 -->|yes| C["⚡ CHARGE"]:::good
    Q1 -->|no| FIX["🔁 AUTO-FIX<br>new spot or<br>queue front"]:::warn
    FIX --> C
    W["🚗 walk-in"] -->|"fit check"| O
    W --> F2["⚡ free spots"]:::good
```

---

## 🔵 S1 · Everything goes right — the normal life of a reservation

You book hours ahead. **The station owner sets the slot length** (here: 20 min) and **every booking is exactly one slot**. At 180 kW a slot adds ≈ 40 % battery (35 % → 75 %+), so one slot covers a typical charge; in the rare case you need more, book again after your slot ends (+ the owner-set re-book margin). That one-slot window drives everything — and your spot is **not blocked** while you're away:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    A["📱 09:00<br>BOOK 14:30<br>1 slot = 20 min"] --> B["🟡 dim · OPEN<br>others may<br>charge here"]
    B -->|"14:23"| C["🟡 blink · HOLD<br>protected<br>for you"]
    C -->|"14:30"| D["⚡ CHARGE<br>one slot"]:::good
    D --> E["🚗 leave<br>spot frees"]:::good
```

| Moment | What YOU see on the app | What OTHERS see at the spot |
|---|---|---|
| 09:00 book | "Confirmed — note: prioritized, **not physically guaranteed**" | LCD: `free until 14:23` |
| 14:23 hold | "Your spot is now being held 🟡" | LCD: `HELD for R7 · arrives ~14:30` |
| 14:30 arrive | "Welcome! Plug in to start" | 🟢 light |

📖 **In the spec:** *Reservation lifecycle* (§4) · *Booking* (§5.1) · *Hold start* (§5.3) · *Holder arrives* (§5.4)

---

## 🔵 S2 · A problem at my spot is spotted BEFORE I arrive

The plate reader (or simple calendar math) notices at hold time that your spot **cannot be free in time** — an illegal parker, or a session that won't finish. The system doesn't wait for you to find out:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    A["🕐 14:23<br>hold starts —<br>spot won't be free"] --> B{"does another<br>spot fit<br>your charge?"}
    B -->|yes| C["📱 mid-drive:<br>'moved you to S2'"]:::good
    B -->|"not yet"| D["📱 'arranging an alternative,<br>no action needed'<br>+ first opening auto-held"]:::warn
```

You never stand in front of an occupied spot — your navigation target simply changes while you drive.

📖 **In the spec:** *Early-conflict detection* (§4, note) · *Hold start* (§5.3) — risk cases "occupant won't finish" and "illegal occupant"

---

## 🔵 S3 ⭐ · I arrive and there's a car in my spot (the margin-of-error case)

**You do nothing.** The instant you arrive, the system walks a fixed ladder, top to bottom:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart TD
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    classDef bad  fill:#ffe3e3,stroke:#c92a2a,color:#5c1a1a,font-weight:bold
    A["🚙 14:30 you arrive —<br>a car is at your spot"] --> R1{"Rung 1<br>ANY other spot free?"}
    R1 -->|yes| OK["✅ REALLOCATED<br>drive 20 m, charge"]:::good
    R1 -->|no| R2{"Rung 2<br>queue has room?"}
    R2 -->|yes| PC["🥇 QUEUE #1 + PRE-CLAIM<br>first opening is yours"]:::warn
    R2 -->|no| L["❌ queue full — lost<br>(tracked, should be ~never)"]:::bad
```

What each rung feels like:

| Rung | Your app says | What happens at the lot |
|---|---|---|
| ✅ Reallocated | *"Your reserved spot was occupied, so we moved you to S2 — it's free now."* | You charge 2 bays over. Ops board logs the conflict. |
| 🥇 Queue #1 + pre-claim | *"You're #1 in line — the first spot to open is yours."* → then: *"H2 just opened and is held for you — head there now."* | The freed spot turns 🟡 with **your name on its LCD**, blocked for everyone else for 5 min. |
| ❌ Lost | (apology + nearby locations) | Logged as a **lost reserved customer** — a number that should stay at ~zero. |

The car in your spot isn't punished — it was likely a walk-in legitimately using your OPEN phase who ran late. Its LCD already reads `⚠ Time over — next driver at 14:30`.

**Two promises:** you're never sent to another HELD spot (that would displace the next person), and you're never silently dropped — every rung sends a message and counts a metric.

📖 **In the spec:** *Holder arrives* (§5.4) · *Pre-claim* (§5.6) · *How the remedy spot is chosen* (§7.3) · edge cases: reallocated (ARRIVE-2), queue #1 (ARRIVE-3), queue full (ARRIVE-4)

---

## 🔵 S4 · I arrive and the whole lot is full

Same ladder as S3, starting at Rung 2 — but notice how strong "queue #1" actually is:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    A["🚙 lot full"] --> B["🥇 you = queue #1<br>ahead of everyone"]:::warn
    B --> C["⏳ ANY spot frees…"]
    C --> D["🟡 auto-held for YOU<br>LCD shows your name<br>📱 'go to H2 now'"]:::good
    C --> E["…your own spot frees?<br>you get THAT one"]:::good
```

If you dawdle past the 5-min pre-claim window, the hold lapses and the spot serves the queue — but **you keep position #1** for the next opening.

📖 **In the spec:** *Holder arrives* (§5.4) · *Pre-claim* (§5.6) · *Queue priorities* (§10) · same-instant rule "own spot preferred" (§8, case TIE-7)

---

## 🔵 S5 · I'm running late / I never show up

```
14:30 ── window starts ──► 📱 "arrive within 5 min or the reservation is released"
14:30 – 14:35 ─ grace ───► spot stays HELD, 🟡 blinking, nobody else seated
14:35 ── still absent ───► RELEASED · 🟡 off · spot goes straight to the queue
```

Arriving **exactly at 14:35** still counts — ties always favor the holder. No other exceptions: an unclaimed hold is simply cancelled and the spot moves on. (The 5-min grace is an example — the station owner sets both the pre-start hold margin and the post-start grace.)

📖 **In the spec:** *No-show sweep* (§5.5) · tie rule "served, not swept" (§8, case TIE-4)

---

## 🔵 S6 · I booked when everything was already reserved (PENDING)

No spot could host your window — but the booking still buys you real priority:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    A["📱 book — all spots taken<br>= PENDING reservation"] --> B["🕐 your time arrives"]
    B --> C{"anything<br>fit now?"}
    C -->|yes| D["⚡ drive straight in<br>no queue"]:::good
    C -->|no| E["🎫 queue ahead of<br>every walk-in"]:::warn
```

📖 **In the spec:** *Booking* (§5.1, "no spot" branch) · *Pending holder arrives* (§5.9) · *Queue priorities* (§10)

---

## 🟢 S7 · Walk-in, a free spot exists

Seated immediately — one slot, nothing to decide:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    A["🚗 walk-in arrives"] --> B["⚡ lowest-numbered<br>free spot"]:::good
    B --> C["session = one slot<br>at 180 kW ≈ +40% battery<br>LCD shows your end time"]:::good
```

Your session is one slot, same as everyone's; the LCD shows exactly when you're expected to finish.

📖 **In the spec:** *Walk-in arrives* (§5.2) · *How walk-in spots are chosen* (§7.2)

---

## 🟢 S8 · Only reserved-but-open spots exist — the fit check

A reserved spot in its OPEN phase is genuinely usable — **if your charge ends before its protection begins**. The system does the math, not you:

```
S1 is reserved from 15:30
   hold starts 15:23  ──  minus 5-min turnover buffer  ──►  usable until 15:18
   ─────────────────────────────────────────────────────────────────────
   now = 14:40   →   available = 38 min      your slot = 20 min   →  FITS ✔
```

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    A["your slot: 20 min"] --> B{"fits before<br>the hold?"}
    B -->|"38 min available ✔"| C["⚡ charge at S1<br>LCD + app:<br>'leave by 15:18'"]:::good
```

**This is why S3 is rare:** walk-ins are only placed where they *can't* collide with a reservation — placement itself protects the promise.

📖 **In the spec:** *The fit check* (§6) · *How walk-in spots are chosen* (§7.2)

---

## 🟢 S9 · Only a short gap fits — your choice

Your slot is 20 min, but the best gap before the next reservation is only 12. If the gap is worth anything (≥ 10 min), you get a choice instead of a rejection:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    A["📱 'S1 is free for 12 min<br>before the next reservation —<br>charge partially, or wait?'"] --> B["⚡ charge 12 min<br>session auto-ends<br>at the deadline"]:::good
    A --> C["🎫 join the<br>queue instead"]:::warn
```

📖 **In the spec:** *Walk-in arrives* (§5.2, partial branch) · *The fit check* (§6, PARTIAL FIT)

---

## 🟢 S10 · Nothing fits — the queue (and the full queue)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    classDef bad  fill:#ffe3e3,stroke:#c92a2a,color:#5c1a1a,font-weight:bold
    A["🚗 nothing fits"] --> B{"queue < 6?"}
    B -->|yes| C["🎫 badge #3<br>📱 'est. wait ~25 min'"]:::warn
    B -->|no| D["❌ turned away +<br>nearby locations<br>= LOST CUSTOMER, counted"]:::bad
```

You don't wait in the car: at konbini sites you shop, and the app pings you the moment a spot is yours ("move your car within 5 min"). Two things you'll never see: being seated in a 🟡-blinking (HELD) spot — those belong to arriving holders — and jumping ahead of a reservation holder in the queue.

📖 **In the spec:** *Walk-in arrives* (§5.2) · *Queue rules & the cap* (§10)

---

## 🔴 S11 · Someone parks in a HELD spot anyway (the "stealer")

The yellow light is advice, not a wall — we legally **cannot** tow, clamp, or summon police onto private land. So two things happen at once:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart TD
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef bad  fill:#ffe3e3,stroke:#c92a2a,color:#5c1a1a,font-weight:bold
    A["🚗 ignores 🟡, plugs in"] --> B["for the stealer:<br>charging works, BUT<br>📸 plate photographed,<br>violation logged"]:::bad
    A --> C["for the real holder:<br>rerouted the moment it's<br>detected — usually mid-drive<br>(see S2 / S3)"]:::good
```

The wronged customer's experience: a friendly animation and *"we're already arranging an alternative — no action needed."* The violator's experience: polite pressure plus a paper trail.

📖 **In the spec:** *Stealer parks* (§5.7) · reroute machinery: *Holder arrives* (§5.4) and *Pre-claim* (§5.6)

---

## 🔴 S12 · A non-EV (or an EV that isn't charging) squats a bay

Tolerated physically, escalated procedurally — four steps, never towing:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart LR
    classDef step fill:#fbf1f3,stroke:#c4425b,color:#5c1a2e,font-weight:bold
    A["1️⃣ 🔴 light + LCD:<br>'charging spot only —<br>please move'"]:::step --> B["2️⃣ ops alert<br>+ holder's app if the<br>spot was HELD"]:::step
    B --> C["3️⃣ host staff /<br>night security<br>notified"]:::step
    C --> D["4️⃣ 📸 plate logged,<br>repeat offenders<br>flagged"]:::step
```

Any reservation pointing at that bay is proactively rerouted (S2). The bay returns to service when staff resolve it or the car leaves — the freed spot goes straight to the queue. Time-to-clear is tracked (target ≤ 20 min).

📖 **In the spec:** *Illegal park & the escalation timeline* (§5.8) · legal background: risk R-01 in the host-site study

---

## 🔴 S13 · The current occupant overstays their declared window

Two very different situations at the same spot:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart TD
    classDef good fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef warn fill:#fff3bf,stroke:#997404,color:#4a3a00,font-weight:bold
    A["🕐 declared window ends,<br>car still there"] --> B{"is a reservation's<br>hold approaching?"}
    B -->|no| C["😌 SOFT overstay<br>allowed to continue<br>LCD notes it · metric++"]:::good
    B -->|yes| D["😤 HARD overstay<br>LCD + app warnings escalate<br>incoming holder rerouted EARLY<br>→ their arrival is a non-event"]:::warn
```

Forced removal: **never** — remediation absorbs the failure instead.

📖 **In the spec:** *Overstay* (§5.11) · soft case OVERSTAY-1, hard case OVERSTAY-2

---

## ⚙️ S14 · A spot frees up — who gets it?

Every time any spot becomes free — charge done, illegal car gone, no-show released — one fixed ladder runs. This is the Golden Rule working as a dispatcher:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#f1f3f9','primaryTextColor':'#1a1a2e','primaryBorderColor':'#5c6b93','lineColor':'#5c6b93'}}}%%
flowchart TD
    classDef p0 fill:#ffe8cc,stroke:#d9480f,color:#5c2500,font-weight:bold
    classDef p1 fill:#d0ebff,stroke:#1864ab,color:#0b2e4f,font-weight:bold
    classDef p2 fill:#d3f9d8,stroke:#2b8a3e,color:#14351d,font-weight:bold
    classDef p3 fill:#f1f3f9,stroke:#5c6b93,color:#1a1a2e
    A["🔓 a spot frees"] --> B["1️⃣ displaced holder waiting?<br>→ PRE-CLAIMED for them<br>(their own spot has 1st preference)"]:::p0
    B --> C["2️⃣ holder who never<br>had a spot (PENDING)"]:::p1
    C --> D["3️⃣ walk-ins in the queue,<br>first come first served"]:::p2
    D --> E["4️⃣ a walk-in arriving right now —<br>never beats anyone already waiting"]:::p3
```

**The people we made promises to are always served before the people we didn't.**

Inside the reservation classes (1️⃣ and 2️⃣), one simple rule: **whoever made their reservation first is served first.** When you arrived doesn't matter — when you booked does. Walk-ins (3️⃣) are FIFO among themselves, but only ever served **after every waiting reservation holder**.

📖 **In the spec:** *Pre-claim* (§5.6) · *Tick pipeline, phase ④ "queue service"* (§8) · *Queue priorities* (§10)

---

## ⚙️ S15 · Several things happen at the same instant

No coin flips. Every simultaneous batch runs through a fixed 8-step order — so outcomes are deterministic and replayable (which is also how the simulator scrubs time backwards):

```
①  RELEASE      sessions end, cars leave, no-shows expire      →  free all capacity first
②  FULFILL      holders enter their own free spots             →  promises honored
③  REMEDY       displaced holders reallocated / pre-claimed    →  broken promises paid
④  QUEUE        freed spots → displaced → pending → walk-ins   →  the waiting are served
⑤  WALK-INS     brand-new arrivals seated or queued            →  newcomers last
⑥  BOOKINGS     future windows inserted in calendars           →  the future never disturbs now
⑦  TRANSITIONS  holds start, overstays flagged                 →  set up the next moment
⑧  RENDER       lights, LCDs, badges redrawn from state        →  what you see is always true
```

Classic ties, resolved:

| Same instant… | Winner | Why |
|---|---|---|
| spot frees + waiting displaced holder + new walk-in drives up | 🥇 the holder | step ④ runs before ⑤ |
| holder arrives exactly at the no-show deadline | 🥇 the holder | served, not swept |
| two reservation holders waiting, one spot | whoever booked first | booking early pays — arrival time is irrelevant |
| a booking lands on a spot a walk-in is plugging into | both succeed | booking is about the *future*; the occupant's LCD deadline just updates |

📖 **In the spec:** *The tick pipeline & all same-instant cases* (§8) · *tie-break chain* (§7.4)

---

## ⚙️ S16 · Cheat sheets

### The five faces of a spot

| Light | Zone | Meaning | Can I park here? |
|---|---|---|---|
| ⚫ off | white dashed | free | ✅ anyone |
| 🟡 dim | yellow dashed | reserved later, **open now** — LCD shows your deadline | ✅ if your charge fits |
| 🟡 blinking | yellow solid | held / pre-claimed — owner arriving in minutes | 🚫 redirected |
| 🟢 | green solid | charging | 🚫 occupied |
| 🔴 blinking | pink solid | illegal occupation — escalation running | 🚫 (please move) |

### The demo timeline — tell this story to stakeholders

R7 books a **1-slot window (20 min — this location's slot length)** at 14:30, five and a half hours ahead. Watch spot S1:

```
 09:00           13:40              14:23           14:30          14:32          14:52
   │               │                  │               │              │              │
 R7 books S1    W3 walks in.       HOLD begins.    R7 arrives.    R7 charging    R7 at 80%,
 for 14:30,     Fit check: needs   🟡 blinks.      W3 ran late    at S2 ⚡       leaves.
 20 minutes.    a slot — fits      LCD warns W3:   → CONFLICT.    (app said     S1 + S2 free,
 Spot stays     before 14:23 ✔     "leave by       S2 is free     "go to S2")   queue served.
 🟡dim OPEN.    → W3 charges.      14:23"          → REALLOCATED
```

> **Punchline: a 5.5-hour-ahead reservation cost the lot only 7 protected minutes.**
> That is the entire two-phase trick — utilization AND priority, at once.

### The scoreboard — how feasibility is judged

| ★ The headline number | Supporting numbers |
|---|---|
| **Open-Phase Capture** — how much "open" reserved time walk-ins actually used · proves two-phase beats hard-blocking | fulfillment · reallocation · hold-effectiveness · conflict rates · lost customers (walk-in & reserved) · queue waits per class · utilization · no-shows · overstays · illegal time-to-clear · pre-claim success |

📖 **In the spec:** *Signals* (§1.7) · *Metric formulas & targets* (§13)
