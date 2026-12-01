import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function createCloudStores(Store) {
  const { SESSION_SECRET: secret, SESSION_ENCRYPTION_KEY: encodedKey } = process.env;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const key = Buffer.from(encodedKey || '', 'hex');
  if (!url || new URL(url).protocol !== 'https:' || !token ||
      !secret || Buffer.byteLength(secret) < 32 || !/^[a-f0-9]{64}$/i.test(encodedKey || '')) {
    throw new Error('Configura Redis HTTPS, SESSION_SECRET y SESSION_ENCRYPTION_KEY.');
  }

  const prefix = 'lrpd:' + (process.env.VERCEL_URL || 'manual') + ':';
  async function command(...args) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Redis devolvió HTTP ' + response.status);
    const payload = await response.json();
    if (payload.error) throw new Error('Redis rechazó la operación.');
    return payload.result;
  }

  function encrypt(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
  }

  function decrypt(value) {
    const data = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]));
  }

  function ttl(value) {
    return Math.max(1, new Date(value.cookie.expires).getTime() - Date.now());
  }

  class RedisSessions extends Store {
    get(id, callback) {
      command('GET', prefix + 'session:' + id)
        .then(value => value === null ? null : decrypt(value))
        .then(value => callback(null, value), callback);
    }

    set(id, value, callback) {
      command('SET', prefix + 'session:' + id, encrypt(value), 'PX', ttl(value))
        .then(() => callback(null), callback);
    }

    touch(id, value, callback) {
      command('PEXPIRE', prefix + 'session:' + id, ttl(value))
        .then(() => callback(null), callback);
    }

    destroy(id, callback) {
      command('DEL', prefix + 'session:' + id).then(() => callback(null), callback);
    }
  }

  let windowMs;
  const limiter = {
    init(options) { windowMs = options.windowMs; },
    async increment(id) {
      const [totalHits, remaining] = await command('EVAL',
        "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end; return {n, redis.call('PTTL', KEYS[1])}",
        1, prefix + 'login:' + id, windowMs);
      return { totalHits, resetTime: new Date(Date.now() + remaining) };
    },
    async decrement(id) {
      await command('EVAL', "if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then redis.call('DECR', KEYS[1]) end", 1, prefix + 'login:' + id);
    },
    async resetKey(id) { await command('DEL', prefix + 'login:' + id); }
  };

  return { secret, sessions: new RedisSessions(), limiter };
}
