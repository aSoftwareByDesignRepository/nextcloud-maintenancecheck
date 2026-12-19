<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Exception;

/**
 * No authenticated Nextcloud user. Maps to HTTP 401 `not_authenticated`.
 */
class NotAuthenticatedException extends \Exception
{
	public function __construct()
	{
		parent::__construct('not_authenticated');
	}

	public function getHttpStatus(): int
	{
		return 401;
	}
}
