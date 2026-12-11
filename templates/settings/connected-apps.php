<?php

declare(strict_types=1);

/**
 * FM-04 Connected apps (read-only probe).
 *
 * @var \OCP\IL10N $l
 */
$mnF6Enabled = false;
try {
	$mnF6Enabled = \OCP\Server::get(\OCP\IConfig::class)
		->getAppValue('maintenancecheck', 'f6_inventory_flange_enabled', '0') === '1';
} catch (\Throwable) {
	$mnF6Enabled = false;
}
$rows = [
	['name' => $l->t('InventoryCheck (stock issue)'), 'class' => 'OCA\\InventoryCheck\\Public\\StockIssueFacade', 'toggleKey' => 'f6'],
	['name' => $l->t('CustomerCheck (customers)'), 'class' => 'OCA\\CustomerCheck\\Public\\CrmCompanyLinkReadFacade'],
	['name' => $l->t('ArbeitszeitCheck (working time)'), 'class' => 'OCA\\ArbeitszeitCheck\\Public\\AzcAttentionReadFacade'],
	['name' => $l->t('TourCheck (tours / field service)'), 'class' => 'OCA\\TourCheck\\Public\\TcAttentionReadFacade'],
];
$mnAnyLive = false;
foreach ($rows as $row) {
	if (class_exists((string)$row['class']) && (($row['toggleKey'] ?? null) !== 'f6' || $mnF6Enabled)) {
		$mnAnyLive = true;
		break;
	}
}
?>
<section class="mn-card" aria-labelledby="mn-connected-apps-title">
	<header class="mn-card__header">
		<div class="mn-card__header-text">
			<h2 id="mn-connected-apps-title" class="mn-card__title"><?php p($l->t('Connected apps')); ?></h2>
			<p class="mn-card__lead"><?php p($l->t('This app can connect to other Check apps when they are installed. Nothing here is required — it works on its own.')); ?></p>
		</div>
	</header>
	<div class="mn-card__body">
		<?php if (!$mnAnyLive): ?>
			<p class="mn-card__lead"><?php p($l->t('No other Check apps installed. When you add more, they show up here automatically.')); ?></p>
		<?php endif; ?>
		<table class="mn-table">
			<thead>
				<tr>
					<th scope="col"><?php p($l->t('App')); ?></th>
					<th scope="col"><?php p($l->t('Status')); ?></th>
				</tr>
			</thead>
			<tbody>
			<?php foreach ($rows as $row):
				$mnLiveClass = class_exists((string)$row['class']);
				$mnState = !$mnLiveClass
					? $l->t('Not installed / integration not available')
					: ((($row['toggleKey'] ?? null) === 'f6' && !$mnF6Enabled)
						? $l->t('Muted (admin off)')
						: $l->t('Live'));
				?>
				<tr>
					<td data-label="<?php p($l->t('App')); ?>"><?php p($row['name']); ?></td>
					<td data-label="<?php p($l->t('Status')); ?>"><?php p($mnState); ?></td>
				</tr>
			<?php endforeach; ?>
			</tbody>
		</table>
	</div>
</section>
