<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Service;

use OCA\MaintenanceCheck\AppInfo\Application;
use OCA\MaintenanceCheck\Db\PushOutbox;
use OCA\MaintenanceCheck\Db\PushOutboxMapper;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\IConfig;
use OCP\Server;
use Psr\Log\LoggerInterface;

/**
 * FM-05 outbox for F6 (MN -> InventoryCheck stock issue).
 */
class StockPushOutboxService
{
	private const FACADE = 'OCA\InventoryCheck\Public\StockIssueFacade';
	private const REQUEST = 'OCA\InventoryCheck\Public\StockIssueRequest';
	private const MAX_ATTEMPTS = 20;

	public function __construct(
		private readonly IConfig $config,
		private readonly PushOutboxMapper $outbox,
		private readonly ITimeFactory $timeFactory,
		private readonly LoggerInterface $logger,
	) {
	}

	public function isEnabled(): bool
	{
		return $this->config->getAppValue(Application::APP_ID, InventoryFlangeService::KEY_F6_ENABLED, '0') === '1';
	}

	public function facadeAvailable(): bool
	{
		return class_exists(self::FACADE) && class_exists(self::REQUEST);
	}

	/**
	 * @param array{actorUid:string,woId:int,lines:list<array{sku:string,qty:int}>,policy:string,locationId:?int} $payload
	 */
	public function stageAndPush(array $payload): string
	{
		$srcApp = 'maintenancecheck';
		$srcRef = 'wo:' . (int)($payload['woId'] ?? 0) . ':f6';
		$now = $this->timeFactory->getTime();
		try {
			$row = $this->outbox->insertPending($srcApp, $srcRef, json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $now);
		} catch (\Throwable $e) {
			$this->logger->warning('maintenancecheck F6 outbox staging failed', ['exception' => $e->getMessage(), 'woId' => $payload['woId'] ?? 0]);
			return 'failed';
		}
		if ($row->getStatus() === PushOutbox::STATUS_DONE) {
			return 'ok';
		}
		return $this->pushRow($row);
	}

	public function pushRow(PushOutbox $row): string
	{
		$now = $this->timeFactory->getTime();
		// FM-05 AC-3: admin toggle off → no pushes attempted and rows stay
		// pending untouched (no attempts burned while the flange is off).
		if (!$this->isEnabled()) {
			return 'pending';
		}
		if (!$this->outbox->claimForDrain($row, $now)) {
			$fresh = $this->outbox->findBySrc($row->getSrcApp(), $row->getSrcRef());
			return $fresh?->getStatus() === PushOutbox::STATUS_DONE ? 'ok' : 'skipped';
		}
		$row->setStatus(PushOutbox::STATUS_PROCESSING);
		if (!$this->facadeAvailable()) {
			$this->outbox->markFailed($row, 'sibling_unavailable', $now, $row->getAttempts() + 1 >= self::MAX_ATTEMPTS);
			return 'failed';
		}
		$payload = json_decode($row->getPayloadJson(), true);
		if (!is_array($payload)) {
			$this->outbox->markFailed($row, 'validation_failed', $now, true);
			return 'failed';
		}
		try {
			$facade = Server::get(self::FACADE);
			$requestClass = self::REQUEST;
			$request = new $requestClass(
				actorUid: (string)($payload['actorUid'] ?? ''),
				lines: is_array($payload['lines'] ?? null) ? $payload['lines'] : [],
				locationPolicy: (string)($payload['policy'] ?? InventoryFlangeService::POLICY_FAIL_AMBIGUOUS),
				refType: $requestClass::REF_MAINT_WO,
				refId: (int)($payload['woId'] ?? 0),
				locationId: isset($payload['locationId']) ? (int)$payload['locationId'] : null,
			);
			$result = $facade->issueBySkuBundle($request);
		} catch (\Throwable $e) {
			$this->logger->warning('maintenancecheck F6 outbox push failed', ['exception' => $e->getMessage(), 'srcRef' => $row->getSrcRef()]);
			$this->outbox->markFailed($row, 'sibling_unavailable', $now, $row->getAttempts() + 1 >= self::MAX_ATTEMPTS);
			return 'failed';
		}
		if (is_object($result) && ($result->ok ?? false)) {
			$this->outbox->markDone($row, $now);
			$this->syncWorkOrderFlag($payload);
			return 'ok';
		}
		$code = is_object($result) ? (string)($result->code ?? 'inventory_sync_failed') : 'inventory_sync_failed';
		$terminal = $row->getAttempts() + 1 >= self::MAX_ATTEMPTS;
		$this->outbox->markFailed($row, $code, $now, $terminal);
		return 'failed';
	}

