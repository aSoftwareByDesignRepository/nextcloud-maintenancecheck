# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.4.3 - 2026-12-25

### Security

- Mobile API reads now return 401 for anonymous callers instead of serving content; the companion login flow is unaffected.

### Fixed

- Widget responses revalidate the mobile entitlement before serving a cache hit, so a revoked or expired companion no longer reads stale data.
- Config transfer: the export and stock-push completion paths now fail safe (a mid-transfer error no longer leaves a half-committed state), and appconfig state is read as committed.
- Responsive card content no longer overflows narrow table rows.
- Restored Spanish visit grammar and plural metadata; repaired remaining owned l10n residuals.

## 1.4.2 - 2026-12-17

### Fixed

- trim summaries to app store 128-char XSD limit

### Changed

- resync contract test (architecture-tolerant shell asset check)

## 1.4.1 - 2026-12-17

### Fixed

- alphabetize push_outbox in schema/uninstall table catalogs
- resync self-contained dropzone focus ring
- complete and fix Chinese (zh_CN/zh_TW) translations
- allow occ app:remove in UninstallRepairFlow (pack sync)
- sync license companion-device Polish copy
- drop stale *TableCatalog import in UpgradeBackupIntegrityTest
- mobileAppStatus available — companion is live on Google Play
- autoload runtime Composer dependencies
- refused cleanup can't leak customer/equipment fixture graph
- catalogue + translate donor-introduced msgids x15
- classify agent-auth appconfig keys
- maintenancecheck reopen-cluster catalog heals + pack resync
- keep 'Check Partner' brand literal in all locales
- widen agent_tokens.scopes 500→2000, mint 422 on overflow
- neutral pan-Spanish + usted register in es catalog
- heal lexeme drift in compound strings after relabel sweep
- restore de named-seat Platz lexeme via support-us per-app pin
- re-sync app-layout pack to check-shell GRID donor + shape-B bridge
- let nav hints ellipsize instead of hard-clipping mid-glyph
- give emitted mn-* classes a styled home or a documented hook
- restore color-scheme pins in synced check-shell tokens
- heal post-seal reopen delta (dead tokens, l10n, %% collapse)
- tr pluralForm header nplurals=1 — heal header/array/runtime contradiction
- localized kind labels, no raw enum or preventive fallthrough
- plural-arity + de seat vocabulary; config-transfer pack resync
- re-sync config-transfer pack; register n() plural msgids in l10n catalogs
- listSeats returns mobileSeatsUsed/Limit pack contract keys
- re-sync license-page pack [hidden] guard + prove phantoms gone
- pack re-sync, seat-removal validation, l10n plural/lexeme convergence
- close untranslated gaps — license-page pack propagation, hand-translated headers, sbdlicenseops zh_TW catalog
- restructure license card into status panel + action row
- pin accordion chevrons to the trailing edge
- page-stack child reset must not flatten dialog margins
- re-sync pack CSS — element+class selector for 480px full-bleed
- margin:auto on pack dialog — NC core reset uncenters top-layer dialogs
- toast opacity reveal + transfer surface screenshot craft
- sync config-transfer pack — schema cache, file-input specificity, sheet clip
- define --mn-mono token consumed by transfer pack
- transfer bridge -> app-owned toast channel; toast close armor
- sync config-transfer pack — positional t() interpolation
- glob-discover label-in-name locale roster — zh_CN/tr were blind
- zh_CN msgid-order placeholders — 'Latest {value}{unit} on {date}'
- translate zh_CN plural msgstrs — committed catalog shipped English cells
- compact month-cell event chips — no mid-word clip, title always renders
- sync js emitter to 2-arg CSP register() + pt label-in-name deps
- selection-window desync + 1.4.0 release notes
- calendar wave — 33 uncatalogued msgids + 10 untranslated x11 catalogs + tr consistency + tn() plurals
- helper-inclusive tech filter + stale constructor test + mouse-select render

### Added

- fill store descriptions + summaries to 15 locales
- localized summaries for all shipped description locales
- FM-02 attention teacher-dismiss endpoint + S3 banner adoption
- push outbox service + capabilities + repair catalog updates
- meter read calls at 600/min with atomic read budget
- preserve webhook integration and contract updates
- agent-auth pack integration + E2E auth fixes
- improve Russian (ru) catalog quality
- add Russian (ru) catalog
- converge on shared family license page (_shared/license-page)
- config & data transfer — encrypted test→prod pack

