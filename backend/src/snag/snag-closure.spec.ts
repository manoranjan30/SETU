import { SnagService } from './snag.service';
import { SnagListStatus } from './entities/snag-list.entity';
import { SnagItemStatus } from './entities/snag-item.entity';
import { SnagReleaseApprovalStepStatus } from './entities/snag-release-approval-step.entity';

describe('Snag verifier level closure', () => {
  function setup(options: { next?: boolean; items?: object[]; allowed?: boolean } = {}) {
    const list = { id: 10, currentRound: 1, overallStatus: SnagListStatus.READY_FOR_SNAG };
    const round = { id: 11, roundNumber: 1, snagList: list };
    const activeStep = {
      stepOrder: 1, stepName: 'Checker 1', status: SnagReleaseApprovalStepStatus.PENDING,
    };
    const nextStep = {
      stepOrder: 2, stepName: 'Checker 2', status: SnagReleaseApprovalStepStatus.WAITING,
    };
    const service = Object.assign(Object.create(SnagService.prototype), {
      requireRoundById: jest.fn().mockResolvedValue(round),
      ensureRoundVerifierWorkflow: jest.fn().mockResolvedValue({
        activeStep, steps: options.next ? [activeStep, nextStep] : [activeStep],
      }),
      isAdminUser: jest.fn().mockResolvedValue(false),
      canUserActOnStep: jest.fn().mockResolvedValue(options.allowed ?? true),
      snagItemRepo: { find: jest.fn().mockResolvedValue(options.items ?? []) },
      userRepo: { findOne: jest.fn().mockResolvedValue(null) },
      levelClosureRepo: {
        findOneBy: jest.fn().mockResolvedValue(null),
        upsert: jest.fn(),
      },
      approvalStepRepo: { save: jest.fn() },
      snagRoundRepo: { save: jest.fn() },
      snagListRepo: { save: jest.fn() },
      getMaxRoundNumber: jest.fn().mockResolvedValue(2),
      triggerMilestoneRefresh: jest.fn(),
      logAdminSnagOverride: jest.fn(),
      getListDetail: jest.fn().mockResolvedValue(list),
    });
    return { service, list, round, nextStep };
  }

  it('requires explicit confirmation for a zero-point level', async () => {
    const { service } = setup();
    await expect(service.closeVerifierLevel(1, 11, {}, 2, 1)).rejects.toMatchObject({ status: 400 });
    expect(service.levelClosureRepo.upsert).not.toHaveBeenCalled();
  });

  it('signs the only level and leaves the next stage waiting for Maker readiness', async () => {
    const { service, list } = setup();
    await service.closeVerifierLevel(1, 11, { closeWithoutPoints: true, signatureData: 'signed' }, 2, 1);
    expect(service.levelClosureRepo.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ closedById: 2, signatureData: 'signed', remarks: 'Closed without snag points' }),
      ['snagRoundId', 'levelOrder'],
    );
    expect(list.currentRound).toBe(1);
    expect(list.overallStatus).toBe(SnagListStatus.RELEASED);
  });

  it('opens the next verifier level without closing the stage', async () => {
    const { service, list, nextStep } = setup({ next: true });
    await service.closeVerifierLevel(1, 11, { closeWithoutPoints: true }, 2, 1);
    expect(nextStep.status).toBe(SnagReleaseApprovalStepStatus.PENDING);
    expect(list.overallStatus).toBe(SnagListStatus.READY_FOR_SNAG);
  });

  it('does not allow a stale empty-level request to close a level that now has points', async () => {
    const { service } = setup({ items: [{ verifierLevelOrder: 1, status: SnagItemStatus.CLOSED }] });
    await expect(service.closeVerifierLevel(1, 11, { closeWithoutPoints: true }, 2, 1))
      .rejects.toMatchObject({ status: 409 });
  });

  it('still requires the assigned checker', async () => {
    const { service } = setup({ allowed: false });
    await expect(service.closeVerifierLevel(1, 11, { closeWithoutPoints: true }, 2, 1))
      .rejects.toMatchObject({ status: 400 });
  });

  it('acknowledges a matching replay without advancing the workflow again', async () => {
    const { service, list } = setup();
    service.levelClosureRepo.findOneBy.mockResolvedValue({
      closedById: 2, closedAt: new Date(), signatureData: 'signed', remarks: 'Closed without snag points',
    });
    await expect(service.closeVerifierLevel(1, 11, { closeWithoutPoints: true, signatureData: 'signed' }, 2, 1))
      .resolves.toBe(list);
    expect(service.ensureRoundVerifierWorkflow).not.toHaveBeenCalled();
    expect(service.levelClosureRepo.upsert).not.toHaveBeenCalled();
  });
});
