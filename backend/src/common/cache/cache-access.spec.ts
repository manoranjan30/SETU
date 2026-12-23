import { EpsController } from '../../eps/eps.controller';
import { EpsService } from '../../eps/eps.service';
import { RedisCacheService } from './redis-cache.service';
import { ForbiddenException } from '@nestjs/common';

describe('Cache access boundary', () => {
  it('checks the vendor project grant before looking up an EPS tree, even on a warm cache', async () => {
    const service = { getProjectTree: jest.fn(async (id: number) => [{ id }]) };
    const cache = { read: jest.fn(async () => [{ id: 7 }]) };
    const controller = new EpsController(service as unknown as EpsService, cache as unknown as RedisCacheService);
    expect(await controller.getProjectTree(7, { user: { isTempUser: true, project_ids: [7] } })).toEqual([{ id: 7 }]);
    expect(cache.read).toHaveBeenCalledTimes(1);
    expect(() => controller.getProjectTree(7, { user: { isTempUser: true, project_ids: [8] } })).toThrow(ForbiddenException);
    expect(cache.read).toHaveBeenCalledTimes(1);
  });
});