### Changed

- sync pending worktree changes
- resync config-transfer
- commit pending worktree changes
- resync app-feedback, config-transfer and support-us consumer copies
- resync support-us/license l10n outputs
- refresh localized app metadata
- resync config-transfer hidden-input pin
- resync config-transfer disclosure affordance
- resync shared engine (apply locks released post-commit, REPLACE wipe in locked window)
- rewrite ZH-Hant app-store texts (summary/description)
- rewrite ZH app-store texts (summary/description)
- rewrite RU app-store texts (summary/description)
- rewrite TR app-store texts (summary/description)
- rewrite NB app-store texts (summary/description)
- rewrite DA app-store texts (summary/description)
- rewrite SV app-store texts (summary/description)
- rewrite PT app-store texts (summary/description)
- rewrite PL app-store texts (summary/description)
- rewrite IT app-store texts (summary/description)
- rewrite NL app-store texts (summary/description)
- rewrite ES app-store texts (summary/description)
- rewrite FR app-store texts (summary/description)
- rewrite DE+EN app-store texts (summary/description)
- resync config-transfer dropzone
- register harmonization — cohort-aligned address forms, key-order sync
- license-page de polish + mirror regen
- re-sync pack drift (config-transfer/license-page/support-us)
- re-sync agent-auth pack (drift repair)
- update js files
- resync pack (donor l10n annotations)
- resync pack (webhook failCount + cards marker render)
- Heal reopen cluster: agent door rerun, webhook contracts, e2e hygiene
- resync config-transfer pack + ship ApiTrait boundary
- re-sync shared agent-auth pack (webhook create/test rate-limit, pack updates)
- add full AGPL-3.0 license text
- resync shared packs + l10n regeneration
- l10n: propagate agent-auth strings to all locales
- l10n: agent-auth pack strings (en source + de formal set)
- sync agent-auth pack: farm donor heals + controller test coverage
- agent-auth(css): re-hide closed dialogs — NC shim renders them inline
- agent-auth: token holders keep section visible; index gate uses app access
- agent-auth: disable no longer wipes tokens; audit failures non-masking
- l10n(agent): fill AI-access translations across shipped locales
- commit pending workspace changes (bulk sync)
- retarget shell-parity literals to check-shell GRID donor shape
- use generic phrasing for suite sibling references
- drop deprecated no-op setAccessible on reflection
- setAccessible on dropAllTablesAndMetadata reflection
- define --mn-mono + muted-on-tint tokens (check-shell sync)
- re-sync shared packs (config-transfer, view-components) + l10n catalog regen
- l10n: formal register + identical-gap cleanup, zh_TW vocabulary flip
- seats dark cell clips the seats card — licence persists so full-page is byte-identical to current-dark
- click through the assign-seats confirm dialog in matrix positive leg
- retarget license e2e to shared license-page pack hooks
- allowlist reviewed Scandinavian day abbreviations
- re-sync config-transfer pack + test-harness fixes
- r28 lane screenshot + e2e recaptures
- offline-reconnect toast assert locale-safe
- l10n: catalog 87 ConfigTransfer runtime msgids + js mirror regen
- pack re-sync — replace-confirm token width (cramped_form_controls)
- l10n: zh-Hant/zh_TW catalog + locale wiring
- nplurals-aware plural-form count in count-plural-grammar
- l10n: add zh_CN catalog
- refresh store + due-board captures for calendar nav
- refresh due-shell snapshots for the calendar nav item
- assert two-arg CSP register() contract in js mirrors
- l10n: complete translations across the app language set
- register /calendar surface in craft matrices + dialog/error legs
- fix e2e seed + add load-failure leg

## 1.4.0 - 2026-11-10

### Added

