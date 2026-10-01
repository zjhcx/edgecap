import { pg } from './setup.js';
import { expect, test } from 'bun:test';
import { setQueryForTests } from '../src/db.js';
import { handle } from '../src/handler.js';

for (const scenario of [
  { error: new Error('DATABASE_URL is required'), code: 'DATABASE_NOT_CONFIGURED' },
  { error: Object.assign(new Error('function cap_command(text, text[]) does not exist'), { code: '42883' }), code: 'DATABASE_NOT_INITIALIZED' },
  { error: Object.assign(new Error('relation "cap_storage" does not exist'), { code: '42P01' }), code: 'DATABASE_NOT_INITIALIZED' },
  { error: new Error('Connection failed: postgresql://secret:password@example/db'), code: 'STORAGE_UNAVAILABLE' },
]) {
  test(`login reports ${scenario.code} with 503 instead of a password rejection`, async () => {
    setQueryForTests(async () => { throw scenario.error; });
    try {
      const res = await handle(new Request('http://localhost/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ admin_key: process.env.ADMIN_KEY }),
      }));
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.success).toBe(false);
      expect(data.code).toBe(scenario.code);
      expect(JSON.stringify(data)).not.toContain('secret:password');
    } finally {
      setQueryForTests(async (text, params) => (await pg.query(text, params)).rows);
    }
  });
}
