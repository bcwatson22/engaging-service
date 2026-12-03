import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';

import { redisClient } from '../redis/redis.module';
import type { Run } from './sync.ts';

const lockKey = 'ask-index:lock';
const lastKey = 'ask-index:last';

/* Bumped whenever a run changes the corpus, so cached answers built from the
   old one stop being served (see answer-cache.store.ts). */
const versionKey = 'ask-index:version';

/* Longer than a full run takes (seven sources and about 300 upserts, well
   under a minute), so the lock outlives any real run; short enough that a
   run killed mid-way by a deploy does not block the next for long. */
const lockSeconds = 10 * 60;

/* Deletes the lock only if this run still holds it. A plain DEL could remove
   a lock that had expired and been taken by the next run, letting a third
   start alongside it. */
const releaseScript = `if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0`;

/* Three commands a run: the lock, its release, and the record. The webhook's
   retries can make five runs in eight minutes, so a CMS publish costs at most
   15 commands here. */
@Injectable()
export class RunStore {
  constructor(@Inject(redisClient) private readonly client: IORedis) {}

  /* One index run at a time. The webhook's retries, the nightly run and a
     manual rebuild can otherwise overlap, and two runs reading the same
     source would both upsert its changes and could each delete what the
     other just wrote. */
  async acquire(runId: string): Promise<boolean> {
    return (
      (await this.client.set(lockKey, runId, 'EX', lockSeconds, 'NX')) === 'OK'
    );
  }

  async release(runId: string): Promise<void> {
    await this.client.eval(releaseScript, 1, lockKey, runId);
  }

  /* Only the last run is kept, for the status page to show later (phase 6 of
     the ask plan). */
  async record(run: Run): Promise<void> {
    await this.client.set(lastKey, JSON.stringify(run));
  }

  /* One command, and only on a run that changed something: a quiet nightly
     run leaves the cached answers valid. */
  async bumpVersion(): Promise<void> {
    await this.client.incr(versionKey);
  }
}

export { lastKey, lockKey, lockSeconds, releaseScript, versionKey };
