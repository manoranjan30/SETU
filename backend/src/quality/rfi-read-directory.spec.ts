import { QualityInspectionService } from './quality-inspection.service';

describe('Request-local RFI directory', () => {
  it('reuses one live actor directory in an approval dashboard and reloads on the next request', async () => {
    const service = Object.create(QualityInspectionService.prototype) as any;
    const getProjectDirectory = jest.fn().mockResolvedValueOnce({ actors: [{ userId: 4, projectRoleIds: [8] }], roles: [] })
      .mockResolvedValueOnce({ actors: [], roles: [] });
    service.approvalRuntimeService = { getProjectDirectory, getSignerSnapshot: jest.fn().mockResolvedValue({ displayName: 'Checker' }) };
    service.getInspections = jest.fn(async (projectId, _eps, _list, _viewer, _admin, _paging, reads) => {
      await service.readApprovalDirectory(projectId, reads);
      return [{ id: 9, status: 'PENDING', workflowSummary: { pendingStep: { assignedRoleId: 8 }, completedSteps: [] } }];
    });
    expect((await service.getApprovalDashboard(7, 4)).counts.pendingForMe).toBe(1);
    expect(getProjectDirectory).toHaveBeenCalledTimes(1);
    expect((await service.getApprovalDashboard(7, 4)).counts.pendingForMe).toBe(0);
    expect(getProjectDirectory).toHaveBeenCalledTimes(2);
  });
});
