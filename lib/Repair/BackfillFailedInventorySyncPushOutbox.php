<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Repair;

use OCP\AppFramework\Utility\ITimeFactory;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
use OCP\Migration\IOutput;
use OCP\Migration\IRepairStep;
use Psr\Log\LoggerInterface;

/**
 * FM-05 AC-6 / §5A upgrade backfill: work orders whose F6 inventory push
 * failed before the durable outbox existed get a `pending` outbox row so
 * the next drain tick self-heals them instead of staying flagged forever.
 *
 * Legacy safety (§5A): this step is intentionally self-contained — raw
 * query-builder SQL against existing tables with inlined literals
 * (`'failed'`, `'pending'`, `'part'`). It references no symbol introduced
 * with this release, because repair steps run against classes that may
 * already be loaded from the previous version. Payload shape mirrors the
 * forward path in InventoryFlangeService exactly (sku/qty lines, same
 * policy + explicit-location resolution), reconstructed from the persisted
 * kit lines — the same source the original push used.
 */
final class BackfillFailedInventorySyncPushOutbox implements IRepairStep
{
	public function __construct(
		private readonly IDBConnection $db,
		private readonly IConfig $config,
		private readonly ITimeFactory $timeFactory,
		private readonly LoggerInterface $logger,
	) {
	}

	public function getName(): string
	{
		return 'Backfill MaintenanceCheck F6 inventory-sync failures into the push outbox (FM-05)';
	}

	public function run(IOutput $output): void
	{
		try {
			if (!$this->db->tableExists('mn_work_orders') || !$this->db->tableExists('mn_push_outbox')) {
				$output->info('MaintenanceCheck F6 backfill skipped: tables not present yet.');
				return;
			}

			$policy = $this->locationPolicy();
			$locationId = $this->explicitLocationIdFor($policy);
			$now = $this->timeFactory->getTime();

			$qb = $this->db->getQueryBuilder();
			$qb->select('id', 'completed_by', 'primary_user_id', 'created_by')
				->from('mn_work_orders')
				->where($qb->expr()->in('inventory_sync', $qb->createNamedParameter(['failed', 'pending'], IQueryBuilder::PARAM_STR_ARRAY)))
				->orderBy('id', 'ASC');
			$result = $qb->executeQuery();
			$workOrders = $result->fetchAll();
			$result->closeCursor();

			$enqueued = 0;
			$skipped = 0;
			foreach ($workOrders as $wo) {
				$payload = self::payloadFor($wo, $this->skuLinesFor((int)$wo['id']), $policy, $locationId);
				if ($payload === null) {
					$skipped++;
					continue;
				}
				if ($this->enqueuePending($payload, $now)) {
					$enqueued++;
				} else {
					$skipped++;
				}
			}
			$output->info(sprintf(
				'MaintenanceCheck F6 backfill: enqueued=%d skipped=%d (inventory_sync failed/pending work orders)',
				$enqueued,
				$skipped,
			));
		} catch (\Throwable $e) {
			// Never fail an upgrade over the backfill: the WO flags remain
			// visible via FM-01 and the drain simply has nothing to heal.
			$this->logger->warning('MaintenanceCheck F6 backfill failed', ['exception' => $e->getMessage()]);
			$output->warning('MaintenanceCheck F6 backfill failed: ' . $e->getMessage());
		}
	}

	/**
	 * Pure payload reconstruction (DB-free, unit-testable). Mirrors
	 * InventoryFlangeService::issueForWorkOrder: lines carry sku+qty only,
	 * actor is the closer (completed_by), then assignee, then creator.
	 *
	 * @param array<string, mixed> $woRow
	 * @param list<array{sku:string,label?:string,qty:int}> $skuLines
	 * @return array{actorUid:string,woId:int,lines:list<array{sku:string,qty:int}>,policy:string,locationId:?int}|null
	 */
	public static function payloadFor(array $woRow, array $skuLines, string $policy, ?int $locationId): ?array
	{
		$woId = (int)($woRow['id'] ?? 0);
		$actorUid = (string)($woRow['completed_by'] ?? '');
		if ($actorUid === '') {
			$actorUid = (string)($woRow['primary_user_id'] ?? '');
		}
		if ($actorUid === '') {
			$actorUid = (string)($woRow['created_by'] ?? '');
		}
		if ($woId < 1 || $actorUid === '') {
			return null;
		}
		$lines = [];
		foreach ($skuLines as $line) {
			$sku = trim((string)($line['sku'] ?? ''));
			$qty = (int)($line['qty'] ?? 0);
			if ($sku === '' || $qty < 1) {
				continue;
			}
			$lines[] = ['sku' => $sku, 'qty' => $qty];
		}
		if ($lines === []) {
			return null;
		}
		return [
			'actorUid' => $actorUid,
			'woId' => $woId,
			'lines' => $lines,
			'policy' => $policy,
			'locationId' => $locationId,
		];
	}