- calendar: month/week work-order calendar for technicians and office — day agenda, keyboard navigation, office technician/kind/status filters, per-day overflow dialog
- work orders: multi-day jobs via `due_until` (Version1080 migration, `due_on` backfill), span-aware clipping on calendar, dispatch, KPI and overdue surfaces
- day tours: stops flag `outsideSpan` when a work order's visit lands outside its planned dates
- api: `GET /api/calendar` + `GET /mobile/v1/calendar` read endpoints with `truncated` cap flag
- companion: CalendarScreen month grid + day agenda behind the `calendar` capability
- l10n: tr catalog (12th locale)

### Fixed

- calendar: helper-inclusive technician filter, mouse-select re-render, honest load-failure state
- calendar: selection/focus can no longer desync from the fetched window — boundary arrows shift the period, stale selections reset, unfetched days render a loading affordance instead of "No jobs on this day."
- companion: `truncated` flag renders a partial-window warning instead of silently dropping jobs
- l10n: calendar wave — 33 uncatalogued msgids + 10 English-only cells across 11 catalogs, tn() plurals

## 1.3.5 - 2026-11-05

### Fixed

- l10n: wrong-sense corrections across 11 catalogs — nav 'Register' group label, pack/mark cells, label-in-name dependents, sv agreement cells, da/nl 'to pack' bound infinitives, mn_procedure_pack_v1 literal restore
- sync: app-feedback footer re-render + swallowed-write discrimination in service writes
- upgrade-backup: wire OverdueReminderJob into shared LOCK_KEY contract
- design-system: nav menu labels keep word breaks; quickstart section header shrinks past content min-width
- a11y: required marks use error-text ink

### Added

- upgrade-backup: family schema-catalog + hardened test-state guard
- e2e: localized nav 'Register' group-label proof + craft (nl/fr)

### Changed

- Refresh App Store screenshots from clean marketing captures

## 1.3.4 - 2026-10-25

### Fixed

- purge German vocabulary from en msgids on equipment surfaces
- self-heal shared-instance config leftovers in globalSetup
- sweep landing + register/label consistency completion
- doubled-token + ZWSP defects in sv/pt_BR, same-sentence MT calques in da/nb/nl
- purge Danish bleed + English leftovers in sv/nb catalogs
- residual bare background: on .mn-input rules strips dialog select chevron
- canonical 767.98px media boundary (family sync)
- r3 must_fix closeout — select chevron, due-actions clip, exception badges
- ds_chrome batch — media boundary, error-state, toast wrap, safeHttpUrl
- dark-theme accent-ink token + e2e user-state reset
- wrong-sense/dup-token MT corrections + e2e instance-lock harness
- r1 must_fix closeout — JSON 500 envelope, dialog matrix proofs, plural grammar

### Added

- F18 FieldIssueDraftFacade for tourcheck WO handoff

### Changed

- l10n: canonicalize tour/job/lane/visit domain vocabulary + label-in-name dependents
- assert intro substitutes %s, never literal (shared pack re-sync)
- fix dangling identity-soft-link script + wire F18 draft gauntlet
- app-feedback parity + contract test sync
- add UpgradeBackupStateGuard test support; sync contract tests + l10n catalogs
- fleet sync — drop deprecated clip: rect(), eslint-clean app-feedback regex
- l10n: fix MT corruption, false friends, sprintf hazards

## 1.3.3 - 2026-10-10

### Changed

- shared app-feedback render (focus-ring + toast-dedup SSOT)
- Atlas farm v3.5.14: form-border token-shadow fix + l10n quality pass + e2e contrast probe

## 1.3.2 - 2026-10-04

### Fixed

- API hardening: stricter request validation and error paths.
- Localization: normalized work-order terminology and restored missing page subtitles.

### Changed

- Atlas v3.5.14 verification pass: expanded contract and e2e coverage; store screenshots refreshed.

## 1.3.1 - 2026-09-10

### Fixed
- Zeus SF-Z04 checklist idempotency; pending work-order evidence locks.
- Help / Support / Get the App WCAG 2.1 AA hardening; English brand names only.

### Changed
- Expanded dashboard/navigation/ops l10n; native copy for da/nl/sv/nb (no German paste).
- CoreWebUpgradeBypassPolicy; refreshed screenshots and release assets; feedback footer.

## 1.2.8 - 2026-08-13

### Changed

- Packaging release: version bump for ready4upload / production archive (local install already at 1.2.7).

## 1.2.6 - 2026-08-02

### Changed

