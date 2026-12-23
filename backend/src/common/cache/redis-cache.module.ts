import { Global, Module } from '@nestjs/common';
import { RedisCacheService } from './redis-cache.service';
import { CacheInvalidationSubscriber } from './cache-invalidation.subscriber';

@Global()
@Module({
  providers: [RedisCacheService, CacheInvalidationSubscriber],
  exports: [RedisCacheService],
})
export class RedisCacheModule {}
