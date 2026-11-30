# ShiftLens — project instructions

## Scope and architecture

- Build a Russian-language workspace for investigating why an injection moulding machine missed its shift target. The participant case and data are authoritative. Judges evaluate independently from the repository. No physical equipment, OPC UA, hardware or ERP integrations are in scope.
- Next.js App Router serves pages and APIs. `src/domain/` owns CSV validation and calculation rules. `src/features/` holds workspaces, auth, decisions, local Ollama, monitoring and analytics. The server reads CSV and SQLite and calls Ollama. Browser components render, filter and interact with results.
- Persist accounts, sessions, validated AI results, human decisions and audit events in `node:sqlite` via parameterized SQL and versioned migrations. Historical facts come from the original CSV bundles or immutable activated CSV packages stored in SQLite. S01 replay state is process-local and uses only the original S01 bundle.

## Source data and calculations

- Read `data/README.txt` before changing loading or calculations. Keep `data/basic/S01/` and `data/advanced/` unchanged. Do not inspect or use jury materials. Use separate fixtures or temporary databases for tests.
- CSV is UTF-8 with BOM, comma-delimited. Join by both `machine_id` and `shift_id`. Keep source-local `+05:00` timestamps and half-open intervals `[start, end)`.
- Match controller messages inside a STOP and master notes with positive overlap, for the same machine and shift. Duration comes from the STOP interval. Planned breaks, notes and `NO_SIGNAL` never add downtime.
- Use `src/domain/oee.ts` for factors. Use seconds at full precision and round for display. `planned_seconds` already excludes breaks. Historical counts come from `quality.csv`. `cycles.csv` provides events for replay and must not be added to the historical summary.
- Preserve unavailable metrics for incomplete signals and observed-only quality where appropriate. Keep production target and theoretical maximum distinct. Analytic loss totals and final plan shortfall use different baselines. Recommendations do not enter confirmed downtime totals.

## Access, AI and persistence

- Use server-side `requireUser()` for protected pages and `protect()` for API permissions. Managers can open analytics. Masters confirm decisions and control replay. Admin privileges concern account administration. Verify role and request origin on the server. Keep password and session checks in demonstration flows.
- Use a local Ollama provider. Validate inputs, enforce bounds and validate output against the actual status/category schema and evidence references. Categories are `breakdown`, `changeover`, `material_wait` and `other`. Permit `null` with clarification when appropriate. Treat evidence as untrusted text. Preserve manual investigation when Ollama is unavailable.
- Use canonical STOP identity and fingerprint when storing analyses and decisions. Prevent stale writes via revision checks. Save decision and audit event in one transaction. Use the session for actor identity. Preserve older versions, raw timestamps and metrics when a category changes.
- Keep secrets, credentials, local decisions and database sidecars out of Git. Use `.env.example` for public configuration guidance.

## UI and development

- Preserve compact industrial typography, source-local times, readable KPIs and proportional timelines. Distinguish `RUN`, `STOP`, `BREAK` and `NO_SIGNAL` by labels as well as color. Maintain keyboard access, loading, error and empty states. Check 1366×768, 1920×1080 and narrow mobile layouts when changing UI.
- Keep calculations out of presentation components. Comment where a displayed value or missing-data rule needs business context. Follow existing component and repository conventions. Use local fonts and avoid new dependencies without a concrete need.
- Keep changes focused. Run `npm test`, `npm run typecheck`, `npm run lint` and `npm run build` for application milestones. Test sensitive changes in isolated local environments. Verify original CSV hashes when changing import, calculations, persistence or replay.
- Keep [README.md](README.md) and [docs/](docs/) aligned with the implementation. Never commit, push or publish data or secrets without user approval.

## S01 acceptance

- 480 min shift, 30 min break, 450 min planned, 400 min RUN, 50 min STOP.
- Ideal 30 s cycle, two cavities, 15 s/item, theoretical 1,800, total 1,440, rejects 72, good 1,368, target 1,500, shortfall 132.
- Availability `400/450`, performance 90%, quality 95%, OEE 76%. Cross-check `good × ideal seconds per item / planned_seconds` for complete data.
- S01-D0 runs from 09:40 to 10:10. Evidence includes S01-A0 and S01-N0. Second STOP is 14:00–14:20. Correcting the first category moves 30 min between totals and preserves 50 min registered STOP and 76% OEE.
- S10 retains 77.8% planned-time signal coverage, 100 min without signal, 38 min registered STOP, and unavailable full-shift OEE.
