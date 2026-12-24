<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Integration;

use OCA\InventoryCheck\Db\BalanceMapper;
use OCA\InventoryCheck\Db\MovementMapper;
use OCA\InventoryCheck\Public\StockIssueRequest;
use OCA\InventoryCheck\Service\FlangeService as InventoryFlange;
use OCA\InventoryCheck\Service\ItemService;
use OCA\InventoryCheck\Service\LocationService;
use OCA\InventoryCheck\Service\MovementService;
use OCA\InventoryCheck\Service\QtyScale;
use OCA\MaintenanceCheck\Service\InventoryFlangeService;
use OCP\IConfig;
use OCP\Server;

/**
 * WP-S2-MN-F6 / AC-S2.2 — happy path: stock issues when F6 enabled + stock present.
 *
 * @group integration
 */
final class InventoryFlangeHappyPathIntegrationTest extends IntegrationTestCase
{
	private const ACTOR = 'admin';

	private ?bool $prevEnabled = null;
	private ?string $prevPolicy = null;
	private ?int $prevLocation = null;
	private ?string $prevIvMaintFlange = null;

	/** @var list<int> */
	private array $itemIds = [];

	protected function tearDown(): void
	{
		if (!class_exists(\OC::class)) {
			parent::tearDown();
			return;
		}
		try {
			$flange = Server::get(InventoryFlangeService::class);
			if ($this->prevEnabled !== null) {
				$flange->setEnabled($this->prevEnabled);
			}
			if ($this->prevPolicy !== null) {
				$flange->setLocationPolicy($this->prevPolicy);
			}
			$flange->setExplicitLocationId($this->prevLocation);
			if ($this->prevIvMaintFlange !== null) {
				Server::get(IConfig::class)->setAppValue(
					'inventorycheck',
					InventoryFlange::KEY_MAINT_ENABLED,
					$this->prevIvMaintFlange,
				);
			}
		} catch (\Throwable) {
		}
		parent::tearDown();
	}

	public function testIssueSucceedsAndPostsMaintWoMovement(): void
	{
		if (!class_exists(\OC::class)) {
			$this->markTestSkipped('Nextcloud runtime required');
		}
		if (!class_exists(ItemService::class) || !class_exists(StockIssueRequest::class)) {
			$this->markTestSkipped('InventoryCheck not available');
		}

		$flange = Server::get(InventoryFlangeService::class);
		$locations = Server::get(LocationService::class);
		$items = Server::get(ItemService::class);
		$movements = Server::get(MovementService::class);
		$balances = Server::get(BalanceMapper::class);
		$movementMapper = Server::get(MovementMapper::class);

		$this->prevEnabled = $flange->isEnabled();
		$this->prevPolicy = $flange->locationPolicy();
		$this->prevLocation = $flange->explicitLocationId();
		// IV gates the in-process StockIssueFacade with its own opt-in toggle
		// (StockIssueFacade::issueBySkuBundle → flange_disabled). The happy
		// path spans both apps, so enable and restore that side too.
		$ivConfig = Server::get(IConfig::class);
		$this->prevIvMaintFlange = $ivConfig->getAppValue('inventorycheck', InventoryFlange::KEY_MAINT_ENABLED, '0');
		$ivConfig->setAppValue('inventorycheck', InventoryFlange::KEY_MAINT_ENABLED, '1');

		// MovementService takes storage ints; the public facade takes display
		// quantities and converts via QtyScale. On an instance with fractional
		// quantities enabled (qty_scale=3, one-way) mixing the two would seed
		// 10 storage and issue 3000 → phantom insufficient_stock. Convert both.
		$seedQty = QtyScale::toStorage($ivConfig, 10);
		$issueQty = QtyScale::toStorage($ivConfig, 3);

		$suffix = bin2hex(random_bytes(3));
		$loc = $locations->create(self::ACTOR, [
			'code' => 'F6-L-' . $suffix,
			'name' => 'F6 Van',
			'kind' => 'van',
		]);
		$item = $items->create(self::ACTOR, [
			'sku' => 'F6-SKU-' . $suffix,
			'name' => 'F6 Filter',
			'uom' => 'pcs',
			'reorderLevel' => 0,
		]);
		$itemId = (int)$item['id'];
		$locId = (int)$loc['id'];
		$this->itemIds[] = $itemId;

		$movements->receive(self::ACTOR, $itemId, $locId, $seedQty, 'f6-seed');
		$before = $balances->findPair($itemId, $locId);
		$this->assertNotNull($before);
		$this->assertSame($seedQty, $before->getQty());

		$flange->setEnabled(true);
		$flange->setLocationPolicy(InventoryFlangeService::POLICY_EXPLICIT);
		$flange->setExplicitLocationId($locId);

		$woId = 920000 + random_int(1, 9999);
		$result = $flange->issueForWorkOrder(self::ACTOR, $woId, [
			['sku' => 'F6-SKU-' . $suffix, 'qty' => 3],
		]);

		$this->assertSame('ok', $result['sync'], 'code=' . (string)($result['code'] ?? ''));

		$after = $balances->findPair($itemId, $locId);
		$this->assertNotNull($after);
		$this->assertSame($seedQty - $issueQty, $after->getQty());

		$posted = $movementMapper->findByRef(StockIssueRequest::REF_MAINT_WO, $woId);
		$this->assertNotSame([], $posted);
		$qtySum = 0;
		foreach ($posted as $mov) {
			if ((int)$mov->getItemId() === $itemId) {
				$qtySum += abs((int)$mov->getQtyDelta());
			}
		}
		$this->assertSame($issueQty, $qtySum);

		// Idempotent replay must soft-succeed without double-consuming stock.
		$replay = $flange->issueForWorkOrder(self::ACTOR, $woId, [
			['sku' => 'F6-SKU-' . $suffix, 'qty' => 3],
		]);
		$this->assertSame('ok', $replay['sync']);
		$afterReplay = $balances->findPair($itemId, $locId);
		$this->assertNotNull($afterReplay);
		$this->assertSame($seedQty - $issueQty, $afterReplay->getQty());
	}
}
