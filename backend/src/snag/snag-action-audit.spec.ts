import { SnagService } from './snag.service';
import { snagActionTimes } from './snag-action-time';
import { SnagItem, SnagItemStatus } from './entities/snag-item.entity';
import { SnagRoundDesnagPhaseStatus, SnagRoundSnagPhaseStatus } from './entities/snag-round.entity';

describe('Snag action audit', () => {
  const received = new Date('2026-12-15T12:30:00Z');

  it('stores phone time and server receipt independently, clamping future times', () => {
    expect(snagActionTimes('2026-12-15T10:00:00+05:30', received)).toEqual({
      actionAt: new Date('2026-12-15T04:30:00Z'), syncedAt: received,
    });
    expect(snagActionTimes('2026-12-15T20:00:00Z', received)).toEqual({ actionAt: received, syncedAt: received });
    expect(snagActionTimes(undefined, received)).toEqual({ actionAt: received, syncedAt: received });
    for (const invalid of ['2026-02-30T09:00:00Z', '2026-12-15', '2026-12-15T10:00:00', 'yesterday']) {
      expect(() => snagActionTimes(invalid, received)).toThrow('clientActionAt');
    }
  });

  it('allows new points in a submitted round until closure and strips related user records', () => {
    const service = Object.create(SnagService.prototype);
    const actor = { id: 2, displayName: 'Checker', passwordHash: 'secret', fcmToken: 'token' };
    const round = {
      snagPhaseStatus: SnagRoundSnagPhaseStatus.SUBMITTED,
      desnagPhaseStatus: SnagRoundDesnagPhaseStatus.APPROVED,
      finalClosureSignedBy: actor,
      items: [{ raisedBy: actor, rectifiedBy: { username: '9876543210' }, closedBy: actor }],
      levelClosures: [{ levelOrder: 1, closedBy: actor }],
    };
    const detail = service.serializeRound(round);
    expect(detail.canRaiseSnag).toBe(true);
    expect(detail.items[0]).toMatchObject({ raisedByName: 'Checker', rectifiedByName: null, closedByName: 'Checker' });
    expect(detail.items[0]).not.toHaveProperty('raisedBy');
    expect(JSON.stringify(detail)).not.toMatch(/passwordHash|fcmToken|9876543210/);
    expect(service.serializeRound({ ...round, finalClosureSignedAt: received }).canRaiseSnag).toBe(false);
    expect(service.serializeRound({ ...round, isSkipped: true }).canRaiseSnag).toBe(false);
    expect(service.serializeRound({ ...round, desnagPhaseStatus: SnagRoundDesnagPhaseStatus.LOCKED }).canRaiseSnag).toBe(false);
  });

  it('saves an attributable snapshot before clearing the active rectification', async () => {
    const original = { id: 7, snagRoundId: 9, snagListId: 3, status: SnagItemStatus.RECTIFIED,
      rectifiedById: 4, rectifiedAt: new Date('2026-12-15T04:30:00Z'),
      rectifiedSyncedAt: received, rectificationNotes: 'Tile replaced' };
    const current = { ...original };
    const repo = { findOne: jest.fn().mockResolvedValue(current), save: jest.fn() };
    const userRepo = { find: jest.fn().mockResolvedValue([
      { id: 4, displayName: 'Maker' }, { id: 2, displayName: 'Checker' },
    ]) };
    const service = Object.assign(Object.create(SnagService.prototype), {
      requireItem: jest.fn().mockResolvedValue(original),
      requireRoundById: jest.fn().mockResolvedValue({ id: 9 }),
      requireActiveVerifierStep: jest.fn().mockResolvedValue({ stepOrder: 1 }),
      isAdminUser: jest.fn().mockResolvedValue(false),
      snagItemRepo: { manager: { transaction: (run: Function) => run({
        getRepository: (entity: unknown) => entity === SnagItem ? repo : userRepo,
      }) } },
      syncChecklistStatusForSnag: jest.fn(), snagListRepo: { update: jest.fn() },
      snagRoundRepo: { save: jest.fn() }, logAdminSnagOverride: jest.fn(), getListDetail: jest.fn(),
    });
    await service.rejectRectification(1, 7, { remarks: 'Finish still uneven' }, 2);
    expect(repo.save).toHaveBeenCalledWith(expect.objectContaining({
      status: SnagItemStatus.OPEN, rectifiedById: null, rectifiedAt: null, rectifiedSyncedAt: null,
      notSatisfactoryCount: 1,
      rectificationHistory: [expect.objectContaining({
        rectifiedByName: 'Maker', rectifiedAt: original.rectifiedAt.toISOString(),
        rectifiedSyncedAt: received.toISOString(), rectificationNotes: 'Tile replaced',
        rejectedById: 2, rejectedByName: 'Checker', remarks: 'Finish still uneven',
      })],
    }));
  });
});
