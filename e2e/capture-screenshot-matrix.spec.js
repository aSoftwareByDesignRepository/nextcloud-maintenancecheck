// @ts-check
/**
 * ATLAS screenshot-matrix capture (design-system checklist §VISUAL gate).
 *
 * Drives every surface in e2e/screenshot-matrix.json through the declared
 * viewport × state × theme grid and writes PNGs into
 * .cursor/atlas-farm-v3/artifacts/maintenancecheck/craft/web/. The companion
 * gate .cursor/atlas-farm-v3/scripts/check-screenshot-matrix.py verifies
 * completeness — a declared cell without a real PNG fails the craft stage.
 *
 * States:
 *   populated — real fixture chain seeded via the app API in beforeAll
 *               (customer → equipment → maintenance plan → open visit →
 *               work order), so list and detail cells carry honest rows.
 *   empty     — honest zero-row render driven through each surface's own
 *               filter UI: the search inputs for customers/equipment/
 *               work-orders and a far-past custom date range for visits.
 *               The app's real empty state — never a mocked response.
 *   current   — state-invariant chrome (settings underpages).
 *   *-dialog  — modal states driven through the real flow before capture
 *               (e.g. the transfer import report + apply progress dialogs
 *               reached via a real .nctransfer export→preview→apply cycle).
 *
 * Run (from the app dir):
 *   npx playwright test e2e/capture-screenshot-matrix.spec.js
 */
import { test, expect } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { login, primaryCreds } from '../tests/e2e/helpers/auth.js'
import {
	acquireStateLock,
	acquireThemeLock,
	releaseStateLock,
	releaseThemeLock,
	resetUserTheme,
	setUserTheme,
} from '../tests/e2e/helpers/theming.js'
import { seedLicenseViaCli } from '../tests/e2e/helpers/seedLicense.js'
import { dbCleanupEquipmentGraph } from '../tests/e2e/helpers/db.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const MANIFEST = JSON.parse(readFileSync(join(__dirname, 'screenshot-matrix.json'), 'utf8'))
const OUT = resolve(__dirname, '../../../../.cursor/atlas-farm-v3/artifacts/maintenancecheck', MANIFEST.outDir)
const APP = '/apps/maintenancecheck'
const API = '/index.php/apps/maintenancecheck/api'
// Unique per worker AND per run — parallel lanes share this instance.
const MARKER = `mx-${Date.now().toString(36)}-${process.pid.toString(36)}`

/** Container that must render before a cell is captured. */
const READY = {
	'due': '#mn-due-board',
	'visits': '#mn-visit-list',
	'work-orders': '#mn-wo-list',
	'work-order-detail': '#mn-wo-detail',
	'customers': '#mn-customer-list',
	'customer-detail': '#mn-customer-detail',
	'equipment': '#mn-equipment-list',
	'equipment-detail': '#mn-equipment-detail',
	'catalogs': '#mn-catalogs-toolbar',
	'dispatch': '#mn-dispatch-board',
	'tours': '#mn-tours-board',
	'calendar': '#mn-cal-board',
	'kpi': '#mn-kpi-snapshot',
	'exceptions': '#mn-exceptions-board',
	'settings-access': '#mn-settings-subnav, .mn-empty',
	'settings-policies': '#mn-settings-subnav, .mn-empty',
	'settings-license': '#mn-license-page, #mn-settings-subnav, .mn-empty',
	'settings-support': '#mn-settings-subnav, .mn-empty',
	'settings-transfer': '#mn-transfer-export-card',
}

let fixtures = { customerId: 0, equipmentId: 0, woId: 0, visitId: 0 }
const capturedFiles = []

