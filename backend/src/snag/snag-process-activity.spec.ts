import { NotFoundException } from '@nestjs/common';
import { SnagService } from './snag.service';

describe('Snag activity descriptions', () => {
  function setup() {
    const processActivityRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((record) => record),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const listProcessSteps = jest.fn().mockResolvedValue([]);
    const service: SnagService = Object.assign(Object.create(SnagService.prototype), {
      processStepRepo: { findOne: jest.fn().mockResolvedValue({ id: 3 }) },
      processActivityRepo,
      listProcessSteps,
    });
    return { service, processActivityRepo, listProcessSteps };
  }

  it('saves a multiline description on a mapped checklist activity', async () => {
    const { service, processActivityRepo } = setup();
    await service.addProcessActivity(2, {
      processStepId: 3,
      activityId: 4,
      description: '  Inspect tile alignment.\nCheck grout joints.  ',
    });
    expect(processActivityRepo.save).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 2,
      processStepId: 3,
      activityId: 4,
      description: 'Inspect tile alignment.\nCheck grout joints.',
    }));
  });

  it('clears only the description on the requested project mapping', async () => {
    const { service, processActivityRepo, listProcessSteps } = setup();
    await service.updateProcessActivityDescription(2, 7, '   ');
    expect(processActivityRepo.update).toHaveBeenCalledWith(
      { id: 7, projectId: 2 },
      { description: null },
    );
    expect(listProcessSteps).toHaveBeenCalledWith(2);
  });

  it('rejects mappings outside the requested project', async () => {
    const { service, processActivityRepo } = setup();
    processActivityRepo.update.mockResolvedValue({ affected: 0 });
    await expect(service.updateProcessActivityDescription(2, 7, 'Notes'))
      .rejects.toBeInstanceOf(NotFoundException);
  });
});
