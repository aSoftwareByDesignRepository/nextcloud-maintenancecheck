<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Repair;

use OCA\MaintenanceCheck\Repair\BackfillFailedInventorySyncPushOutbox;
use PHPUnit\Framework\TestCase;

/**
 * FM-05 AC-6 backfill payload reconstruction (pure mapper path):
 * actor precedence completed_by > primary > creator, sku/qty filtering,
 * policy/location pass-through. No same-release symbols in the repair step
 * itself (SPEC §5A) — verified by source scan.
 */
final class BackfillFailedInventorySyncPushOutboxTest extends TestCase
{
	public function testPayloadUsesCompleterThenAssigneeThenCreator(): void
	{
		$lines = [['sku' => 'FILTER-42', 'qty' => 2]];
		$p = BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 5, 'completed_by' => 'tech', 'primary_user_id' => 'lead', 'created_by' => 'office'],
			$lines,
			'fail_if_ambiguous',
			12,
		);
		$this->assertSame('tech', $p['actorUid']);
		$this->assertSame(5, $p['woId']);
		$this->assertSame([['sku' => 'FILTER-42', 'qty' => 2]], $p['lines']);
		$this->assertSame('fail_if_ambiguous', $p['policy']);
		$this->assertSame(12, $p['locationId']);

		$p2 = BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 6, 'completed_by' => '', 'primary_user_id' => 'lead', 'created_by' => 'office'],
			$lines,
			'explicit_location_id',
			null,
		);
		$this->assertSame('lead', $p2['actorUid']);

		$p3 = BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 7, 'completed_by' => null, 'primary_user_id' => null, 'created_by' => 'office'],
			$lines,
			'explicit_location_id',
			null,
		);
		$this->assertSame('office', $p3['actorUid']);
	}

	public function testPayloadNullWithoutActorOrLines(): void
	{
		$this->assertNull(BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 5, 'completed_by' => '', 'primary_user_id' => '', 'created_by' => ''],
			[['sku' => 'X', 'qty' => 1]],
			'explicit_location_id',
			null,
		));
		$this->assertNull(BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 5, 'completed_by' => 'tech', 'primary_user_id' => '', 'created_by' => ''],
			[['sku' => ' ', 'qty' => 1], ['sku' => 'Y', 'qty' => 0]],
			'explicit_location_id',
			null,
		));
		$this->assertNull(BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 0, 'completed_by' => 'tech', 'primary_user_id' => '', 'created_by' => ''],
			[['sku' => 'X', 'qty' => 1]],
			'explicit_location_id',
			null,
		));
	}

	public function testPayloadTrimsSkuAndDropsZeroQty(): void
	{
		$p = BackfillFailedInventorySyncPushOutbox::payloadFor(
			['id' => 9, 'completed_by' => 'tech', 'primary_user_id' => '', 'created_by' => ''],
			[['sku' => '  BOLT-1 ', 'qty' => 3], ['sku' => 'NUT-2', 'qty' => 0]],
			'fail_if_ambiguous',
			4,
		);
		$this->assertSame([['sku' => 'BOLT-1', 'qty' => 3]], $p['lines']);
	}

	public function testRepairStepIsSelfContainedLegacySafe(): void
	{
		$src = (string)file_get_contents(dirname(__DIR__, 3) . '/lib/Repair/BackfillFailedInventorySyncPushOutbox.php');
		// §5A: raw literals, no dependency on same-release outbox classes.
		$this->assertStringContainsString("'failed', 'pending'", $src);
		$this->assertStringNotContainsString('StockPushOutboxService', $src);
		$this->assertStringNotContainsString('PushOutboxMapper', $src);
		$this->assertStringNotContainsString('JSON_THROW_ON_ERROR', $src);
	}

	public function testRegisteredAsPostMigrationStep(): void
	{
		$info = (string)file_get_contents(dirname(__DIR__, 3) . '/appinfo/info.xml');
		$this->assertStringContainsString('BackfillFailedInventorySyncPushOutbox', $info);
		$app = (string)file_get_contents(dirname(__DIR__, 3) . '/lib/AppInfo/Application.php');
		$this->assertStringContainsString('BackfillFailedInventorySyncPushOutbox::class', $app);
		$this->assertStringContainsString('$c->get(IDBConnection::class)', $app);
	}
}