	private function locationPolicy(): string
	{
		$raw = $this->config->getAppValue('maintenancecheck', 'issue_location_policy', 'fail_if_ambiguous');
		return in_array($raw, ['explicit_location_id', 'equipment_default_location', 'fail_if_ambiguous'], true)
			? $raw
			: 'fail_if_ambiguous';
	}

	private function explicitLocationIdFor(string $policy): ?int
	{
		// Mirrors InventoryFlangeService: only explicit / fail-ambiguous
		// policies carry MN's configured location id into the payload.
		if ($policy !== 'explicit_location_id' && $policy !== 'fail_if_ambiguous') {
			return null;
		}
		$raw = $this->config->getAppValue('maintenancecheck', 'issue_location_id', '');
		return ($raw !== '' && ctype_digit($raw)) ? (int)$raw : null;
	}

	/** @return list<array{sku:string,label:string,qty:int}> */
	private function skuLinesFor(int $workOrderId): array
	{
		if (!$this->db->tableExists('mn_wo_kits') || !$this->db->tableExists('mn_wo_kit_lines')) {
			return [];
		}
		$kitQb = $this->db->getQueryBuilder();
		$kitQb->select('id')->from('mn_wo_kits')
			->where($kitQb->expr()->eq('work_order_id', $kitQb->createNamedParameter($workOrderId, IQueryBuilder::PARAM_INT)))
			->setMaxResults(1);
		$kitResult = $kitQb->executeQuery();
		$kitId = $kitResult->fetchOne();
		$kitResult->closeCursor();
		if ($kitId === false || $kitId === null) {
			return [];
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('sku', 'label', 'qty_packed')->from('mn_wo_kit_lines')
			->where($qb->expr()->eq('wo_kit_id', $qb->createNamedParameter((int)$kitId, IQueryBuilder::PARAM_INT)))
			->andWhere($qb->expr()->eq('line_type', $qb->createNamedParameter('part')))
			->andWhere($qb->expr()->gt('qty_packed', $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT)));
		$result = $qb->executeQuery();
		$rows = $result->fetchAll();
		$result->closeCursor();
		$lines = [];
		foreach ($rows as $row) {
			$sku = (string)($row['sku'] ?? '');
			if ($sku === '') {
				continue;
			}
			$lines[] = ['sku' => $sku, 'label' => (string)($row['label'] ?? ''), 'qty' => (int)($row['qty_packed'] ?? 0)];
		}
		return $lines;
	}

	/** @param array{actorUid:string,woId:int,lines:list<array{sku:string,qty:int}>,policy:string,locationId:?int} $payload */
	private function enqueuePending(array $payload, int $now): bool
	{
		$srcRef = 'wo:' . (int)$payload['woId'] . ':f6';
		$check = $this->db->getQueryBuilder();
		$check->select('id')->from('mn_push_outbox')
			->where($check->expr()->eq('src_app', $check->createNamedParameter('maintenancecheck')))
			->andWhere($check->expr()->eq('src_ref', $check->createNamedParameter($srcRef)))
			->setMaxResults(1);
		$result = $check->executeQuery();
		$existing = $result->fetchOne();
		$result->closeCursor();
		if ($existing !== false && $existing !== null) {
			return false;
		}
		$qb = $this->db->getQueryBuilder();
		$qb->insert('mn_push_outbox')
			->values([
				'src_app' => $qb->createNamedParameter('maintenancecheck'),
				'src_ref' => $qb->createNamedParameter($srcRef),
				'payload_json' => $qb->createNamedParameter(json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)),
				'status' => $qb->createNamedParameter('pending'),
				'attempts' => $qb->createNamedParameter(0, IQueryBuilder::PARAM_INT),
				'last_error' => $qb->createNamedParameter(null),
				'created_at' => $qb->createNamedParameter($now, IQueryBuilder::PARAM_INT),
				'updated_at' => $qb->createNamedParameter($now, IQueryBuilder::PARAM_INT),
			]);
		try {
			$qb->executeStatement();
			return true;
		} catch (\Throwable $e) {
			// Unique (src_app, src_ref) race with a concurrent drain/stage.
			$this->logger->debug('MaintenanceCheck F6 backfill insert raced', ['exception' => $e->getMessage(), 'srcRef' => $srcRef]);
			return false;
		}
	}
}