async function api(page, method, path, body) {
	return page.evaluate(
		async ({ method, path, body }) => {
			const token =
				(typeof window.OC !== 'undefined' && window.OC.requestToken)
				|| document.querySelector('head[data-requesttoken]')?.getAttribute('data-requesttoken')
				|| ''
			const res = await fetch(path, {
				method,
				credentials: 'same-origin',
				headers: {
					'Content-Type': 'application/json',
					requesttoken: token,
					'OCS-APIRequest': 'true',
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			})
			const text = await res.text()
			let data = null
			try {
				data = text ? JSON.parse(text) : null
			} catch {
				data = { raw: text }
			}
			return { status: res.status, data }
		},
		{ method, path, body },
	)
}

function expectOk(result, label) {
	expect([200, 201, 204].includes(result.status), `${label}: ${JSON.stringify(result.data)}`).toBeTruthy()
}

/** Seed customer → equipment → plan → visit → work order via the real API. */
async function seedFixtures(page) {
	const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
	expect(serverToday, 'no data-mn-server-today on #app-content').toBeTruthy()

	const types = await api(page, 'GET', `${API}/equip-types?limit=1&offset=0`)
	expectOk(types, 'equip-types')
	const equipTypeId = types.data.data[0].id
	const maint = await api(page, 'GET', `${API}/maint-types?limit=50&offset=0`)
	expectOk(maint, 'maint-types')
	const maintTypeId = maint.data.data[0].id

	const customer = await api(page, 'POST', `${API}/customers`, { name: `MX Matrix ${MARKER}` })
	expectOk(customer, 'customer')
	fixtures.customerId = customer.data.id

	const equipment = await api(page, 'POST', `${API}/equipment`, {
		label: `MX Matrix Pump ${MARKER}`,
		customerId: fixtures.customerId,
		equipTypeId,
	})
	expectOk(equipment, 'equipment')
	fixtures.equipmentId = equipment.data.id

	const plan = await api(page, 'POST', `${API}/equipment/${fixtures.equipmentId}/plans`, {
		maintTypeId,
		intervalUnit: 'year',
		intervalCount: 1,
		firstDueOn: serverToday,
	})
	expectOk(plan, 'plan')
	fixtures.visitId = plan.data.openVisit.id

	const wo = await api(page, 'POST', `${API}/visits/${fixtures.visitId}/work-orders`, {
		procedureSkipped: true,
		procedureSkipReason: 'Atlas screenshot matrix',
	})
	expectOk(wo, 'work-order')
	fixtures.woId = wo.data.id
	await api(page, 'POST', `${API}/work-orders/${fixtures.woId}/transition`, { to: 'ready' })
	await api(page, 'POST', `${API}/work-orders/${fixtures.woId}/transition`, { to: 'in_progress' })
}

async function cleanupFixtures(page) {
	if (!fixtures.customerId) {
		return
	}
	await page.goto(APP, { waitUntil: 'domcontentloaded' }).catch(() => {})
	const res = await api(page, 'DELETE', `${API}/customers/${fixtures.customerId}?force=1`)
		.catch(() => ({ status: 0, data: null }))
	if (![200, 204].includes(res.status)) {
		console.warn(`[cleanup] DELETE customers/${fixtures.customerId}?force=1 refused (${res.status}) — marker-scoped SQL backstop`)
	}
	// Unconditional backstop: a refused force-delete cannot leak the
	// customer→equipment→plan→visit→work-order fixture into sibling runs.
	dbCleanupEquipmentGraph(MARKER)
}

/**
 * Drive a surface into its honest empty state through the real filter UI.
 * @param {import('@playwright/test').Page} page
 */
async function driveEmpty(page, surface) {
	const listSelector = READY[surface.id]
	if (surface.emptyDriver === 'searchNoMatch') {
		const input = page.locator(surface.searchSelector)
		await expect(input).toBeVisible({ timeout: 15_000 })
		await input.fill(`zz-nomatch-${MARKER}`)
	} else if (surface.emptyDriver === 'visitsCustomRange') {
		await page.locator('#mn-filter-when-chips [data-mn-when="custom"]').click()
		await page.locator('#mn-filter-from').fill('1999-01-01')
		await page.locator('#mn-filter-to').fill('1999-01-02')
	} else if (surface.emptyDriver === 'calendarFarMonth') {
		// The calendar has no filter UI that yields a zero-row grid — walk
		// the month anchor backwards until the board renders its honest
		// empty state. Seeded fixtures cluster near today, so ~3y back is
		// far beyond any real data; each shift waits for its fetch to land
		// (aria-busy clears) before judging the board.
		const prev = page.locator('#mn-cal-prev')
		await expect(prev).toBeVisible({ timeout: 15_000 })
		let empty = false
		for (let i = 0; i < 48 && !empty; i++) {
			await prev.click()
			await expect(page.locator('#mn-cal-board[aria-busy="true"]'))
				.toHaveCount(0, { timeout: 15_000 })
			empty = (await page.locator('#mn-cal-board .mn-empty').count()) > 0
		}
		expect(empty, 'calendar: no empty month within 48 prev-shifts').toBeTruthy()
	} else {
		throw new Error(`surface ${surface.id}: unknown emptyDriver ${surface.emptyDriver}`)
	}
	// The zero-row render must be the app's own empty state, not a stale list.
	await expect(page.locator(`${listSelector.split(',')[0]} .mn-empty`).first())
		.toBeVisible({ timeout: 15_000 })
}

/**
 * Modal-state drivers keyed by surface id → state name. A driver must leave
 * the dialog open and painted; the capture happens immediately after
 * (progress dialogs self-close on job completion — no extra settle delay).
 */
const TRANSFER_PASS = `Atlas-Xfer-${MARKER}-secret`
let transferFilePath = null

/**
 * Real .nctransfer fixture: produced by the app's own export endpoint, so the
 * import preview decrypts honestly (no hand-crafted JSON). Cached per run.
 */
async function ensureTransferFile(page) {
	if (transferFilePath) {
		return transferFilePath
	}
	const token = await page.evaluate(
		() => (typeof window.OC !== 'undefined' && window.OC.requestToken)
			|| document.querySelector('head[data-requesttoken]')?.getAttribute('data-requesttoken')
			|| '')
	const resp = await page.request.post(`${API}/admin/transfer/export`, {
		data: { passphrase: TRANSFER_PASS },
		headers: { requesttoken: token, 'OCS-APIRequest': 'true' },
	})
	expect(resp.ok(), `transfer export failed: ${resp.status()}`).toBeTruthy()
	const buf = await resp.body()
	expect(buf.byteLength, 'transfer export returned a tiny body').toBeGreaterThan(200)
	transferFilePath = join(tmpdir(), `mn-matrix-${MARKER}.nctransfer`)
	writeFileSync(transferFilePath, buf)
	return transferFilePath
}

/** native_dialog_margin_reset_uncentered: NC core's html,body,…,dialog
 * reset zeroes the UA 'margin:auto' that centers a top-layer <dialog> —
 * a pack dialog without a margin re-declaration anchors to the viewport
 * top-left. mode 'centered' proves the pack margin:auto restored both-axis
 * centering over the dimmed backdrop; mode 'fullbleed' proves the ≤480px
 * media query margin:0 sheet still wins at narrow widths. */
async function assertDialogTopLayerGeometry(dialog, mode, where) {
	const m = await dialog.evaluate((d) => {
		const r = d.getBoundingClientRect()
		return { l: r.left, t: r.top, w: r.width, h: r.height, vpW: window.innerWidth, vpH: window.innerHeight }
	})
	if (mode === 'centered') {
		const expL = Math.max(0, (m.vpW - m.w) / 2)
		const expT = Math.max(0, (m.vpH - m.h) / 2)
		expect(Math.abs(m.l - expL),
			`${where}: dialog left ${Math.round(m.l)} ≠ centered ${Math.round(expL)} — margin:auto did not survive the NC reset`)
			.toBeLessThanOrEqual(2)
		expect(Math.abs(m.t - expT),
			`${where}: dialog top ${Math.round(m.t)} ≠ centered ${Math.round(expT)}`)
			.toBeLessThanOrEqual(2)
		expect(m.l, `${where}: flush-left top-left anchor regression`).toBeGreaterThan(1)
	} else {
		expect(Math.abs(m.l), `${where}: ≤480 full-bleed sheet must pin to the left edge`).toBeLessThanOrEqual(1)
		expect(m.w, `${where}: ≤480 full-bleed sheet must span viewport width`).toBeGreaterThanOrEqual(m.vpW - 1)
		expect(m.t, `${where}: ≤480 full-bleed sheet must pin to the top edge`).toBeLessThanOrEqual(1)
	}
}

async function assertTransferDialogGeometry(page, selector, where) {
	const vpW = page.viewportSize()?.width ?? 0
	await assertDialogTopLayerGeometry(
		page.locator(selector),
		vpW <= 480 ? 'fullbleed' : 'centered',
		`${where} @${vpW}px`,
	)
}

async function driveTransferReport(page) {
	const file = await ensureTransferFile(page)
	await page.locator('#mn-transfer-import-passphrase').fill(TRANSFER_PASS)
	await page.locator('#mn-transfer-file').setInputFiles(file)
	await expect(page.locator('#mn-transfer-report[open]')).toBeVisible({ timeout: 30_000 })
	await assertTransferDialogGeometry(page, '#mn-transfer-report[open]', 'report')
}

let licenseSeededByMatrix = false
const SEAT_UID = process.env.NC_E2E_USER || 'mn_atlas'
const SEAT_UID_EXTRA = process.env.NC_TECH_USER || 'mn_atlas_tech'
let licensePositiveCaptured = false

/**
 * 'seats' state — seed a valid org licence + assign one mobile seat via the
 * real API, then reload so the painted seat row + remove-seat affordance are
 * server-rendered (never mocked). Instance-wide licence state uses the same
 * 'instance-config' lock UJ-6 / dialog-inventory hold while seeding; cleanup
 * runs once in afterAll (seat removed, licence cleared).
 *
 * hidden_attr_display_override regression proof (r32): at zero selection the
 * shared pack's [hidden] guard must keep both phantoms unpainted — the empty
 * batch-result callout and the dead 'Assign selected' button. Once per run a
 * positive leg drives the real picker flow (search → tick → Assign selected →
 * batch assign) so the guard is also proven NOT to break the populated states;
 * the extra seat is removed and the page reloaded so the cell capture still
 * lands on the honest zero-selection state.
 */
async function driveLicenseSeats(page) {
	await acquireStateLock('instance-config')
	try {
		expect(seedLicenseViaCli('valid')).toMatch(/^SEEDED:valid:valid=1$/)
		licenseSeededByMatrix = true
		const seat = await api(page, 'POST', `${API}/license/seats`, { userId: SEAT_UID })
		expect([200, 201].includes(seat.status), `seat assign: ${JSON.stringify(seat.data)}`).toBeTruthy()
		await page.reload({ waitUntil: 'domcontentloaded' })
		await expect(page.locator('#mn-license-page')).toBeVisible({ timeout: 30_000 })
		await expect(page.locator('#mn-seat-list-body tr[data-user-id]').first()).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-seat-list-body .mn-seat-remove').first()).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-seat-assign-selected'),
			'hidden-attr guard: dead assign-selected button must not paint at zero selection')
			.toBeHidden()
		await expect(page.locator('#mn-seat-batch-result'),
			'hidden-attr guard: empty batch-result callout must not paint at zero selection')
			.toBeHidden()
		if (!licensePositiveCaptured) {
			licensePositiveCaptured = true
			const picker = page.locator('.mn-license-seat-picker')
			await page.locator('#mn-seat-user-search').fill(SEAT_UID_EXTRA)
			// The picker is a multi-select listbox (li[role=option], toggled by
			// click + aria-selected) — there are no checkbox inputs.
			const option = page.locator(
				`#mn-seat-search-results li[data-user-id="${SEAT_UID_EXTRA}"]`)
			await expect(option).toBeVisible({ timeout: 15_000 })
			await option.click()
			await expect(page.locator('#mn-seat-assign-selected'),
				'positive state: assign-selected must paint once selection is non-empty')
				.toBeVisible()
			const selName = `${MANIFEST.prefix}-settings-license-seats-selected-${vpNameFor(page)}.png`
			await picker.screenshot({ path: join(OUT, selName) })
			capturedFiles.push(selName)
			await page.locator('#mn-seat-assign-selected').click()
			await expect(page.locator('#mn-license-confirm-modal[open]')).toBeVisible({ timeout: 10_000 })
			await page.locator('#mn-license-confirm-ok').click()
			await expect(page.locator('#mn-seat-batch-result'),
				'positive state: populated batch-result callout must paint after assign')
				.toBeVisible({ timeout: 15_000 })
			const calloutName = `${MANIFEST.prefix}-settings-license-seats-batch-callout-${vpNameFor(page)}.png`
			await picker.screenshot({ path: join(OUT, calloutName) })
			capturedFiles.push(calloutName)
			const rm = await api(page, 'POST', `${API}/license/seats/remove`, { userId: SEAT_UID_EXTRA })
				.catch(() => ({ status: 0, data: null }))
			if (![200, 204].includes(rm.status)) {
				console.warn(`[seats] remove ${SEAT_UID_EXTRA} refused (${rm.status}) — seat state may leak into the next cells`)
			}
			await page.reload({ waitUntil: 'domcontentloaded' })
			await expect(page.locator('#mn-seat-assign-selected')).toBeHidden()
			await expect(page.locator('#mn-seat-batch-result')).toBeHidden()
		}
	} finally {
		releaseStateLock('instance-config')
	}
}

