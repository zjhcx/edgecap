import { pg } from './setup.js';
import { expect, test } from 'bun:test';
import { setQueryForTests } from '../src/db.js';
import { handle } from '../src/handler.js';

async function countQueries(fn) {
  let count = 0;
  const commands = [];
  setQueryForTests(async (text, params) => {
    count++;
    if (params?.[0]) commands.push(params[0]);
    return (await pg.query(text, params)).rows;
  });
  try {
    const result = await fn();
    return { result, count, commands };
  } finally {
    setQueryForTests(async (text, params) => (await pg.query(text, params)).rows);
  }
}

test('hot paths stay within minimized DB round-trip budgets', async () => {
  const login = await countQueries(() =>
    handle(new Request('http://localhost/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ admin_key: process.env.ADMIN_KEY }),
    })),
  );
  expect(login.result.status).toBe(200);
  expect(login.commands[0]).toBe('MGET');
  expect(login.count).toBeLessThanOrEqual(4);

  const loginData = await login.result.json();
  const bearer = 'Bearer ' + btoa(JSON.stringify({ token: loginData.session_token, hash: loginData.hashed_token }));
  const createdRes = await handle(new Request('http://localhost/server/keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: bearer },
    body: JSON.stringify({ name: 'Perf', protocol: 'sha256-pow' }),
  }));
  const { siteKey } = await createdRes.json();

  const health = await countQueries(() => handle(new Request('http://localhost/health')));
  expect(health.result.status).toBe(200);
  expect(health.count).toBeLessThanOrEqual(1);

  const challengeWithOrigin = await countQueries(() =>
    handle(new Request(`http://localhost/${siteKey}/challenge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://perf.example' },
      body: '{}',
    })),
  );
  expect(challengeWithOrigin.result.status).toBe(200);
  // 1 MGET (settings) + 1 HMGET (key shared across CORS, ratelimit, handler) + 1 HGETALL (blocked)
  expect(challengeWithOrigin.commands.filter(c => c === 'HMGET')).toHaveLength(1);
  expect(challengeWithOrigin.count).toBeLessThanOrEqual(4);

  const siteverify = await countQueries(() =>
    handle(new Request('http://localhost/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: 'bad', response: `${siteKey}:id:secret` }),
    })),
  );
  expect(siteverify.result.status).toBe(403);
  // 1 MGET (settings) + 1 HGET (secretHash)
  expect(siteverify.count).toBe(2);
});