	/**
	 * Record an already-pushed payload as done without pushing again
	 * (the direct flange call succeeded; owner-side dedupe would converge
	 * a re-push, but the outbox must not become a second push path).
	 *
	 * @param array{actorUid:string,woId:int,lines:list<array{sku:string,qty:int}>,policy:string,locationId:?int} $payload
	 */
	public function stageDone(array $payload): void
	{
		$srcRef = 'wo:' . (int)($payload['woId'] ?? 0) . ':f6';
		try {
			$row = $this->outbox->insertPending(
				'maintenancecheck',
				$srcRef,
				json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
				$this->timeFactory->getTime(),
			);
		} catch (\Throwable $e) {
			$this->logger->warning('maintenancecheck F6 outbox stageDone failed', ['exception' => $e->getMessage(), 'woId' => $payload['woId'] ?? 0]);
			return;
		}
		if ($row->getStatus() === PushOutbox::STATUS_PENDING) {
			$this->outbox->markDone($row, $this->timeFactory->getTime());
		}
	}

	/**
	 * Manual retry (FM-02 AC-3): enqueue-only flip failed → pending for one
	 * work order's F6 push. The next drain tick attempts the push; this
	 * method never pushes inline, so a down sibling cannot be hammered.
	 */
	public function retryFailed(int $woId): bool
	{
		if ($woId < 1) {
			return false;
		}
		return $this->outbox->requeueFailed('maintenancecheck', 'wo:' . $woId . ':f6', $this->timeFactory->getTime());
	}

	/** Retry-all variant for the aggregate FM-02 banner (enqueue-only). */
	public function retryAllFailed(): int
	{
		return $this->outbox->requeueAllFailed('maintenancecheck', $this->timeFactory->getTime());
	}

	/**
	 * Best-effort: once a drained push lands, clear the source WO's
	 * inventory_sync flag so FM-01 stops reporting it as failed.
	 *
	 * @param array<string, mixed> $payload
	 */
	private function syncWorkOrderFlag(array $payload): void
	{
		$woId = (int)($payload['woId'] ?? 0);
		if ($woId < 1) {
			return;
		}
		try {
			$db = Server::get(\OCP\IDBConnection::class);
			$qb = $db->getQueryBuilder();
			$qb->update('mn_work_orders')
				->set('inventory_sync', $qb->createNamedParameter('ok'))
				->set('inventory_sync_code', $qb->createNamedParameter(null))
				->where($qb->expr()->eq('id', $qb->createNamedParameter($woId, \OCP\DB\QueryBuilder\IQueryBuilder::PARAM_INT)));
			$qb->executeStatement();
		} catch (\Throwable $e) {
			$this->logger->debug('maintenancecheck F6 WO sync flag update failed', ['exception' => $e->getMessage(), 'woId' => $woId]);
		}
	}

	public function drain(int $limit = 100): int
	{
		if (!$this->isEnabled()) {
			return 0;
		}
		$done = 0;
		foreach ($this->outbox->findRetryable($limit) as $row) {
			if ($row->getAttempts() >= self::MAX_ATTEMPTS) {
				$this->outbox->markFailed($row, (string)($row->getLastError() ?? 'sibling_unavailable'), $this->timeFactory->getTime(), true);
				continue;
			}
			if ($this->pushRow($row) === 'ok') {
				$done++;
			}
		}
		return $done;
	}
}
