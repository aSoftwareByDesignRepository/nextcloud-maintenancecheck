<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Service;

use OCA\MaintenanceCheck\AppInfo\Application;
use OCA\MaintenanceCheck\Db\PushOutbox;
use OCA\MaintenanceCheck\Db\PushOutboxMapper;
use OCA\MaintenanceCheck\Service\InventoryFlangeService;
use OCA\MaintenanceCheck\Service\StockPushOutboxService;
use OCP\AppFramework\Utility\ITimeFactory;
use OCP\DB\QueryBuilder\IExpressionBuilder;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IConfig;
use OCP\IDBConnection;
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

	private function service(
		PushOutboxMapper $mapper,
		bool $enabled,
		bool $facadeAvailable = false,
		?IDBConnection $db = null,
		?callable $issueInvoker = null,
	): StockPushOutboxService {
		$config = $this->createMock(IConfig::class);
		$config->method('getAppValue')->willReturnCallback(
			static fn (string $app, string $key, string $default = ''): string =>
				($key === InventoryFlangeService::KEY_F6_ENABLED && $enabled) ? '1' : $default,
		);
		$db ??= $this->createMock(IDBConnection::class);
		return new class ($config, $mapper, $this->timeFactory(), $this->createMock(LoggerInterface::class), $facadeAvailable, $db, $issueInvoker)
			extends StockPushOutboxService {
			public function __construct(
				IConfig $c,
				PushOutboxMapper $m,
				ITimeFactory $t,
				LoggerInterface $l,
				private readonly bool $avail,
				?IDBConnection $db = null,
				?callable $issueInvoker = null,
			) {
				parent::__construct($c, $m, $t, $l, $db, $issueInvoker);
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

	/**
	 * @param list<string> $events
	 */
	private function completionDb(?\Throwable $flagFailure, array &$events): IDBConnection
	{
		$expr = $this->createMock(IExpressionBuilder::class);
		$expr->method('eq')->willReturn('id-eq');
		$qb = $this->createMock(IQueryBuilder::class);
		$qb->method('expr')->willReturn($expr);
		$qb->method('update')->willReturnSelf();
		$qb->method('set')->willReturnSelf();
		$qb->method('where')->willReturnSelf();
		$qb->method('createNamedParameter')->willReturnCallback(static fn (mixed $value): string => ':p' . substr(md5((string)json_encode($value)), 0, 8));
		$qb->method('executeStatement')->willReturnCallback(static function () use (&$events, $flagFailure): int {
			$events[] = 'wo_flag_update';
			if ($flagFailure !== null) {
				throw $flagFailure;
			}
			return 1;
		});

		$db = $this->createMock(IDBConnection::class);
		$inTransaction = false;
		$db->method('getQueryBuilder')->willReturn($qb);
		$db->method('beginTransaction')->willReturnCallback(static function () use (&$events, &$inTransaction): void {
			$events[] = 'tx_begin';
			$inTransaction = true;
		});
		$db->method('commit')->willReturnCallback(static function () use (&$events, &$inTransaction): void {
			$events[] = 'tx_commit';
			$inTransaction = false;
		});
		$db->method('rollBack')->willReturnCallback(static function () use (&$events, &$inTransaction): void {
			$events[] = 'tx_rollback';
			$inTransaction = false;
		});
		$db->method('inTransaction')->willReturnCallback(static function () use (&$inTransaction): bool {
			return $inTransaction;
		});
		return $db;
	}

	private function successfulIssueInvoker(): callable
	{
		return static fn (array $payload): object => (object)['ok' => true, 'code' => 'ok'];
	}

	private function applyMarkFailedToRow(): callable
	{
		return static function (PushOutbox $row, string $code, int $now, bool $terminal): void {
			$row->setStatus($terminal ? PushOutbox::STATUS_FAILED : PushOutbox::STATUS_PENDING);
			$row->setAttempts($row->getAttempts() + 1);
			$row->setLastError($code);
			$row->setUpdatedAt($now);
		};
	}

	public function testSuccessfulPushClearsWorkOrderFlagAndMarksDoneInOneTransaction(): void
	{
		$events = [];
		$db = $this->completionDb(null, $events);
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(true);
		$mapper->expects($this->once())->method('markDone')->willReturnCallback(static function () use (&$events): void {
			$events[] = 'outbox_done_attempt';
		});
		$svc = $this->service($mapper, true, true, $db, $this->successfulIssueInvoker());

		$this->assertSame('ok', $svc->pushRow($this->row()));
		$this->assertSame(['tx_begin', 'wo_flag_update', 'outbox_done_attempt', 'tx_commit'], $events);
		$this->assertSame(1, count(array_keys($events, 'wo_flag_update', true)));
	}

	public function testWorkOrderFlagWriteFailureRollsBackAndRequeuesWithoutMarkingOutboxDone(): void
	{
		$events = [];
		$failure = new \RuntimeException('wo flag write failed');
		$db = $this->completionDb($failure, $events);
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(true);
		$mapper->expects($this->never())->method('markDone');
		$mapper->expects($this->once())->method('markFailed')
			->with($this->anything(), 'completion_commit_failed', 1760000000, false)
			->willReturnCallback($this->applyMarkFailedToRow());
		$svc = $this->service($mapper, true, true, $db, $this->successfulIssueInvoker());
		$row = $this->row();

		$this->assertSame('failed', $svc->pushRow($row));
		$this->assertSame(['tx_begin', 'wo_flag_update', 'tx_rollback'], $events);
		$this->assertSame(PushOutbox::STATUS_PENDING, $row->getStatus());
		$this->assertSame(1, $row->getAttempts());
		$this->assertSame('completion_commit_failed', $row->getLastError());
	}

	public function testOutboxDoneFailureRollsBackWorkOrderFlagUpdateAndRequeues(): void
	{
		$events = [];
		$db = $this->completionDb(null, $events);
		$failure = new \RuntimeException('outbox done write failed');
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('claimForDrain')->willReturn(true);
		$mapper->expects($this->once())->method('markDone')->willReturnCallback(static function () use (&$events, $failure): void {
			$events[] = 'outbox_done_attempt';
			throw $failure;
		});
		$mapper->expects($this->once())->method('markFailed')
			->with($this->anything(), 'completion_commit_failed', 1760000000, false)
			->willReturnCallback($this->applyMarkFailedToRow());
		$svc = $this->service($mapper, true, true, $db, $this->successfulIssueInvoker());
		$row = $this->row();

		$this->assertSame('failed', $svc->pushRow($row));
		$this->assertSame(['tx_begin', 'wo_flag_update', 'outbox_done_attempt', 'tx_rollback'], $events);
		$this->assertSame(PushOutbox::STATUS_PENDING, $row->getStatus());
		$this->assertSame(1, $row->getAttempts());
	}

	public function testDrainRequeuesCompletionFailureWithoutCrashingTheBatch(): void
	{
		$events = [];
		$db = $this->completionDb(new \RuntimeException('wo flag write failed'), $events);
		$row = $this->row();
		$mapper = $this->createMock(PushOutboxMapper::class);
		$mapper->method('findRetryable')->willReturn([$row]);
		$mapper->method('claimForDrain')->willReturn(true);
		$mapper->expects($this->never())->method('markDone');
		$mapper->expects($this->once())->method('markFailed')
			->with($this->anything(), 'completion_commit_failed', 1760000000, false)
			->willReturnCallback($this->applyMarkFailedToRow());
		$svc = $this->service($mapper, true, true, $db, $this->successfulIssueInvoker());

		$this->assertSame(0, $svc->drain());
		$this->assertSame(PushOutbox::STATUS_PENDING, $row->getStatus());
		$this->assertSame(['tx_begin', 'wo_flag_update', 'tx_rollback'], $events);
	}
}
