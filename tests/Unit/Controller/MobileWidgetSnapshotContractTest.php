<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Controller;

use OCA\MaintenanceCheck\Controller\MobileController;
use OCA\MaintenanceCheck\Exception\MobileGateException;
use OCA\MaintenanceCheck\Service\AccessControlService;
use OCA\MaintenanceCheck\Service\CalendarService;
use OCA\MaintenanceCheck\Service\CustomerService;
use OCA\MaintenanceCheck\Service\EquipDocService;
use OCA\MaintenanceCheck\Service\EquipmentService;
use OCA\MaintenanceCheck\Service\ExceptionBoardService;
use OCA\MaintenanceCheck\Service\FailureCodeService;
use OCA\MaintenanceCheck\Service\InspectionObligationService;
use OCA\MaintenanceCheck\Service\KitService;
use OCA\MaintenanceCheck\Service\MeterService;
use OCA\MaintenanceCheck\Service\MobileGateService;
use OCA\MaintenanceCheck\Service\TourService;
use OCA\MaintenanceCheck\Service\VisitService;
use OCA\MaintenanceCheck\Service\WoChecklistService;
use OCA\MaintenanceCheck\Service\WoCommentService;
use OCA\MaintenanceCheck\Service\WoEvidenceService;
use OCA\MaintenanceCheck\Service\WoPdfService;
use OCA\MaintenanceCheck\Service\WorkOrderService;
use OCP\ICache;
use OCP\IRequest;
use OCP\IUserManager;
use OCP\IUserSession;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;

/**
 * GET /api/widget-snapshot (mobile#widgetSnapshot) cache entitlement contract.
 *
 * The positive 60-second widget cache is authorization-dependent. Every hit
 * must re-evaluate the current mobile license/seat gate before the cache is
 * read; revocation must fail closed instead of serving a stale organization
 * payload until TTL expiry.
 */
final class MobileWidgetSnapshotContractTest extends TestCase
{
	/** @var AccessControlService&MockObject */
	private AccessControlService $access;

	/** @var MobileGateService&MockObject */
	private MobileGateService $gate;

	/** @var VisitService&MockObject */
	private VisitService $visits;

	/** @var ICache&MockObject */
	private ICache $cache;

	private function makeController(): TestableMobileWidgetController
	{
		$this->access = $this->createMock(AccessControlService::class);
		$this->access->method('currentUserId')->willReturn('alice');
		$this->gate = $this->createMock(MobileGateService::class);
		$this->visits = $this->createMock(VisitService::class);
		$this->cache = $this->createMock(ICache::class);

		$controller = new TestableMobileWidgetController(
			$this->createMock(IRequest::class),
			$this->createMock(IUserSession::class),
			$this->access,
			$this->gate,
			$this->visits,
			$this->createMock(EquipmentService::class),
			$this->createMock(CustomerService::class),
			$this->createMock(WorkOrderService::class),
			$this->createMock(WoChecklistService::class),
			$this->createMock(WoEvidenceService::class),
			$this->createMock(WoPdfService::class),
			$this->createMock(KitService::class),
			$this->createMock(TourService::class),
			$this->createMock(MeterService::class),
			$this->createMock(WoCommentService::class),
			$this->createMock(EquipDocService::class),
			$this->createMock(FailureCodeService::class),
			$this->createMock(ExceptionBoardService::class),
			$this->createMock(InspectionObligationService::class),
			$this->createMock(CalendarService::class),
			$this->createMock(IUserManager::class),
			new \OCA\MaintenanceCheck\Agent\AgentContext(),
		);
		$controller->setWidgetSnapshotCache($this->cache);
		return $controller;
	}