- Packaging release: version bump for ready4upload / production archive (local install already at 1.2.5).

## 1.2.5 - 2026-08-02

### Added

- **Companion API floor:** bootstrap exposes `maintenancecheck.companion.min` (`1`) plus inspection obligation / result / defect follow-up / evidence PDF capability flags.
- **Mobile visit detail:** `GET /mobile/v1/visits/{id}`; due board supports kind/filter query resolution (`DueQueryKind`).
- **Mobile exceptions:** `GET /mobile/v1/exceptions` for field ops alerts.

### Fixed

- Visit completion guards for inspection work orders; overdue reminder and KPI/exception board hardening; expanded visit/mobile gate tests.

## 1.2.4 - 2026-08-02

### Added
- Defect code picker (failure-code catalog + free-text Other) on web and companion inspection Done (UC-PRUEF).
- Postgres W7 UNIQUE(source_wo_id) smoke script (`scripts/run-postgres-w7-followup.php`).
- Playwright axe coverage for the inspection Done dialog.

### Fixed
- Web equipment documents download via `/api/equip-docs/{id}/download` (never `/f/{fileId}`).
- Companion mock Done gate mirrors inspection result/inspector/defects; mutate:core covers openOrCreate idempotency.

## 1.2.3 - 2026-08-02

### Added
- Mobile API `POST /mobile/v1/visits/{visitId}/work-orders` — idempotent open-or-create for field Prüfungen (UC-PRUEF) when office did not pre-create a work order.
- Companion 1.2.1: Start inspection work order from Visit detail (no more Refresh-only dead-end).
- Web due board: techs can Create inspection work order (not office-only Refresh).

### Fixed
- AC-W6-2 preferred window asserted on corrective intake create/get enrichment.
- MSI summary refreshed (100% hotspots / services).

## 1.2.2 - 2026-08-02

### Fixed
- Equipment document Files attachments are materialised into appdata on attach so seated technicians can download manuals without a separate Files share (W6-R2 / AC-C16).
- Bachus due board: empty buckets hidden; one-tap Complete; overflow More menu styled.

### Security
- Attach still requires actor Files ACL; download prefers materialised blobs (no confused-deputy raw fileId read as another user).

## 1.2.1 - 2026-08-01

### Added

- **W7 Prüfpflichten depth:** equipment classes (≥6 DE+EN), inspection obligations, pass/fail/conditional results + defects, Prüfnachweis PDF (evidence pack — not a certificate), due-board Prüfungen filter, KPI inspection metrics, DE+EN seed packs (portable electrical, ladders, fire extinguisher).
- Optional policy **`failBlocksRoll`** (CORE I2, default off): fail inspection Done closes the visit without rolling the next due.
- Unique `source_wo_id` for idempotent auto-corrective follow-up under concurrency; defect photo ownership (`mn_wo_photos.id`).
- Companion P5 surfaces: Prüfungen filter, inspection Done sheet, obligations read, evidence PDF share (Store GA still gated).

### Changed

- Inspection obligation visits cannot be closed via plain Complete/Skip — server returns `inspection_requires_work_order`; UI routes to inspection work orders (CORE I3 / AC-W7-3…5).

### Security

- Legal-overclaim ban-list script for l10n + packs; defect `photoFileId` must belong to the work order.

## 1.1.0 - 2026-08-01

### Added

- **W6 field-ops hardening:** request intake on work orders, site access notes / preferred window, equipment warranty end + documents, failure-code catalog (policy off/warn/required), job-duration evidence minutes, append-only WO comments, Ops KPI snapshot + CSV, exception board, overdue Nextcloud Notifications (hourly, once per entity per day).
- Mobile API capability flags: `requestIntake`, `failureCodes`, `laborMinutes`, `woComments`, `equipmentDocs`, `opsAlerts`.
- Mobile endpoints for WO comments, equipment docs, and failure codes.

## 1.0.4 - 2026-07-31

### Changed

- Production upload packaging: `appinfo/version` synced with `info.xml`, ready4upload builder support, and Dompdf shipped via `composer install --no-dev` in the archive (PDF Servicebericht / job-pack).

## 1.0.3 - 2026-07-29

### Added

- Licensing, companion APIs, and expanded test coverage (initial 1.0.3 ship).

