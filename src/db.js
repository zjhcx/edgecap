import { neon } from '@neondatabase/serverless';

let sql;
let queryOverride;
// Tests inject an actual PostgreSQL-compatible engine; production always uses Neon.
export function setQueryForTests(query) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Test storage is unavailable in production');
  queryOverride = query;
}
export function getSql() {
  if (!sql) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    sql = neon(process.env.DATABASE_URL);
  }
  return sql;
}
const prefix = () => process.env.DATABASE_PREFIX || '';
const multiKey = new Set(['DEL', 'UNLINK', 'EXISTS', 'MGET']);
export async function send(command, args = []) {
  command = command.toUpperCase();
  args = args.flat().map(String);
  if (command !== 'PING' && args.length) {
    args = args.map((a, i) => i === 0 || multiKey.has(command) ? prefix() + a : a);
  }
  const query = queryOverride || ((text, values) => getSql().query(text, values));
  const rows = await query('SELECT cap_command($1, $2::text[]) AS result', [command, args]);
  const result = rows[0].result;
  return command === 'KEYS' ? result.map(k => k.slice(prefix().length)) : result;
}
const binaryMarker = 'cap:base64:';
export const db = { send, close() {} };
for (const command of ['get', 'getdel', 'incr', 'decr', 'expire', 'ttl', 'sadd', 'srem', 'smembers', 'scard', 'sismember', 'hget', 'hset', 'hmset', 'hmget', 'hgetall', 'hincrby', 'hdel', 'del', 'unlink', 'exists', 'mget']) {
  db[command] = (...args) => send(command, args);
}
db.set = (key, value, ...options) => send('SET', [key,
  Buffer.isBuffer(value) || value instanceof Uint8Array ? binaryMarker + Buffer.from(value).toString('base64') : value,
  ...options]);
db.getBuffer = async key => {
  const value = await db.get(key);
  return value == null ? null : value.startsWith(binaryMarker)
    ? Buffer.from(value.slice(binaryMarker.length), 'base64') : Buffer.from(value);
};
export const hgetall = key => db.hgetall(key);
export async function cleanupExpired() {
  const query = queryOverride || ((text, values) => getSql().query(text, values));
  return query('DELETE FROM cap_storage WHERE key IN (SELECT key FROM cap_storage WHERE expires_at <= now() LIMIT 1000)', []);
}
