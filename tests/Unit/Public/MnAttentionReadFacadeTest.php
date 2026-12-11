<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Public;

use OCA\MaintenanceCheck\Db\WorkOrderMapper;
use OCA\MaintenanceCheck\Public\MnAttentionReadFacade;
use OCA\MaintenanceCheck\Service\AccessControlService;
use OCP\IUser;
use OCP\IUserManager;
use PHPUnit\Framework\TestCase;
use Psr\Log\LoggerInterface;

final class MnAttentionReadFacadeTest extends TestCase
{
	private function facade(WorkOrderMapper $wos, AccessControlService $access, ?IUser $user): MnAttentionReadFacade
	{
		$users = $this->createMock(IUserManager::class);
		$users->method('get')->willReturn($user);
		return new MnAttentionReadFacade($wos, $access, $users, $this->createMock(LoggerInterface::class));
	}

	private function access(bool $canUse, bool $office): AccessControlService
	{
		$a = $this->createMock(AccessControlService::class);
		$a->method('canUseApp')->willReturn($canUse);
		$a->method('isOffice')->willReturn($office);
		$a->method('isAppAdmin')->willReturn(false);
		$a->method('isSystemAdmin')->willReturn(false);
		return $a;
	}

	public function testUnknownUserGetsNothing(): void
	{
		$f = $this->facade($this->createMock(WorkOrderMapper::class), $this->access(true, true), null);
		$this->assertSame([], $f->itemsForActor('ghost'));
		$this->assertSame([], $f->itemsForActor(''));
	}

	public function testNonOfficeGetsNothingEvenWithDrafts(): void
	{
		$wos = $this->createMock(WorkOrderMapper::class);
		$wos->method('countByStatus')->willReturn(4);
		$f = $this->facade($wos, $this->access(true, false), $this->createMock(IUser::class));
		$this->assertSame([], $f->itemsForActor('tech'));
	}

	public function testOfficeSeesActOnlyAggregates(): void
	{
		$wos = $this->createMock(WorkOrderMapper::class);
		$wos->method('countByStatus')->willReturnCallback(static fn (string $s): int => $s === 'draft' ? 3 : 0);
		$wos->method('countByInventorySync')->willReturnCallback(static fn (string $s): int => $s === 'failed' ? 2 : 0);
		$f = $this->facade($wos, $this->access(true, true), $this->createMock(IUser::class));
		$items = $f->itemsForActor('office1');
		$this->assertCount(2, $items);
		$this->assertSame('attention.work_orders_triage', $items[0]['labelKey']);
		$this->assertSame(3, $items[0]['count']);
		$this->assertSame('maintenancecheck.page.workOrders', $items[0]['deepLink']);
		$this->assertSame('push_failed', $items[1]['kind']);
		$this->assertSame(2, $items[1]['count']);
		// Identifiers/counts only — no row content keys.
		$this->assertSame(['kind', 'count', 'labelKey', 'severity', 'deepLink', 'viewCount'], array_keys($items[0]));
	}

	public function testZeroStateIsEmpty(): void
	{
		$wos = $this->createMock(WorkOrderMapper::class);
		$wos->method('countByStatus')->willReturn(0);
		$wos->method('countByInventorySync')->willReturn(0);
		$f = $this->facade($wos, $this->access(true, true), $this->createMock(IUser::class));
		$this->assertSame([], $f->itemsForActor('office1'));
	}
}
