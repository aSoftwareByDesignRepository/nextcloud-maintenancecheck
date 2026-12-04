<?php

declare(strict_types=1);

/**
 * Nextcloud only registers Composer dependencies from <app>/composer/autoload.php
 * (see OC_App::registerAutoloading). Production packages live in vendor/, so
 * bridge them here — otherwise PDF/QR/E-Rechnung runtime paths fatal on store installs.
 *
 * CRITICAL: Composer registers itself *prepended* by default. If vendor/ was
 * installed with require-dev (nextcloud/ocp stubs), a prepended loader shadows
 * the server's real OCP interfaces and can break the whole instance. Always
 * re-register appended so Nextcloud's autoloader wins for OCP and OC namespaces.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

$maintenancecheckVendorAutoload = __DIR__ . '/../vendor/autoload.php';
if (!is_file($maintenancecheckVendorAutoload)) {
	return;
}

$maintenancecheckLoader = require $maintenancecheckVendorAutoload;
if ($maintenancecheckLoader instanceof \Composer\Autoload\ClassLoader) {
	$maintenancecheckLoader->unregister();
	$maintenancecheckLoader->register(false);
}
