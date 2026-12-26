/**
 * Lua scripts for the AI job dispatcher and the provider call gate. Each script runs as one Redis command, so two workers
 * cannot admit two jobs of one user, or take the same permit. Per-user keys are built inside the script from a prefix
 * (ARGV). That is safe on a single Redis, which this app uses; a Redis cluster would need the keys declared up front.
 *
 * Invariant: a user is in `ready` only when the user has pending jobs and no running job.
 */

/** KEYS: ready, running. ARGV: userId, entry (JSON), pendingPrefix. Returns the pending length. */
export const ENQUEUE_SCRIPT = `
local pending = ARGV[3] .. ARGV[1]
local len = redis.call('RPUSH', pending, ARGV[2])
if len == 1 and redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 0 then
  redis.call('RPUSH', KEYS[1], ARGV[1])
end
return len
`;

/**
 * Admits the next pending job in round-robin order. KEYS: ready, running. ARGV: maxRunning, pendingPrefix, runningJobPrefix.
 * Returns the admitted entry (JSON) or nil when `maxRunning` is full or nothing is waiting.
 */
export const ADMIT_SCRIPT = `
if redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[1]) then
  return nil
end
while true do
  local user = redis.call('LPOP', KEYS[1])
  if not user then
    return nil
  end
  if redis.call('SISMEMBER', KEYS[2], user) == 0 then
    local pending = ARGV[2] .. user
    local raw = redis.call('LPOP', pending)
    if raw then
      local entry = cjson.decode(raw)
      redis.call('SADD', KEYS[2], user)
      redis.call('SET', ARGV[3] .. user, cjson.encode({
        jobId = entry.jobId,
        userId = user,
        trainerId = entry.trainerId,
        jobType = entry.jobType,
        queueName = entry.queueName,
        lockToken = entry.lockToken,
        estimatedCalls = entry.estimatedCalls
      }))
      if redis.call('LLEN', pending) > 0 then
        redis.call('RPUSH', KEYS[1], user)
      end
      return raw
    end
  end
end
`;

/**
 * Frees the running slot of a user. KEYS: ready, running. ARGV: userId, jobId ('' frees whatever is there), runningJobPrefix,
 * pendingPrefix. Returns 1 when a slot was freed, 0 when the running job is another one.
 */
export const RELEASE_SCRIPT = `
local key = ARGV[3] .. ARGV[1]
local current = redis.call('GET', key)
if current then
  if ARGV[2] ~= '' and cjson.decode(current).jobId ~= ARGV[2] then
    return 0
  end
  redis.call('DEL', key)
end
local removed = redis.call('SREM', KEYS[2], ARGV[1])
if removed == 1 and redis.call('LLEN', ARGV[4] .. ARGV[1]) > 0 then
  redis.call('RPUSH', KEYS[1], ARGV[1])
end
return 1
`;

/**
 * Removes a queued (not admitted) job of one user and trainer. KEYS: ready. ARGV: userId, jobId, pendingPrefix, trainerId.
 * Returns the removed entry (JSON) or nil.
 */
export const CANCEL_QUEUED_SCRIPT = `
local pending = ARGV[3] .. ARGV[1]
local items = redis.call('LRANGE', pending, 0, -1)
for _, raw in ipairs(items) do
  local entry = cjson.decode(raw)
  if entry.jobId == ARGV[2] and entry.trainerId == ARGV[4] then
    redis.call('LREM', pending, 1, raw)
    if redis.call('LLEN', pending) == 0 then
      redis.call('LREM', KEYS[1], 0, ARGV[1])
    end
    return raw
  end
end
return nil
`;

/**
 * Sliding 60-second window of provider call starts. KEYS: rpm (sorted set, score = start time ms).
 * ARGV: now (ms), windowMs, maxPerMinute, member. Returns 0 when the call is recorded, else the ms to wait.
 */
export const RPM_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[3]) then
  redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
  return 0
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2]
return tonumber(oldest) + tonumber(ARGV[2]) - tonumber(ARGV[1])
`;

/**
 * Takes a permit in FIFO order. KEYS: holders (score = expiry ms), waiting (score = arrival ms).
 * ARGV: now, expiry, ticket, maxConcurrent, staleBefore (ms). Returns 1 when the permit is taken, else 0 (poll again).
 */
export const ACQUIRE_PERMIT_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[5])
if not redis.call('ZSCORE', KEYS[2], ARGV[3]) then
  redis.call('ZADD', KEYS[2], ARGV[1], ARGV[3])
end
local first = redis.call('ZRANGE', KEYS[2], 0, 0)[1]
if first == ARGV[3] and redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[4]) then
  redis.call('ZREM', KEYS[2], ARGV[3])
  redis.call('ZADD', KEYS[1], ARGV[2], ARGV[3])
  return 1
end
return 0
`;