function vpNameFor(page) {
	const w = page.viewportSize()?.width ?? 0
	return MANIFEST.viewports.find((v) => v.width === w)?.name || `w${w}`
}

/** Non-dialog state drivers — run before the capture, keep the grow path. */
const STATE_DRIVERS = {
	'settings-license': {
		'seats': driveLicenseSeats,
	},
}

const DIALOG_DRIVERS = {
	'settings-transfer': {
		// Upload a real export → debounced preview → report dialog.
		'report-dialog': driveTransferReport,
		// Same flow plus confirm → async apply job opens the progress dialog.
		// The dialog closes + reloads when the job reports done, so the caller
		// captures immediately — the 350ms settle/height-grow would race it.
		'progress-dialog': async (page) => {
			await driveTransferReport(page)
			await page.locator('#mn-transfer-confirm').click()
			const progress = page.locator('#mn-transfer-progress[open]')
			await expect(progress).toBeVisible({ timeout: 15_000 })
			await assertTransferDialogGeometry(page, '#mn-transfer-progress[open]', 'progress')
		},
	},
}

function surfacePath(surface) {
	return surface.path
		.replace('{woId}', String(fixtures.woId))
		.replace('{customerId}', String(fixtures.customerId))
		.replace('{equipmentId}', String(fixtures.equipmentId))
}