	public function testCacheHitSkipsDueServiceAfterGatePasses(): void
	{
		$cached = [
			'ok' => true,
			'status' => [
				'counts' => ['overdue' => 1, 'today' => 0, 'next7' => 0, 'later' => 0],
				'organization' => 'Organization secrets',
			],
			'serverNow' => '2026-12-18T00:00:00+00:00',
		];
		$controller = $this->makeController();
		$calls = [];
		$this->gate->expects(self::once())
			->method('assertGatePassed')
			->with('alice')
			->willReturnCallback(static function () use (&$calls): void {
				$calls[] = 'gate';
			});
		$this->cache->expects(self::once())
			->method('get')
			->with('snap:alice')
			->willReturnCallback(static function () use (&$calls, $cached): array {
				$calls[] = 'cache_get';
				return $cached;
			});
		$this->visits->expects(self::never())->method('due');

		$response = $controller->widgetSnapshot();

		self::assertSame($cached, $response->getData());
		self::assertSame(['gate', 'cache_get'], $calls);
	}

	public function testGateDenyOnPositiveCacheHitFailsClosed(): void
	{
		$cached = [
			'ok' => true,
			'status' => [
				'counts' => ['overdue' => 7, 'today' => 2, 'next7' => 4, 'later' => 1],
				'organization' => 'Organization secrets',
			],
			'serverNow' => '2026-12-18T00:00:00+00:00',
		];
		$controller = $this->makeController();
		$this->gate->expects(self::once())
			->method('assertGatePassed')
			->with('alice')
			->willThrowException(new MobileGateException('seat_required'));
		// A stale positive entry exists and would be returned if the controller
		// incorrectly reads the cache before re-evaluating the current gate.
		$this->cache->method('get')->with('snap:alice')->willReturn($cached);
		$this->cache->expects(self::never())->method('set');
		$this->visits->expects(self::never())->method('due');

		try {
			$controller->widgetSnapshot();
			self::fail('revoked widget access must not return the cached positive payload');
		} catch (MobileGateException $e) {
			self::assertSame('seat_required', $e->getErrorCode());
		}
	}

	public function testCacheMissComputesDuePayloadAndCachesPositiveResult(): void
	{
		$duePayload = [
			'overdue' => [],
			'today' => [],
			'next7' => [],
			'later' => [],
			'counts' => ['overdue' => 0, 'today' => 0, 'next7' => 0, 'later' => 0],
			'today_date' => '2026-12-18',
			'kind' => 'all',
		];
		$controller = $this->makeController();
		$this->gate->expects(self::exactly(2))
			->method('assertGatePassed')
			->with('alice');
		$this->cache->expects(self::once())
			->method('get')
			->with('snap:alice')
			->willReturn(null);
		$this->visits->expects(self::once())
			->method('due')
			->with('alice', false, null)
			->willReturn($duePayload);
		$this->cache->expects(self::once())
			->method('set')
			->with(
				'snap:alice',
				self::callback(static function (mixed $payload) use ($duePayload): bool {
					return is_array($payload)
						&& ($payload['ok'] ?? false) === true
						&& ($payload['status'] ?? null) === $duePayload
						&& is_string($payload['serverNow'] ?? null)
						&& $payload['serverNow'] !== '';
				}),
				60,
			);

		$response = $controller->widgetSnapshot();
		$data = $response->getData();

		self::assertTrue($data['ok'] ?? false);
		self::assertSame($duePayload, $data['status'] ?? null);
		self::assertMatchesRegularExpression('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+\d{2}:\d{2}$/', (string)$data['serverNow']);
	}
}

/** Test-only cache seam; production keeps the distributed cache implementation. */
final class TestableMobileWidgetController extends MobileController
{
	private ?ICache $widgetSnapshotCache = null;

	public function setWidgetSnapshotCache(ICache $cache): void
	{
		$this->widgetSnapshotCache = $cache;
	}

	protected function widgetSnapshotCache(): ICache
	{
		if ($this->widgetSnapshotCache === null) {
			throw new \LogicException('test cache not initialized');
		}
		return $this->widgetSnapshotCache;
	}
}
