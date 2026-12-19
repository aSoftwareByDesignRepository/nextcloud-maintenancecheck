<?php

declare(strict_types=1);

namespace OCA\MaintenanceCheck\Tests\Unit\Controller;

use OCA\MaintenanceCheck\Agent\AgentContext;
use OCA\MaintenanceCheck\Controller\MobileController;
use OCA\MaintenanceCheck\Exception\NotAuthenticatedException;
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
use OCP\IRequest;
use OCP\IUserManager;
use OCP\IUserSession;
use PHPUnit\Framework\MockObject\MockObject;
use PHPUnit\Framework\TestCase;

final class MobileControllerIdentityTest extends TestCase
{
	/**
	 * @return array{0: MobileController, 1: MobileGateService&MockObject, 2: VisitService&MockObject}
	 */
	private function controller(AccessControlService $access, AgentContext $context): array
	{
		$gate = $this->createMock(MobileGateService::class);
		$visits = $this->createMock(VisitService::class);
		$controller = new MobileController(
			$this->createMock(IRequest::class),
			$this->createMock(IUserSession::class),
			$access,
			$gate,
			$visits,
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
			$context,
		);
		return [$controller, $gate, $visits];
	}

	public function testArmedAgentIdentityResolvesWithoutSessionFallback(): void
	{
		$access = $this->createMock(AccessControlService::class);
		$access->expects($this->never())->method('currentUserId');
		$context = new AgentContext();
		$context->arm('agent-owner', 42, ['maintenancecheck:due:read']);
		[$controller, $gate, $visits] = $this->controller($access, $context);
		$gate->expects($this->once())->method('assertGatePassed')->with('agent-owner');
		$visits->expects($this->once())
			->method('due')
			->with('agent-owner', false, null)
			->willReturn(['ok' => true]);

		$this->assertSame(['ok' => true], $controller->due(null)->getData());
	}

	public function testUnarmedIdentityPropagatesNotAuthenticated(): void
	{
		$access = $this->createMock(AccessControlService::class);
		$access->expects($this->once())
			->method('currentUserId')
			->willThrowException(new NotAuthenticatedException());
		[$controller, $gate, $visits] = $this->controller($access, new AgentContext());
		$gate->expects($this->never())->method('assertGatePassed');
		$visits->expects($this->never())->method('due');

		$this->expectException(NotAuthenticatedException::class);
		$controller->due(null);
	}
}
