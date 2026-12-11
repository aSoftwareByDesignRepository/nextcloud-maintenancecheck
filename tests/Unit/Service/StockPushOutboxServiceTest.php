<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Service;

use OCA\MaintenanceCheck\AppInfo\Application;
use OCA\MaintenanceCheck\Db\PushOutbox;
use OCA\MaintenanceCheck\Db\PushOutboxMapper;
use OCA\MaintenanceCheck\Service\InventoryFlangeService;
use OCA\MaintenanceCheck\Service\StockPushOutboxService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\IConfig;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

/**
 * FM-05 (MN F6 outbox): toggle-off burns no attempts, lost CAS claim skips,
 * dedupe on done rows, manual retry is enqueue-only.
 */
final class StockPushOutboxServiceTest extends TestCase
{
	private function timeFactory(): ITimeFactory
	{
		$t = $this->createMock(ITimeFactory::class);
		$t->method('getTime')->willReturn(1760000000);
		return $t;
	}

	private function service(PushOutboxMapper $mapper, bool $enabled, bool $facadeAvailable = false): StockPushOutboxService
	{
		$config = $this->createMock(IConfig::class);
		$config->method('getAppValue')->willReturnCallback(
			static fn (string $app, string $key, string $default = ''): string =>
				($key === InventoryFlangeService::KEY_F6_ENABLED && $enabled) ? '1' : $default,
		);
		return new class ($config, $mapper, $this->timeFactory(), $this->createMock(LoggerInterface::class), $facadeAvailable)
			extends StockPushOutboxService {
			public function __construct(IConfig $c, PushOutboxMapper $m, ITimeFactory $t, LoggerInterface $l, private readonly bool $avail)
			{
				parent::__construct($c, $m, $t, $l);
			}
			public function facadeAvailable(): bool
			{
				return $this->avail;
			}
		};
	}

	private function row(string $status = PushOutbox::STATUS_PENDING, int $attempts = 0): PushOutbox
	{
		$row = new PushOutbox();
		$row->setId(7);
		$row->setSrcApp('maintenancecheck');
		$row->setSrcRef('wo:42:f6');
		$row->setPayloadJson('{"actorUid":"tech","woId":42,"lines":[{"sku":"X","qty":1}],"policy":"fail_if_ambiguous","locationId":null}');
		$row->setStatus($status);
		$row->setAttempts($attempts);
		return $row;
	}

	public function testToggleOffLeavesRowUntouched(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->expects($this->never())->method('claimForDrain');
		$mapper->expects($this->never())->method('markFailed');
		$mapper->expects($this->never())->method('markDone');
		$svc = $this->service($mapper, false);
		$this->assertSame('pending', $svc->pushRow($this->row()));
	}

	public function testLostClaimSkipsWithoutPushing(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(false);
		$mapper->method('findBySrc')->willReturn($this->row(PushOutbox::STATUS_PROCESSING));
		$mapper->expects($this->never())->method('markDone');
		$mapper->expects($this->never())->method('markFailed');
		$svc = $this->service($mapper, true, true);
		$this->assertSame('skipped', $svc->pushRow($this->row()));
	}

	public function testLostClaimButAlreadyDoneIsOk(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(false);
		$mapper->method('findBySrc')->willReturn($this->row(PushOutbox::STATUS_DONE));
		$svc = $this->service($mapper, true, true);
		$this->assertSame('ok', $svc->pushRow($this->row()));
	}

	public function testSiblingUnavailableMarksFailedNonTerminal(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(true);
		$mapper->expects($this->once())->method('markFailed')
			->with($this->anything(), 'sibling_unavailable', 1760000000, false);
		$svc = $this->service($mapper, true, false);
		$this->assertSame('failed', $svc->pushRow($this->row(PushOutbox::STATUS_PENDING, 0)));
	}

	public function testStageAndPushDedupesDoneRowWithoutClaim(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('insertPending')->willReturn($this->row(PushOutbox::STATUS_DONE));
		$mapper->expects($this->never())->method('claimForDrain');
		$svc = $this->service($mapper, true, true);
		$payload = ['actorUid' => 'tech', 'woId' => 42, 'lines' => [['sku' => 'X', 'qty' => 1]], 'policy' => 'fail_if_ambiguous', 'locationId' => null];
		$this->assertSame('ok', $svc->stageAndPush($payload));
	}

	public function testStageDoneMarksPendingRowDoneWithoutPush(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('insertPending')->willReturn($this->row(PushOutbox::STATUS_PENDING));
		$mapper->expects($this->once())->method('markDone');
		$mapper->expects($this->never())->method('claimForDrain');
		$svc = $this->service($mapper, true, true);
		$payload = ['actorUid' => 'tech', 'woId' => 42, 'lines' => [['sku' => 'X', 'qty' => 1]], 'policy' => 'fail_if_ambiguous', 'locationId' => null];
		$svc->stageDone($payload);
	}

	public function testRetryFailedDelegatesEnqueueOnly(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->expects($this->once())->method('requeueFailed')
			->with('maintenancecheck', 'wo:42:f6', 1760000000)->willReturn(true);
		$mapper->expects($this->never())->method('claimForDrain');
		$svc = $this->service($mapper, true);
		$this->assertTrue($svc->retryFailed(42));
		$this->assertFalse($svc->retryFailed(0));
	}

	public function testDrainDisabledShortCircuits(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->expects($this->never())->method('findRetryable');
		$svc = $this->service($mapper, false);
		$this->assertSame(0, $svc->drain());
	}

	public function testDrainTerminalRowMarkedFailed(): void
	{
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('findRetryable')->willReturn([$this->row(PushOutbox::STATUS_PENDING, 20)]);
		$mapper->expects($this->once())->method('markFailed');
		$svc = $this->service($mapper, true);
		$this->assertSame(0, $svc->drain());
	}
}