function* matrixCells(theme) {
	for (const surface of MANIFEST.surfaces) {
		for (const state of surface.states) {
			for (const vp of MANIFEST.viewports) {
				if (theme === 'dark' && (!surface.dark || vp.name !== 'desktop' || state !== surface.states[0])) {
					continue
				}
				yield { surface, state, vp }
			}
		}
	}
}

function shotName(surface, state, vp, theme) {
	return `${MANIFEST.prefix}-${surface.id}-${state}-${vp.name}${theme === 'dark' ? '-dark' : ''}.png`
}

test.describe('SCREENSHOT_MATRIX capture', () => {
	test.describe.configure({ mode: 'serial' })
	test.setTimeout(30 * 60_000)

	test.beforeEach(async ({}, testInfo) => {
		// Cells drive their own viewports — one project run captures all widths.
		test.skip(testInfo.project.name !== 'chromium-1280', 'matrix capture runs once (chromium-1280)')
	})

	test.beforeAll(async ({}, testInfo) => {
		if (testInfo.project.name !== 'chromium-1280') {
			return
		}
		// Theme state is per-user server state on the shared dev instance —
		// hold the cross-worker mutex for the whole capture.
		await acquireThemeLock()
	})

	test.afterAll(async ({ browser }, testInfo) => {
		if (testInfo.project.name !== 'chromium-1280') {
			return
		}
		try {
			const ctx = await browser.newContext()
			const page = await ctx.newPage()
			const creds = primaryCreds()
			if (creds) {
				await login(page, creds)
				await resetUserTheme(page).catch(() => {})
				await cleanupFixtures(page)
				if (licenseSeededByMatrix) {
					await acquireStateLock('instance-config').catch(() => {})
					try {
						for (const uid of [SEAT_UID, SEAT_UID_EXTRA]) {
							const rm = await api(page, 'POST', `${API}/license/seats/remove`, { userId: uid })
								.catch(() => ({ status: 0, data: null }))
							if (![200, 204].includes(rm.status)) {
								console.warn(`[license-restore] seat remove ${uid} refused (${rm.status})`)
							}
						}
						seedLicenseViaCli('clear')
					} catch {
						/* best-effort licence restore */
					} finally {
						releaseStateLock('instance-config')
					}
				}
			}
			await ctx.close()
		} finally {
			releaseThemeLock()
			if (capturedFiles.length > 0) {
				mkdirSync(OUT, { recursive: true })
				writeFileSync(
					resolve(OUT, '_manifest-screenshot-matrix.json'),
					JSON.stringify(
						{
							app: 'maintenancecheck',
							lane: 'ds_chrome',
							generated_by: 'e2e/capture-screenshot-matrix.spec.js',
							files: capturedFiles,
						},
						null,
						2,
					),
				)
			}
		}
	})

	test('seeds fixtures', async ({ page }) => {
		const creds = primaryCreds()
		test.skip(!creds, 'Requires NC_ADMIN_* or NC_E2E_* creds (tests/e2e/.env)')
		await login(page, creds)
		await page.goto(APP, { waitUntil: 'domcontentloaded' })
		await expect(page.locator('#mn-main-content')).toBeVisible({ timeout: 30_000 })
		await seedFixtures(page)
		expect(fixtures.woId).toBeGreaterThan(0)
	})

	test('captures every manifest cell', async ({ page }) => {
		test.skip(!fixtures.woId, 'fixture seed failed')
		const creds = primaryCreds()
		await login(page, creds)
		mkdirSync(OUT, { recursive: true })
		const missing = []

		for (const theme of ['light', 'dark']) {
			if (theme === 'dark') {
				await page.goto(APP, { waitUntil: 'domcontentloaded' })
				await setUserTheme(page, 'dark')
			}
			for (const { surface, state, vp } of matrixCells(theme)) {
				await page.setViewportSize({ width: vp.width, height: vp.height })
				await page.goto(`${APP}${surfacePath(surface)}`, { waitUntil: 'domcontentloaded' })
				const ready = page.locator(READY[surface.id]).first()
				await expect(ready).toBeVisible({ timeout: 30_000 })
				// Async listings signal completion via aria-busy — never capture mid-fetch.
				await expect(page.locator('#app-content [aria-busy="true"]'))
					.toHaveCount(0, { timeout: 30_000 })
				if (state === 'empty') {
					await driveEmpty(page, surface)
				}
				const stateDriver = STATE_DRIVERS[surface.id]?.[state]
				if (stateDriver) {
					await stateDriver(page)
				}
				const dialogDriver = DIALOG_DRIVERS[surface.id]?.[state]
				if (dialogDriver) {
					await dialogDriver(page)
				}
				if (!dialogDriver) {
					await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
					await page.waitForTimeout(350)
					// #app-content scrolls internally — grow the viewport to the full
					// content height so the shot is not fold-clipped.
					const contentH = await page.evaluate(() =>
						(document.querySelector('#app-content') || document.documentElement).scrollHeight)
					const shotH = Math.min(Math.max(contentH + 60, vp.height), 8192)
					if (shotH !== vp.height) {
						await page.setViewportSize({ width: vp.width, height: shotH })
						await page.waitForTimeout(150)
					}
				}
				const file = join(OUT, shotName(surface, state, vp, theme))
				await page.screenshot({ path: file })
				capturedFiles.push(shotName(surface, state, vp, theme))
				// Trailing-edge accordion chevrons proof — one nav clip per run on
				// the license surface (post pack-convergence nav regression watch).
				if (surface.id === 'settings-license' && state === 'current' && vp.name === 'desktop' && theme === 'light') {
					const nav = page.locator('#app-navigation').first()
					if (await nav.isVisible().catch(() => false)) {
						const navName = `${MANIFEST.prefix}-nav-accordion-chevrons-desktop.png`
						await nav.screenshot({ path: join(OUT, navName) })
						capturedFiles.push(navName)
					}
				}
				// hidden_attr_display_override regression (r32): the seats state
				// also needs a dark-theme cell — the manifest dark pass only
				// covers states[0], so drive + capture it as an extra file.
				// The full page here is byte-identical to current-*-dark (the
				// licence persists from the light pass), so this clip targets
				// the seats card itself — distinct bytes, tighter proof.
				if (surface.id === 'settings-license' && state === 'current' && vp.name === 'desktop' && theme === 'dark') {
					await driveLicenseSeats(page)
					const darkSeatsName = `${MANIFEST.prefix}-${surface.id}-seats-desktop-dark.png`
					await page.locator('.mn-license-card:has(#mn-seat-list-body)')
						.screenshot({ path: join(OUT, darkSeatsName) })
					capturedFiles.push(darkSeatsName)
				}
				if (!existsSync(file)) {
					missing.push(file)
				}
			}
			if (theme === 'dark') {
				await page.goto(APP, { waitUntil: 'domcontentloaded' })
				await resetUserTheme(page)
			}
		}

		expect(missing, `matrix cells missing: ${missing.join(', ')}`).toEqual([])
	})
})
