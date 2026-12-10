<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Public;

use OCA\MaintenanceCheck\Db\WorkOrderMapper;
use OCA\MaintenanceCheck\Service\AccessControlService;
use OCP\IUserManager;
use Psr\Log\LoggerInterface;

/**
 * Suite conveyor FM-01: attention read facade for MaintenanceCheck.
 * Returns act-only items (office/admin users) for triage drafts and
 * failed inventory-sync pushes.
 */
class MnAttentionReadFacade
{
	public const FACADE_VERSION = 1;
	public const APP_ID = 'maintenancecheck';

	public function __construct(
		private readonly WorkOrderMapper $workOrders,
		private readonly AccessControlService $access,
		private readonly IUserManager $userManager,
		private readonly LoggerInterface $logger,
	) {
	}

	/**
	 * @return list<array{kind:string,count:int,labelKey:string,severity:string,deepLink:string,viewCount:int}>
	 */
	public function itemsForActor(string $actorUid): array
	{
		if ($actorUid === '' || $this->userManager->get($actorUid) === null) {
			return [];
		}
		try {
			if (!$this->access->canUseApp($actorUid)) {
				return [];
			}
			$isOffice = $this->access->isOffice($actorUid) || $this->access->isAppAdmin($actorUid) || $this->access->isSystemAdmin($actorUid);
		} catch (\Throwable $e) {
			$this->logger->debug('check.attention: MN access check failed', ['error' => $e->getMessage()]);
			return [];
		}
		if (!$isOffice) {
			return [];
		}

		$items = [];
		$drafts = $this->countSafely('draft-work-orders', fn (): int => $this->workOrders->countByStatus('draft'));
		if ($drafts > 0) {
			$items[] = $this->item('draft_confirm', $drafts, 'attention.work_orders_triage', 'maintenancecheck.page.workOrders');
		}

		$syncFailed = $this->countSafely('inventory-sync-failed', fn (): int => $this->workOrders->countByInventorySync('failed'));
		if ($syncFailed > 0) {
			$items[] = $this->item('push_failed', $syncFailed, 'attention.inventory_sync_failed', 'maintenancecheck.page.workOrders');
		}
		return $items;
	}

	/** @return array{kind:string,count:int,labelKey:string,severity:string,deepLink:string,viewCount:int} */
	private function item(string $kind, int $count, string $labelKey, string $deepLink): array
	{
		return [
			'kind' => $kind,
			'count' => $count,
			'labelKey' => $labelKey,
			'severity' => $kind === 'push_failed' || $kind === 'link_broken' ? 'warn' : 'info',
			'deepLink' => $deepLink,
			'viewCount' => 0,
		];
	}

	private function countSafely(string $queue, callable $fn): int
	{
		try {
			return max(0, (int)$fn());
		} catch (\Throwable $e) {
			$this->logger->warning('check.attention: MN counter failed', ['queue' => $queue, 'error' => $e->getMessage()]);
			return 0;
		}
	}
}
