import './setup.js';
import { describe, expect, test } from 'bun:test';
import { db } from '../src/db.js';

describe('PostgreSQL storage semantics', () => {
  test('NX claim accepts exactly one concurrent contender', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => db.send('SET', ['race:nonce', '1', 'NX', 'EX', '30'])));
    expect(results.filter(r => r === 'OK')).toHaveLength(1);
    expect(await db.ttl('race:nonce')).toBeGreaterThan(0);
  });
  test('GETDEL consumes a token exactly once', async () => {
    await db.set('race:token', 'valid');
    const results = await Promise.all(Array.from({ length: 20 }, () => db.getdel('race:token')));
    expect(results.filter(r => r === 'valid')).toHaveLength(1);
  });
  test('concurrent counters do not lose increments', async () => {
    await Promise.all(Array.from({ length: 30 }, () => db.incr('race:count')));
    expect(await db.get('race:count')).toBe('30');
    await Promise.all(Array.from({ length: 30 }, () => db.hincrby('race:metrics', 'bucket', 1)));
    expect(await db.hget('race:metrics', 'bucket')).toBe('30');
  });
  test('expired values disappear and NX can replace them', async () => {
    await db.set('expired', 'old', 'PX', '1');
    await Bun.sleep(10);
    expect(await db.get('expired')).toBeNull();
    expect(await db.ttl('expired')).toBe(-2);
    expect(await db.send('SET', ['expired', 'new', 'NX'])).toBe('OK');
  });
  test('hashes, sets, missing fields, binary blobs and deletion', async () => {
    await db.hmset('hash', ['a', '1', 'b', '2']);
    expect(await db.hmget('hash', ['a', 'missing', 'b'])).toEqual(['1', null, '2']);
    expect(await db.hgetall('hash')).toEqual({ a: '1', b: '2' });
    expect(await db.sadd('set', 'a', 'a', 'b')).toBe(2);
    expect((await db.smembers('set')).sort()).toEqual(['a', 'b']);
    expect(await db.srem('set', 'a')).toBe(1);
    const bytes = Buffer.from([0, 255, 1, 128]);
    await db.set('binary', bytes);
    expect(await db.getBuffer('binary')).toEqual(bytes);
    expect(await db.del('hash', 'set', 'binary')).toBe(3);
  });
  test('database prefix isolates instances', async () => {
    process.env.DATABASE_PREFIX = 'isolated:';
    try {
      await db.set('count', 'other');
      expect(await db.send('KEYS', ['count'])).toEqual(['count']);
      expect(await db.get('race:count')).toBeNull();
    } finally { delete process.env.DATABASE_PREFIX; }
  });
});
