// @ts-check
/**
 * Deterministic SQL backstop for e2e teardown — API-first cleanup can be
 * legitimately refused (locks, CAS, guard rails); a swallowed refusal leaks
 * live fixture rows into sibling specs. The backstop is unconditional and
 * marker-scoped: it only touches rows carrying the spec's own name stamp,
 * so parallel workers cannot delete each other's mid-test fixtures.
 */
import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const nextcloudRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

/** @param {string} sql */
export function dbExec(sql) {
	try {
		// Read the DB root password from the mariadb container environment
		// instead of pinning one instance's password here (a stale hardcoded
		// value silently turned every backstop cleanup into a no-op).
		return execFileSync('docker', [
			'compose', 'exec', '-T', 'mariadb', 'bash', '-lc',
			'mariadb -u root -p"$MYSQL_ROOT_PASSWORD" nextcloud',
		], { cwd: nextcloudRoot, encoding: 'utf8', timeout: 60_000, input: sql })
	} catch { /* best-effort — backstop only */ }
	return ''
}

/** @param {number|string} id */
const num = (id) => Number(id) || 0

/**
 * Customer/equipment fixture graph by marker — every child that hangs off
 * the two parents, removed children-first: work orders pinned to fixture
 * customers/equipment (with their subtrees), visits (via equipment,
 * customer or plan), inspection obligations, plans, then the parents.
 * @param {string} marker e.g. 'dlg-inv-1732…'
 */
export function dbCleanupEquipmentGraph(marker) {
	const like = `%${marker}%`
	const woMatch = `(w.customer_id IN (SELECT id FROM oc_mn_customers WHERE name LIKE '${like}') OR w.equipment_id IN (SELECT id FROM oc_mn_equipment WHERE label LIKE '${like}'))`
	dbExec(`DELETE s FROM oc_mn_tour_stops s INNER JOIN oc_mn_work_orders w ON s.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE l FROM oc_mn_wo_kit_lines l INNER JOIN oc_mn_wo_kits k ON l.wo_kit_id = k.id INNER JOIN oc_mn_work_orders w ON k.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE k FROM oc_mn_wo_kits k INNER JOIN oc_mn_work_orders w ON k.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE s FROM oc_mn_wo_skills s INNER JOIN oc_mn_work_orders w ON s.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE c FROM oc_mn_wo_checklist c INNER JOIN oc_mn_work_orders w ON c.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE p FROM oc_mn_wo_photos p INNER JOIN oc_mn_work_orders w ON p.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE g FROM oc_mn_wo_signatures g INNER JOIN oc_mn_work_orders w ON g.work_order_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE d FROM oc_mn_inspection_defects d INNER JOIN oc_mn_work_orders w ON d.wo_id = w.id WHERE ${woMatch}`)
	dbExec(`DELETE w FROM oc_mn_work_orders w WHERE ${woMatch}`)
	dbExec(`DELETE v FROM oc_mn_visits v INNER JOIN oc_mn_equipment e ON v.equipment_id = e.id WHERE e.label LIKE '${like}'`)
	dbExec(`DELETE v FROM oc_mn_visits v INNER JOIN oc_mn_customers c ON v.customer_id = c.id WHERE c.name LIKE '${like}'`)
	dbExec(`DELETE v FROM oc_mn_visits v INNER JOIN oc_mn_plans p ON v.plan_id = p.id INNER JOIN oc_mn_equipment e ON p.equipment_id = e.id WHERE e.label LIKE '${like}'`)
	dbExec(`DELETE o FROM oc_mn_inspection_obligations o INNER JOIN oc_mn_equipment e ON o.equipment_id = e.id WHERE e.label LIKE '${like}'`)
	dbExec(`DELETE p FROM oc_mn_plans p INNER JOIN oc_mn_equipment e ON p.equipment_id = e.id WHERE e.label LIKE '${like}'`)
	dbExec(`DELETE FROM oc_mn_equipment WHERE label LIKE '${like}'`)
	dbExec(`DELETE FROM oc_mn_customers WHERE name LIKE '${like}'`)
}

/**
 * Remove the open-dialogs-inventory fixture graph for one marker stamp.
 * Fixture names all embed `DlgInv <marker>` / 'Unit <marker>'; the tour has
 * no name column so it is deleted by its known id. Children go first.
 * @param {string} marker e.g. 'dlg-inv-1732…'
 * @param {number|string|null} tourId
 */
export function dbCleanupDlgInv(marker, tourId) {
	const like = `%${marker}%`
	dbExec(`DELETE s FROM oc_mn_tour_stops s INNER JOIN oc_mn_work_orders w ON s.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	if (tourId) {
		dbExec(`DELETE FROM oc_mn_tour_stops WHERE tour_id = ${num(tourId)}`)
		dbExec(`DELETE FROM oc_mn_day_tours WHERE id = ${num(tourId)}`)
	}
	dbExec(`DELETE l FROM oc_mn_wo_kit_lines l INNER JOIN oc_mn_wo_kits k ON l.wo_kit_id = k.id INNER JOIN oc_mn_work_orders w ON k.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE k FROM oc_mn_wo_kits k INNER JOIN oc_mn_work_orders w ON k.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE s FROM oc_mn_wo_skills s INNER JOIN oc_mn_work_orders w ON s.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE c FROM oc_mn_wo_checklist c INNER JOIN oc_mn_work_orders w ON c.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE p FROM oc_mn_wo_photos p INNER JOIN oc_mn_work_orders w ON p.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE g FROM oc_mn_wo_signatures g INNER JOIN oc_mn_work_orders w ON g.work_order_id = w.id WHERE w.title LIKE '${like}'`)
	dbExec(`DELETE FROM oc_mn_work_orders WHERE title LIKE '${like}'`)
	dbExec(`DELETE l FROM oc_mn_kit_tpl_lines l INNER JOIN oc_mn_kit_templates k ON l.template_id = k.id WHERE k.name LIKE '${like}'`)
	dbExec(`DELETE FROM oc_mn_kit_templates WHERE name LIKE '${like}'`)
	dbExec(`DELETE i FROM oc_mn_proc_items i INNER JOIN oc_mn_procedures p ON i.procedure_id = p.id WHERE p.title LIKE '${like}'`)
	dbExec(`DELETE FROM oc_mn_procedures WHERE title LIKE '${like}'`)
	dbCleanupEquipmentGraph(marker)
}
