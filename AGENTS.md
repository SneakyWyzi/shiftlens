# ShiftLens — project instructions

## Goal
Build a Russian-language web workspace for a shift supervisor to investigate why an injection moulding machine missed its production target. Official participant case and data are the source of truth. The judges explicitly excluded physical machine connectivity; the defense is online. No OPC UA, hardware, or ERP integrations. A software replay of S01 is optional bonus work, after the required flow is stable.

## Stack (proposed)
Next.js App Router, TypeScript, Tailwind CSS, shadcn/ui where useful, Recharts if needed. Keep server and UI in one project. Use SQLite for persisted imports/decisions (select a compatible library when implementing persistence), Zod for validation, Vitest for unit tests. Keep AI provider configurable and server-side; never commit secrets. Avoid adding libraries without a concrete purpose.

## Data
Read `data/README.txt` before coding. Participant fixtures are `data/basic/S01/` and `data/advanced/` (nine shifts in shared CSV files). CSV UTF-8 BOM, comma, explicit timezone +05:00. Join by machine_id AND shift_id. Intervals are [start, end). Keep raw input unchanged. No hardcoded answers in production code; expected numbers below are test assertions only. Do not inspect or use any jury materials.

## Required workflow
1. Import seven participant CSVs, validate required schemas and relationships. Calculate shift metrics deterministically; show timeline and downtime. Dates in UI must use source timezone, not browser timezone.
2. Match STOP to machine messages inside interval, and notes with positive interval overlap, for the same machine and shift. Duration comes from STOP only. Never count note durations as additional downtime.
3. Show plan of good pieces, good pieces, shortfall, reject count, OEE, availability, performance, quality. Distinguish production target from theoretical maximum. Calculate in seconds with full precision; round only for display.
4. Real AI model analyzes BOTH sources, returns a validated category (breakdown, setup, raw_material_wait, other) or no reliable category when clarification is needed, explanation, evidence from each source and clarification question when needed. No fabricated certainty or cached results presented as fresh inference. AI never computes OEE. If model unavailable, allow manual review and indicate error.
5. Master confirms or changes category; save separate decision and revision history, and recompute category totals. Unreviewed stops must be visible separately from confirmed ones. Raw STOP duration and OEE must remain unchanged. Persist after reload. No need for full auth for local prototype.
6. Clear Russian interface: single primary shift investigation page, readable KPIs, clickable timeline, stop table, loss breakdown, detail side panel with two source texts and AI recommendation, confirmation/edit controls. Desktop-first 1366x768 and 1920x1080; restrained industrial styling, contrast, keyboard usability, no unnecessary pages, decorative AI chatbot or mock charts. Distinguish STOP, BREAK, RUN and NO_SIGNAL by text as well as color. Show loading, error and empty states.
7. README with reproducible startup, demo flow, data import and pilot approach. .env.example only, never real keys. Keep core runnable locally for online screen share.

## S01 acceptance tests (official PDF)
- 480 min shift, 30 min break, planned 450 min (planned_seconds already excludes break), RUN 400 min, STOP 50 min.
- ideal cycle 30 s, 2 cavities, ideal 15 s/item; theoretical maximum 1800, total 1440, rejected 72, good 1368, plan 1500, shortfall 132.
- Availability 400/450, performance 90%, quality 95%, OEE 76%. Cross-check OEE = good * ideal seconds per item / planned_seconds for complete data.
- STOP S01-D0 09:40–10:10 = 30 min. Match message S01-A0 at 09:40:07 and note S01-N0 at 09:41–10:10. Second STOP 14:00–14:20 = 20 min.
- Changing first confirmed reason moves 30 min between reason totals; total STOP remains 50 min and OEE 76%.
- No double subtraction of planned breaks; quality comes from quality.csv (do not add cycle counts again). Reject invalid/zero denominators or report unavailable rather than invent values.
- For incomplete signal or quality.scope=observed_cycles_only, do not present a precise full-shift OEE as known. Report coverage and distinguish observed metrics; advanced support is optional.

## Work discipline
Implement small tasks in order. First domain types, parser, OEE calculation, timeline and evidence matching, unit tests; no UI implementation, database, or AI in the first task. Then integrate UI, persisted decisions, AI, advanced/replay if time. Run tests, type checks and build at milestones. Do not refactor unrelated files. Never push or publish data or secrets without user approval. Keep the repository private unless organizers explicitly require public access.
