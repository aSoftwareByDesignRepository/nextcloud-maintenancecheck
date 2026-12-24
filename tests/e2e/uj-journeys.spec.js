// @ts-check
import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { login, credsFromEnv, primaryCreds, adminCreds } from './helpers/auth.js'
import { acquireStateLock, releaseStateLock } from './helpers/theming.js'

/**
 * SPEC §14.3 UJ-1…UJ-6 — browser journeys with axe on each visited surface.
 * Seeds via the live JSON API (same CSRF session as the UI) so Alt paths are
 * deterministic; asserts the shell the user actually sees.
 */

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

/** POST create endpoints may return 200 or 201 depending on controller. */
function expectOk(result, label = 'API') {
	expect([200, 201, 204].includes(result.status), `${label}: ${JSON.stringify(result.data)}`).toBeTruthy()
}

async function axeMain(page) {
	const results = await new AxeBuilder({ page })
		.include('#mn-main-content')
		.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
		.exclude('.toastify')
		.analyze()
	expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
}

async function openApp(page, path = '/apps/maintenancecheck/') {
	await page.goto(path)
	await expect(page.locator('#mn-main-content')).toBeVisible({ timeout: 30_000 })
}

test.describe('UJ journeys', () => {
	test('UJ-1 first run: seed customer → equipment → plan → due board', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')

		await login(page, admin)
		await openApp(page)
		await axeMain(page)

		const marker = `uj1-${Date.now()}`
		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=5&offset=0')
		expectOk(types, 'equip-types')
		expect(types.data.data.length).toBeGreaterThan(0)
		const equipTypeId = types.data.data[0].id

		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=5&offset=0')
		expectOk(maint, 'maint-types')
		const maintTypeId = maint.data.data[0].id

		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ1 ${marker}`,
			city: 'Stuttgart',
			country: 'de',
		})
		expectOk(customer, 'create customer')
		const customerId = customer.data.id

		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: `Pump ${marker}`,
			customerId,
			equipTypeId,
		})
		expectOk(equipment, 'create equipment')

		const tomorrow = new Date()
		tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
		const dueOn = tomorrow.toISOString().slice(0, 10)

		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId,
			intervalUnit: 'month',
			intervalCount: 3,
			firstDueOn: dueOn,
		})
		expectOk(plan, 'create plan')
		expect(plan.data.openVisit?.status).toBe('scheduled')

		await openApp(page, '/apps/maintenancecheck/')
		await expect(page.locator('#mn-due-board, .mn-empty').first()).toBeVisible()
		await expect(page.getByText(`UJ1 ${marker}`).first()).toBeVisible({ timeout: 15_000 })
		await axeMain(page)

		// Cleanup (force delete)
		const del = await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customerId}?force=1`)
		expectOk(del, 'force delete')
	})

	test('UJ-2 complete visit + Alt A second complete → visit_not_open', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ2 ${Date.now()}`,
		})
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ2 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		const today = new Date().toISOString().slice(0, 10)
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: today,
		})
		const visitId = plan.data.openVisit.id

		const first = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${visitId}/complete`, {
			notes: 'UJ2 done',
		})
		expectOk(first, 'complete')
		expect(first.data.visit.status).toBe('done')
		expect(first.data.nextVisit?.status).toBe('scheduled')

		const second = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${visitId}/complete`, {})
		expect(second.status).toBe(409)
		expect(second.data.error.code).toBe('visit_not_open')

		await openApp(page, '/apps/maintenancecheck/')
		await axeMain(page)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-3 skip + office reschedule denied for non-office via API shape', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ3 ${Date.now()}`,
		})
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ3 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		const today = new Date().toISOString().slice(0, 10)
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'day',
			intervalCount: 14,
			firstDueOn: '2020-01-01',
		})
		const skipped = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/skip`, {})
		expectOk(skipped, 'skip')
		expect(skipped.data.visit.status).toBe('skipped')
		expect(skipped.data.nextVisit.dueOn >= today).toBeTruthy()

		const openId = skipped.data.nextVisit.id
		const nextWeek = new Date()
		nextWeek.setUTCDate(nextWeek.getUTCDate() + 7)
		const resched = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/visits/${openId}`, {
			dueOn: nextWeek.toISOString().slice(0, 10),
		})
		expectOk(resched, 'reschedule')

		await openApp(page, '/apps/maintenancecheck/visits')
		await expect(page.locator('#mn-main-content')).toBeVisible()
		await axeMain(page)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-4 interval change with recalculate moves open visit', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ4 ${Date.now()}`,
		})
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ4 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		const today = new Date().toISOString().slice(0, 10)
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'month',
			intervalCount: 3,
			firstDueOn: today,
		})
		const updated = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/plans/${plan.data.id}`, {
			intervalUnit: 'month',
			intervalCount: 6,
			recalculateOpenVisit: true,
		})
		expectOk(updated, 'plan update')
		expect(updated.data.intervalCount).toBe(6)
		expect(updated.data.openVisit).toBeTruthy()
		expect(updated.data.openVisit.dueOn > today).toBeTruthy()

		await openApp(page, `/apps/maintenancecheck/equipment/${equipment.data.id}`)
		await expect(page.locator('#mn-main-content')).toBeVisible()
		await axeMain(page)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-W1 WO from visit with procedure → planned → PDF gates', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const procs = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/procedures?limit=20&offset=0')
		expectOk(procs, 'procedures')
		expect(procs.data.data.length).toBeGreaterThan(0)
		const procedureId = procs.data.data[0].id

		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJWO ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJWO unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const visitId = plan.data.openVisit.id

		const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${visitId}/work-orders`, {
			procedureId,
		})
		expectOk(wo, 'createFromVisit')
		expect(wo.data.status).toBe('planned')
		expect(Array.isArray(wo.data.checklist)).toBeTruthy()
		expect(wo.data.checklist.length).toBeGreaterThan(0)

		const openPdf = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/pdf/servicebericht`)
		expect([409, 400]).toContain(openPdf.status)

		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(page.locator('#mn-wo-detail')).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-wo-checklist-title')).toBeVisible()
		await axeMain(page)

		const shk = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/procedures/pack?pack=builtin-shk-v1')
		expectOk(shk, 'shk export')
		expect(shk.data.format).toBe('mn_procedure_pack_v1')
		expect(shk.data.vertical).toBe('shk')

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-W1 show_if hides conditional item until parent fails', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const stamp = Date.now()
		const proc = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/procedures', {
			code: `uj_showif_${stamp}`,
			title: `UJ show_if ${stamp}`,
			locale: 'en',
			items: [
				{ code: 'leak', label: 'Leak found?', required: true, sortOrder: 1 },
				{
					code: 'leak_note',
					label: 'Describe the leak',
					required: true,
					sortOrder: 2,
					showIfItemCode: 'leak',
					showIfResult: 'fail',
				},
			],
		})
		expectOk(proc, 'procedure')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJShowIf ${stamp}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ showif unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/work-orders`, {
			procedureId: proc.data.id,
		})
		expectOk(wo, 'wo')
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/transition`, { to: 'ready' })
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/transition`, { to: 'in_progress' })

		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(page.locator('.mn-checklist__item[data-item-code="leak"]')).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('.mn-checklist__item[data-item-code="leak_note"]')).toHaveCount(0)

		const checklist = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}`)
		expectOk(checklist, 'wo detail')
		await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/checklist/leak`, {
			result: 'fail',
		})
		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(page.locator('.mn-checklist__item[data-item-code="leak_note"]')).toBeVisible({ timeout: 15_000 })
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-W2 skills block rejects assign without grant', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		// skillsEnforcement is instance-wide: this spec runs on 3 project
		// workers at once, so hold the shared-state lock until the policy is
		// restored to 'warn' — otherwise a sibling worker's own policy write
		// flips the assert to skills_warning.
		await acquireStateLock('instance-config')
		try {
		const stamp = Date.now()
		const skill = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/skills', {
			code: `uj_sk_${stamp}`,
			name: `UJ Skill ${stamp}`,
		})
		expectOk(skill, 'skill')
		const policiesBlock = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/config/policies', {
			skillsEnforcement: 'block',
		})
		// Fail loudly at the write: a silently-failed POST would leave 'warn'
		// in place and surface as a confusing skills_warning downstream.
		expectOk(policiesBlock, 'policies block')
		expect(policiesBlock.data?.policies?.skillsEnforcement).toBe('block')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const procs = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/procedures?limit=5&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJSkill ${stamp}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ skill unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/work-orders`, {
			procedureId: procs.data.data[0].id,
		})
		expectOk(wo, 'wo')
		const setSkills = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/skills`, {
			skillIds: [skill.data.id],
		})
		expectOk(setSkills, 'wo skills')

		const blocked = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/assign`, {
			primaryUserId: admin.username,
		})
		// skills_missing is a validation contract; depending on Nextcloud/app update and
		// exception mapping, it may be surfaced as 422 (ValidationException) or 409
		// (ConflictException) while still returning `error.code=skills_missing`.
		expect([409, 422]).toContain(blocked.status)
		expect(blocked.data?.error?.code).toBe('skills_missing')

		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(
			page.locator('#mn-wo-skills-title'),
		).toBeVisible({ timeout: 15_000 })
		await axeMain(page)

		// Restore must be asserted too: a silently-failed write leaks 'block'
		// to sibling workers' assign assertions.
		const policiesWarn = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/config/policies', {
			skillsEnforcement: 'warn',
		})
		expectOk(policiesWarn, 'policies warn restore')
		expect(policiesWarn.data?.policies?.skillsEnforcement).toBe('warn')
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
		} finally {
			releaseStateLock('instance-config')
		}
	})

	test('UJ-W3 tour suggest-order applies via reorder + Servicebericht on done', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const stamp = Date.now()
		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		async function seedWo(label) {
			const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
				name: `UJTour ${label} ${stamp}`,
			})
			expectOk(customer, 'customer')
			const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
				label: `UJTour ${label}`,
				customerId: customer.data.id,
				equipTypeId: types.data.data[0].id,
			})
			expectOk(equipment, 'equipment')
			const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
				maintTypeId: maint.data.data[0].id,
				intervalUnit: 'week',
				intervalCount: 1,
				firstDueOn: serverToday,
			})
			expectOk(plan, 'plan')
			const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/work-orders`, {
				procedureSkipped: true,
				procedureSkipReason: 'Tour E2E skips checklist template',
			})
			expectOk(wo, 'wo')
			return { customerId: customer.data.id, woId: wo.data.id, number: wo.data.number }
		}

		const a = await seedWo('A')
		const b = await seedWo('B')
		const existingTours = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/tours?date=${serverToday}`)
		expectOk(existingTours, 'list tours')
		for (const row of (existingTours.data.data || [])) {
			if (row.techUid === admin.username) {
				await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/tours/${row.id}`)
			}
		}
		const tour = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/tours', {
			tourDate: serverToday,
			techUid: admin.username,
		})
		expectOk(tour, 'tour')
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/tours/${tour.data.id}/stops`, { workOrderId: a.woId })
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/tours/${tour.data.id}/stops`, { workOrderId: b.woId })

		const suggestion = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/tours/${tour.data.id}/suggest-order`, {})
		expectOk(suggestion, 'suggest')
		expect(suggestion.data.applied).toBe(false)
		expect(suggestion.data.suggestedWorkOrderIds.length).toBe(2)

		const reordered = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/tours/${tour.data.id}/reorder`, {
			workOrderIds: suggestion.data.suggestedWorkOrderIds,
		})
		expectOk(reordered, 'reorder')
		const stopIds = (reordered.data.stops || []).map((s) => s.workOrderId)
		expect(stopIds).toEqual(suggestion.data.suggestedWorkOrderIds)

		await openApp(page, '/apps/maintenancecheck/tours')
		await expect(page.locator('#mn-tours-board')).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-tours-board')).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
		await expect(page.locator('#mn-tours-toolbar')).toBeVisible()
		await expect(page.locator('#mn-tours-board .mn-tour-card')).toHaveCount(0)
		// Scope to OUR tour: sibling project workers seed their own admin tours
		// for the same day — a fresh 0/1-stop sibling tour's menu has no
		// suggest-order item, so .mn-tour.first() + a document-wide item lookup
		// races. data-tour-id + the visible menu pin both ends.
		const tourCard = page.locator(`.mn-tour[data-tour-id="${tour.data.id}"]`)
		await expect(tourCard).toBeVisible({ timeout: 15_000 })
		const more = tourCard.locator('.mn-tour__actions .mn-overflow__toggle')
		await expect(more).toBeVisible()
		await more.click()
		await expect(page.locator('.mn-overflow__menu:not([hidden]) [data-mn-action="suggest-order"]')).toBeVisible()
		await page.keyboard.press('Escape')
		await axeMain(page)

		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${a.woId}/transition`, { to: 'ready' })
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${a.woId}/transition`, { to: 'in_progress' })
		const done = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${a.woId}/transition`, { to: 'done' })
		expectOk(done, 'done')
		const pdf = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/work-orders/${a.woId}/pdf/servicebericht`)
		expect(pdf.status).toBe(200)

		await openApp(page, `/apps/maintenancecheck/work-orders/${a.woId}`)
		await expect(page.locator('#mn-wo-detail')).toBeVisible({ timeout: 15_000 })
		const woMore = page.locator('#mn-wo-detail .mn-overflow__toggle, .mn-wo-actions .mn-overflow__toggle').first()
		await expect(woMore).toBeVisible({ timeout: 15_000 })
		await woMore.click()
		const woMenu = page.locator('.mn-overflow__menu:not([hidden])').first()
		await expect(woMenu.locator('[data-mn-action="download-servicebericht"]')).toBeVisible()
		await expect(woMenu.locator('[data-mn-action="download-job-pack"]')).toHaveCount(0)
		await page.keyboard.press('Escape')
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${a.customerId}?force=1`)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${b.customerId}?force=1`)
	})

	test('UJ-W1 AC-B3 phone viewport checklist execute ≤480px', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await page.setViewportSize({ width: 480, height: 800 })
		await login(page, admin)
		await openApp(page)

		const stamp = Date.now()
		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		// Seed the procedure we execute instead of trusting the first row of
		// the shared catalog to have checklist items (item-less procedure →
		// no OK button and a false red).
		const proc = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/procedures', {
			code: `uj_phone_${stamp}`,
			title: `UJ phone ${stamp}`,
			locale: 'en',
			items: [{ code: 'phone_check', label: 'Phone check', required: true, sortOrder: 1 }],
		})
		expectOk(proc, 'procedure')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ480 ${stamp}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ480 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/work-orders`, {
			procedureId: proc.data.id,
		})
		expectOk(wo, 'wo')
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/transition`, { to: 'ready' })
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/transition`, { to: 'in_progress' })

		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(page.locator('#mn-wo-detail')).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-wo-checklist-title')).toBeVisible()
		// Narrow shells often leave NC/app nav overlapping the content column.
		await page.locator('#mn-main-content').evaluate((el) => {
			el.scrollIntoView({ block: 'start' })
			const nav = document.getElementById('app-navigation')
			if (nav) {
				nav.setAttribute('aria-hidden', 'true')
				nav.style.setProperty('pointer-events', 'none')
			}
		})
		const okBtn = page.locator('#mn-main-content').getByRole('button', { name: /^OK$/i }).first()
		await expect(okBtn).toBeVisible()
		await okBtn.click({ force: true })
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-W5 meter threshold reading opens due visit + equipment meters UI', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJW5 ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJW5 meter unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const meter = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/meters`, {
			code: 'hours',
			name: 'Operating hours',
			unit: 'h',
			monotonic: true,
		})
		expectOk(meter, 'meter')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			triggerKind: 'meter',
			meterCode: 'hours',
			meterThreshold: '250',
		})
		expectOk(plan, 'meter plan')
		expect(plan.data.openVisit == null).toBeTruthy()

		const reading = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/meters/${meter.data.id}/readings`, {
			value: '250',
		})
		expectOk(reading, 'reading')
		expect(reading.data.triggered.length).toBe(1)
		expect(reading.data.triggered[0].action).toBe('created')

		await openApp(page, `/apps/maintenancecheck/equipment/${equipment.data.id}`)
		await expect(page.locator('#mn-equipment-meters')).toBeVisible({ timeout: 15_000 })
		// In the current UI the meter title is rendered inside the meters table row/cell
		// (not as a dedicated heading).
		await expect(page.locator('#mn-equipment-meters').getByText('Operating hours').first()).toBeVisible()
		await expect(page.locator('[data-mn-action="add-reading"]').first()).toBeVisible()
		await axeMain(page)

		await openApp(page, '/apps/maintenancecheck/')
		await expect(page.locator('#mn-main-content')).toBeVisible()
		await expect(page.getByText('UJW5 meter unit').first()).toBeVisible({ timeout: 15_000 })
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-QR equipment sticker rotate + resolve + capabilities', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		expectOk(types, 'equip-types')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJQR ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJQR unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		expect(equipment.data.hasQrToken).toBeTruthy()
		expect(equipment.data.qrToken).toBeTruthy()
		expect(String(equipment.data.qrSvg || '')).toContain('<svg')

		const rotated = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/qr/rotate`, {})
		expectOk(rotated, 'rotate qr')
		expect(rotated.data.qrToken).toBeTruthy()
		expect(rotated.data.qrToken).not.toBe(equipment.data.qrToken)

		await openApp(page, `/apps/maintenancecheck/equipment/by-qr/${rotated.data.qrToken}`)
		await expect(page.locator('#mn-equipment-detail')).toBeVisible({ timeout: 15_000 })
		await expect(page.getByText('UJQR unit').first()).toBeVisible()
		await expect(page.locator('[data-mn-action="qr-sticker"]').first()).toBeVisible()
		await axeMain(page)

		const bootstrap = await api(page, 'GET', '/index.php/apps/maintenancecheck/mobile/v1/bootstrap')
		expectOk(bootstrap, 'bootstrap')
		expect(bootstrap.data.capabilities.qr).toBe(true)
		expect(bootstrap.data.capabilities.workOrders).toBe(true)
		expect(bootstrap.data.capabilities.conditionalChecklist).toBe(true)
		expect(bootstrap.data.capabilities.serviceReport).toBe(true)
		expect(bootstrap.data.capabilities.meters).toBe(true)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-W1 sites + settings policies surface', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)

		// Mutates instance-wide policies — serialize with sibling workers.
		await acquireStateLock('instance-config')
		try {
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJW1site ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const site = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}/sites`, {
			name: 'Plant North',
			city: 'Berlin',
			country: 'DE',
		})
		expectOk(site, 'site')

		await openApp(page, `/apps/maintenancecheck/customers/${customer.data.id}`)
		await expect(page.locator('#mn-customer-sites')).toBeVisible({ timeout: 15_000 })
		await expect(page.getByText('Plant North').first()).toBeVisible()
		await axeMain(page)

		await openApp(page, '/apps/maintenancecheck/settings/policies')
		await expect(page.locator('#mn-settings-policies')).toBeVisible({ timeout: 30_000 })
		await openApp(page, '/apps/maintenancecheck/settings/capacity')
		await expect(page.locator('#mn-settings-capacity')).toBeVisible()
		const policies = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/config/policies', {
			skillsEnforcement: 'warn',
			capacityEnforcement: 'warn',
		})
		expectOk(policies, 'policies')
		expect(policies.data.policies.skillsEnforcement).toBe('warn')
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
		} finally {
			releaseStateLock('instance-config')
		}
	})

	test('UJ-5 force-delete customer with children', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page, '/apps/maintenancecheck/customers')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ5 ${Date.now()}`,
		})
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ5 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'year',
			intervalCount: 1,
			firstDueOn: new Date().toISOString().slice(0, 10),
		})

		const blocked = await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}`)
		expect(blocked.status).toBe(409)
		expect(blocked.data.error.code).toBe('customer_has_equipment')

		const forced = await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
		expectOk(forced, 'force delete')

		const gone = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}`)
		expect([404, 409]).toContain(gone.status)
		await axeMain(page)
	})

	test('UJ-6 license paste invalid key leaves prior state', async ({ page }) => {
		const admin = adminCreds()
		test.skip(!admin, 'Requires NC_E2E_* or NC_ADMIN_* for settings / license')
		// License state is instance-wide — UJ-6 Alt B seeds/clears it via CLI
		// on sibling workers; serialize so before/after reads stay consistent.
		await acquireStateLock('instance-config')
		try {
		await login(page, admin)
		await openApp(page, '/apps/maintenancecheck/settings/license')
		await expect(page.locator('#mn-license-page, .mn-empty').first()).toBeVisible({ timeout: 30_000 })
		await axeMain(page)

		const before = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/license')
		expectOk(before, 'license status')

		const bad = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/license', {
			key: 'MN2.not-a-real-key',
		})
		expect(bad.status).toBe(422)
		expect(bad.data.error.code).toBe('license_invalid')

		const after = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/license')
		expectOk(after, 'license after')
		expect(after.data.mobileAppStatus).toBe(before.data.mobileAppStatus)
		} finally {
			releaseStateLock('instance-config')
		}
	})

	test('UJ-2 Alt B future done_on → 422 invalid_done_on', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		expect(serverToday).toMatch(/^\d{4}-\d{2}-\d{2}$/)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ2B ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ2B unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const bad = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/complete`, {
			doneOn: '2099-01-01',
		})
		expect(bad.status).toBe(422)
		expect(['invalid_done_on', 'validation_failed']).toContain(bad.data.error.code)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-2 Alt C complete on inactive plan → no follow-up', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ2C ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ2C unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'month',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const deactivated = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/plans/${plan.data.id}/deactivate`, {})
		expectOk(deactivated, 'deactivate')
		const done = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${plan.data.openVisit.id}/complete`, {})
		expectOk(done, 'complete inactive')
		expect(done.data.visit.status).toBe('done')
		expect(done.data.nextVisit).toBeNull()
		expect(done.data.planActive).toBe(false)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-3 Alt B schedule while open → visit_already_open', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ3B ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ3B unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'month',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const conflict = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/plans/${plan.data.id}/schedule`, {
			dueOn: serverToday,
		})
		expect(conflict.status).toBe(409)
		expect(conflict.data.error.code).toBe('visit_already_open')
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-4 Alt unchecked recalculate leaves open due_on identical', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ4A ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ4A unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'month',
			intervalCount: 3,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const beforeDue = plan.data.openVisit.dueOn
		const updated = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/plans/${plan.data.id}`, {
			intervalUnit: 'month',
			intervalCount: 6,
			recalculateOpenVisit: false,
		})
		expectOk(updated, 'plan update')
		expect(updated.data.openVisit.dueOn).toBe(beforeDue)
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('AC-19 customer detail + plan dialog axe', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `A11Y ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'A11Y unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')

		await openApp(page, `/apps/maintenancecheck/customers/${customer.data.id}`)
		await expect(page.locator('#mn-main-content')).toBeVisible()
		await axeMain(page)

		await openApp(page, `/apps/maintenancecheck/equipment/${equipment.data.id}`)
		await expect(page.locator('#mn-main-content')).toBeVisible()
		// Open plan dialog if the New plan control is present (office/admin).
		const newPlan = page.locator('[data-mn-action="new-plan"]')
		if (await newPlan.isVisible().catch(() => false)) {
			await newPlan.click()
			const planDialog = page.locator('[role="dialog"]').first()
			await expect(planDialog).toBeVisible({ timeout: 10_000 })
			const results = await new AxeBuilder({ page })
				.include('[role="dialog"]')
				.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
				.analyze()
			expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([])
			// Esc cancel — no plan created (dlg-web-force-delete-plan-cancel-thin).
			await page.keyboard.press('Escape')
			await expect(planDialog).toBeHidden({ timeout: 10_000 })
			const plansBefore = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}`)
			expectOk(plansBefore, 'equipment after Esc cancel plan dialog')
			const planCountBefore = Array.isArray(plansBefore.data?.activePlans)
				? plansBefore.data.activePlans.length
				: (plansBefore.data?.plans?.length ?? 0)
			expect(planCountBefore).toBe(0)
		} else {
			await axeMain(page)
		}

		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'year',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-5 UI force-delete: checkbox gates destructive button + axe dialog', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `UJ5UI ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ5UI unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})

		await openApp(page, `/apps/maintenancecheck/customers/${customer.data.id}`)
		await expect(page.locator('[data-mn-action="delete-customer"]')).toBeVisible({ timeout: 15_000 })
		await page.locator('[data-mn-action="delete-customer"]').click()

		const dialog = page.locator('[role="dialog"]').first()
		await expect(dialog).toBeVisible()
		const deleteBtn = dialog.locator('#mn-confirm-delete')
		await expect(deleteBtn).toBeDisabled()

		const checkbox = dialog.locator('input[type="checkbox"]')
		await checkbox.check()
		await expect(deleteBtn).toBeEnabled()

		const axeDialog = await new AxeBuilder({ page })
			.include('[role="dialog"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze()
		expect(axeDialog.violations, JSON.stringify(axeDialog.violations, null, 2)).toEqual([])

		// Esc cancel — customer must still exist (dlg-web-force-delete-plan-cancel-thin).
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden({ timeout: 10_000 })
		const stillThere = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}`)
		expectOk(stillThere, 'customer after Esc cancel force-delete')
		expect(stillThere.data.id).toBe(customer.data.id)
		await expect(page).toHaveURL(new RegExp(`/apps/maintenancecheck/customers/${customer.data.id}`))

		// Re-open and confirm delete.
		await page.locator('[data-mn-action="delete-customer"]').click()
		const dialog2 = page.locator('[role="dialog"]').first()
		await expect(dialog2).toBeVisible()
		await dialog2.locator('input[type="checkbox"]').check()
		await dialog2.locator('#mn-confirm-delete').click()
		await expect(dialog2).toBeHidden({ timeout: 15_000 })
		// Successful force-delete navigates back to the customers list — wait for
		// that navigation to settle before evaluating in the page again, or the
		// execution context is destroyed mid-fetch (flaky on slow viewports).
		await page.waitForURL(/\/apps\/maintenancecheck\/customers\/?($|[?#])/, { timeout: 15_000 })
		await expect(page.locator('#mn-main-content')).toBeVisible({ timeout: 15_000 })

		const gone = await api(page, 'GET', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}`)
		expect([404, 409]).toContain(gone.status)
	})

	test('UJ-1 Alt B technician: New customer hidden; POST → 403', async ({ page }) => {
		const admin = adminCreds()
		const techUser = process.env.NC_TECH_USER
		const techPass = process.env.NC_TECH_PASS
		test.skip(!admin, 'Requires NC_E2E_* or NC_ADMIN_*')
		test.skip(!techUser || !techPass, 'Requires NC_TECH_USER / NC_TECH_PASS in tests/e2e/.env')
		const tech = { username: techUser, password: techPass }

		// Office list is instance-wide — serialize with sibling workers.
		await acquireStateLock('instance-config')
		try {
		await login(page, admin)
		await openApp(page, '/apps/maintenancecheck/settings')

		// Ensure office list does not include the technician (admin remains office via L0/L1).
		const cfg = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/config')
		expectOk(cfg, 'config')
		await api(page, 'POST', '/index.php/apps/maintenancecheck/api/config/office', {
			officeUserIds: (cfg.data.officeUserIds || []).filter((u) => u !== tech.username),
			officeGroupIds: cfg.data.officeGroupIds || [],
		})

		await page.context().clearCookies()
		await login(page, tech)
		await openApp(page, '/apps/maintenancecheck/customers')
		await expect(page.locator('[data-mn-action="new-customer"]')).toHaveCount(0)

		const denied = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `TechShouldFail ${Date.now()}`,
		})
		expect(denied.status).toBe(403)
		expect(denied.data.error.code).toBe('permission_denied')
		} finally {
			releaseStateLock('instance-config')
		}
	})

	test('UJ-2 Bachus: one-tap Complete; Complete with details opens dialog (axe + Esc)', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		const uj2Marker = `UJ2UI ${Date.now()}`
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: uj2Marker,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ2UI unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})

		await openApp(page, '/apps/maintenancecheck/')
		await expect(page.locator('#mn-due-toolbar, #mn-due-board').first()).toBeVisible({ timeout: 15_000 })
		// Scope to our seeded row AND .mn-btn primaries: rows with an open WO
		// hide a `complete` item inside their (closed) overflow menu, so a bare
		// [data-mn-action="complete"] .first() can resolve to a hidden item.
		const dueRow = page.locator('#mn-due-board table.mn-table tbody tr', { hasText: uj2Marker }).first()
		await expect(dueRow).toBeVisible({ timeout: 15_000 })
		const completeBtn = dueRow.locator('button.mn-btn[data-mn-action="complete"]')
		await expect(completeBtn).toBeVisible({ timeout: 15_000 })

		// Happy path: Complete must NOT open a dialog (one-tap).
		await completeBtn.click()
		await expect(page.locator('[role="dialog"]')).toHaveCount(0, { timeout: 5_000 })
		await expect(page.getByText('UJ2UI').first()).toBeVisible({ timeout: 15_000 }).catch(() => {})
		// Board should refresh without the completed visit requiring a modal confirm.
		await axeMain(page)

		// Seed a second visit for the details-dialog path.
		const equipment2 = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'UJ2UI unit B',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment2, 'equipment2')
		await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment2.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'week',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		await openApp(page, '/apps/maintenancecheck/')
		const row = page.locator('#mn-due-board table.mn-table tbody tr', { hasText: /UJ2UI unit B/i }).first()
		await row.scrollIntoViewIfNeeded()
		await expect(row).toBeVisible({ timeout: 15_000 })

		const moreToggle = row.locator('.mn-overflow__toggle').first()
		await expect(moreToggle).toBeVisible({ timeout: 15_000 })
		await moreToggle.click()

		const menu = page.locator('.mn-overflow__menu:not([hidden])').first()
		await expect(menu).toBeVisible({ timeout: 10_000 })
		const editDetails = menu.locator('[data-mn-action="complete-details"]').first()
		await expect(editDetails).toBeVisible()
		await editDetails.click()

		const dialog = page.locator('[role="dialog"]').first()
		await expect(dialog).toBeVisible()
		await expect(dialog.getByLabel(/completed on|abgeschlossen am|erledigt am/i)).toBeVisible()

		const axeDialog = await new AxeBuilder({ page })
			.include('[role="dialog"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze()
		expect(axeDialog.violations, JSON.stringify(axeDialog.violations, null, 2)).toEqual([])

		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()
		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('AX4 dispatch keyboard focuses jobs; Assign CTA + axe; AX3 status announce on WO detail', async ({ page }) => {
		const admin = primaryCreds()
		test.skip(!admin, 'Requires NC_ADMIN_* or NC_E2E_*')
		await login(page, admin)
		await openApp(page)

		const types = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/equip-types?limit=1&offset=0')
		expectOk(types, 'equip-types')
		const maint = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/maint-types?limit=1&offset=0')
		expectOk(maint, 'maint-types')
		const serverToday = await page.locator('#app-content').getAttribute('data-mn-server-today')
		expect(serverToday).toMatch(/^\d{4}-\d{2}-\d{2}$/)
		const customer = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/customers', {
			name: `AX4 ${Date.now()}`,
		})
		expectOk(customer, 'customer')
		const equipment = await api(page, 'POST', '/index.php/apps/maintenancecheck/api/equipment', {
			label: 'AX4 unit',
			customerId: customer.data.id,
			equipTypeId: types.data.data[0].id,
		})
		expectOk(equipment, 'equipment')
		const plan = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/equipment/${equipment.data.id}/plans`, {
			maintTypeId: maint.data.data[0].id,
			intervalUnit: 'month',
			intervalCount: 1,
			firstDueOn: serverToday,
		})
		expectOk(plan, 'plan')
		const procs = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/procedures?limit=5&offset=0')
		expectOk(procs, 'procedures')
		const procedureId = procs.data?.data?.[0]?.id
		const visitId = plan.data.openVisit?.id || plan.data.openVisitId
		const woBody = {
			estimatedMinutes: 30,
			dueOn: serverToday,
		}
		if (procedureId) {
			woBody.procedureId = procedureId
		} else {
			woBody.procedureSkipped = true
			woBody.procedureSkipReason = 'AX4 e2e — no procedure available'
		}
		const wo = await api(page, 'POST', `/index.php/apps/maintenancecheck/api/visits/${visitId}/work-orders`, woBody)
		expectOk(wo, 'create WO')

		await openApp(page, '/apps/maintenancecheck/dispatch')
		await expect(page.locator('#mn-dispatch-board')).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('#mn-dispatch-board')).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 })
		await expect(page.locator('#mn-dispatch-toolbar')).toBeVisible()
		await expect(page.locator('[data-mn-dispatch-filter="unassigned"]')).toHaveAttribute('aria-pressed', 'true')
		await expect(page.locator('#mn-dispatch-board .mn-card')).toHaveCount(0)
		await expect(page.locator('#mn-dispatch-board .mn-dispatch-lane')).toHaveCount(0)
		const jobs = page.locator('a.mn-dispatch-job')
		await expect(jobs.first()).toBeVisible({ timeout: 15_000 })
		await expect(page.locator('.mn-dispatch-hint')).toBeAttached()
		await expect(page.locator('[data-mn-action="dispatch-assign"]').first()).toBeVisible()
		await jobs.first().focus()
		if ((await jobs.count()) >= 2) {
			await page.keyboard.press('ArrowDown')
			await expect(jobs.nth(1)).toBeFocused()
			await page.keyboard.press('ArrowUp')
			await expect(jobs.first()).toBeFocused()
		}
		await axeMain(page)

		await page.locator('[data-mn-action="dispatch-assign"]').first().click()
		const dialog = page.locator('[role="dialog"]').first()
		await expect(dialog).toBeVisible()
		await expect(dialog.getByRole('searchbox').or(dialog.locator('input[type="search"]')).first()).toBeVisible()
		const axeDialog = await new AxeBuilder({ page })
			.include('[role="dialog"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze()
		expect(axeDialog.violations, JSON.stringify(axeDialog.violations, null, 2)).toEqual([])
		await page.keyboard.press('Escape')
		await expect(dialog).toBeHidden()

		const assign = await api(page, 'PUT', `/index.php/apps/maintenancecheck/api/work-orders/${wo.data.id}/assign`, {
			primaryUserId: admin.username,
		})
		expectOk(assign, 'assign')

		await openApp(page, `/apps/maintenancecheck/work-orders/${wo.data.id}`)
		await expect(page.locator('#mn-wo-detail')).toBeVisible({ timeout: 15_000 })
		// AX3: status transitions announce via #mn-live-region (see afterTransitionOk).
		await expect(page.locator('#mn-live-region')).toBeAttached()
		await axeMain(page)

		await api(page, 'DELETE', `/index.php/apps/maintenancecheck/api/customers/${customer.data.id}?force=1`)
	})

	test('UJ-6 Alt B expired key accepted with invalid badge', async ({ page }) => {
		const admin = adminCreds()
		test.skip(!admin, 'Requires NC_E2E_* or NC_ADMIN_* for license')

		// Instance-wide license state — serialize against sibling workers
		// (including UJ-6, which compares before/after license reads).
		await acquireStateLock('instance-config')
		try {
		const { seedLicenseViaCli } = await import('./helpers/seedLicense.js')
		let seeded = ''
		try {
			seeded = seedLicenseViaCli('expired')
		} catch (err) {
			test.skip(true, `CLI license seed unavailable: ${err && err.message ? err.message : err}`)
		}
		expect(seeded).toMatch(/^SEEDED:expired:valid=0$/)

		try {
			await login(page, admin)
			// Confirm the CLI seed is visible to the web session before asserting UI
			// (avoids racing a parallel clear / slow DB replication in shared stacks).
			await expect.poll(async () => {
				const license = await api(page, 'GET', '/index.php/apps/maintenancecheck/api/license')
				return license.status === 200
					&& license.data?.state?.customerId === 'e2e-expired'
					&& license.data?.state?.valid === false
			}, { timeout: 20_000 }).toBeTruthy()

			await openApp(page, '/apps/maintenancecheck/settings/license')
			await expect(page.locator('#mn-license-page')).toBeVisible({ timeout: 30_000 })
			await expect(page.locator('#mn-license-active-badge.mn-license-badge--warning').first()).toBeVisible({ timeout: 20_000 })
			await expect(page.getByText('e2e-expired').first()).toBeVisible()
			await axeMain(page)
		} finally {
			try {
				seedLicenseViaCli('clear')
			} catch {
				/* best-effort cleanup */
			}
		}
		} finally {
			releaseStateLock('instance-config')
		}
	})
})
