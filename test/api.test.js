import './setup.js';
import { describe, expect, test, beforeAll } from 'bun:test';
import { handle } from '../src/handler.js';
import { db } from '../src/db.js';
import { createHash } from 'node:crypto';
import { hashwxReady, hashwxSeed, hashwxHash, hashwxTarget } from 'capjs-core';
import { prng } from '../vendor/core/src/prng.js';
let bearer, siteKey, secretKey;
async function request(path, method = 'GET', body, headers = {}) {
  const response = await handle(new Request(`http://localhost${path}`, {
    method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const data = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
  return { status: response.status, data, headers: response.headers };
}
const admin = () => ({ authorization: bearer });
async function solve(ch) {
  if (ch.format !== 2) {
    return Array.from({ length: ch.challenge.c }, (_, j) => {
      const i = j + 1, salt = prng(`${ch.token}${i}`, ch.challenge.s), target = prng(`${ch.token}${i}d`, ch.challenge.d);
      for (let n = 0; n < 1_000_000; n++) if (createHash('sha256').update(salt + n).digest('hex').startsWith(target)) return n;
      throw new Error('solver limit');
    });
  }
  const result = [];
  const state = await hashwxReady();
  for (const c of ch.challenges) {
    if (c.protocol === 'rsw') {
      const N = BigInt('0x' + c.payload.N); let y = BigInt('0x' + c.payload.x);
      for (let i = 0; i < c.payload.t; i++) y = y * y % N;
      result.push({ y: y.toString(16) });
    } else if (c.protocol === 'hashwx') {
      const p = c.payload, target = hashwxTarget(p.d), bytes = Buffer.from(p.c, 'hex');
      let found = false;
      for (let block = 0; block < 64 && !found; block++) {
        const seed = hashwxSeed(bytes, block);
        for (let k = 0; k < p.n; k++) {
          const nonce = BigInt(block * p.n + k);
          if (hashwxHash(state, seed, nonce) <= target) {
            result.push({ protocol: 'hashwx', nonce: String(nonce) }); found = true; break;
          }
        }
      }
      if (!found) throw new Error('hashwx solver limit');
    }
  }
  return result;
}
beforeAll(async () => {
  const login = await request('/auth/login', 'POST', { admin_key: process.env.ADMIN_KEY });
  expect(login.status).toBe(200);
  bearer = 'Bearer ' + btoa(JSON.stringify({ token: login.data.session_token, hash: login.data.hashed_token }));
  const created = await request('/server/keys', 'POST', { name: 'Integration', protocol: 'sha256-pow' }, admin());
  expect(created.status).toBe(200);
  ({ siteKey, secretKey } = created.data);
  await request(`/server/keys/${siteKey}/config`, 'PUT', { difficulty: 1, challengeCount: 2 }, admin());
});
describe('upstream API and UI compatibility', () => {
  test('original login and dashboard HTML, fonts and scripts', async () => {
    expect((await request('/')).data).toContain('admin_key');
    expect((await request('/', 'GET', undefined, { cookie: 'cap_authed=yes' })).data).toContain('Cap');
    expect((await request('/public/assets/style.css')).status).toBe(200);
    expect((await request('/public/js/dashboard.js', 'GET', undefined, { cookie: 'cap_authed=yes' })).status).toBe(200);
    expect((await request('/health/live')).data).toEqual({ status: 'ok' });
    expect((await request('/health')).status).toBe(200);
  });
  test('authentication errors and malformed verification input', async () => {
    expect((await request('/server/keys')).status).toBe(401);
    expect((await request('/auth/login', 'POST', { admin_key: 'wrong' })).status).toBe(401);
    expect((await request('/siteverify', 'POST', {})).status).toBe(400);
    expect((await request('/missing/challenge', 'POST', {})).status).toBe(404);
  });
  test('challenge → redeem → siteverify and concurrent replay protection', async () => {
    const { data: ch } = await request(`/${siteKey}/challenge`, 'POST', {});
    const body = { token: ch.token, solutions: await solve(ch) };
    const redemptions = await Promise.all(Array.from({ length: 4 }, () => request(`/${siteKey}/redeem`, 'POST', body)));
    expect(redemptions.filter(r => r.status === 200)).toHaveLength(1);
    const token = redemptions.find(r => r.status === 200).data.token;
    expect((await request('/siteverify', 'POST', { secret: 'bad', response: token })).status).toBe(403);
    const verifications = await Promise.all(Array.from({ length: 4 }, () => request('/siteverify', 'POST', { secret: secretKey, response: token })));
    expect(verifications.filter(r => r.data.success)).toHaveLength(1);
    expect(verifications.filter(r => r.status === 404)).toHaveLength(3);
    expect(await db.hgetall(`metrics:verified:${siteKey}`)).not.toEqual({});
  });
  test('siteverify also accepts form-urlencoded and site-key route', async () => {
    const { data: ch } = await request(`/${siteKey}/challenge`, 'POST', {});
    const { data: redeemed } = await request(`/${siteKey}/redeem`, 'POST', { token: ch.token, solutions: await solve(ch) });
    const res = await handle(new Request(`http://localhost/${siteKey}/siteverify`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: secretKey, response: redeemed.token }),
    }));
    expect(await res.json()).toEqual({ success: true });
  });
  test('HashWX and RSW protocols redeem successfully', async () => {
    for (const protocol of ['hashwx', 'rsw']) {
      await request(`/server/keys/${siteKey}/config`, 'PUT', { protocol, hashwxDifficulty: 50000, rswT: 10000 }, admin());
      const { data: ch } = await request(`/${siteKey}/challenge`, 'POST', {});
      expect(ch.format).toBe(2);
      expect(ch.challenges[0].protocol).toBe(protocol);
      const res = await request(`/${siteKey}/redeem`, 'POST', { token: ch.token, solutions: await solve(ch) });
      expect(res.data.success).toBe(true);
    }
  }, 60000);
  test('settings, site configuration and rate limits persist', async () => {
    expect((await request('/server/settings/ratelimit', 'PUT', { max: 2, duration: 1000 }, admin())).data).toEqual({ success: true });
    const headers = { 'x-forwarded-for': '192.0.2.7' };
    expect((await request(`/${siteKey}/challenge`, 'POST', {}, headers)).status).toBe(200);
    expect((await request(`/${siteKey}/challenge`, 'POST', {}, headers)).status).toBe(200);
    expect((await request(`/${siteKey}/challenge`, 'POST', {}, headers)).status).toBe(429);
    await request('/server/settings/ratelimit', 'PUT', { max: 30, duration: 5000 }, admin());
    expect((await request(`/server/keys/${siteKey}`,'GET', undefined, admin())).data.key.name).toBe('Integration');
  });
  test('CORS policy applies on the first request', async () => {
    await request(`/server/keys/${siteKey}/config`, 'PUT', { corsOrigins: ['https://allowed.example'] }, admin());
    const allowed = await request(`/${siteKey}/challenge`, 'POST', {}, { origin: 'https://allowed.example' });
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://allowed.example');
    const blocked = await request(`/${siteKey}/challenge`, 'POST', {}, { origin: 'https://blocked.example' });
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull();
  });
  test('site blocks and shares, scoped read-only API keys', async () => {
    await request(`/server/keys/${siteKey}/block-ip`, 'POST', { ip: '192.0.2.33' }, admin());
    expect((await request(`/${siteKey}/challenge`, 'POST', {}, { 'x-forwarded-for': '192.0.2.33' })).status).toBe(403);
    await request(`/server/keys/${siteKey}/unblock-ip`, 'POST', { ip: '192.0.2.33' }, admin());
    expect((await request(`/${siteKey}/challenge`, 'POST', {}, { 'x-forwarded-for': '192.0.2.33' })).status).toBe(200);
    const key = await request('/server/settings/apikeys', 'POST', { name: 'Reader', siteKeys: [siteKey], readonly: true }, admin());
    const bot = { authorization: 'Bot ' + key.data.apiKey };
    expect((await request('/server/keys', 'GET', undefined, bot)).status).toBe(200);
    expect((await request(`/server/keys/${siteKey}/config`, 'PUT', { name: 'no' }, bot)).status).toBe(403);
    expect((await request('/server/settings/apikeys', 'GET', undefined, bot)).status).toBe(403);
    const share = await request(`/server/keys/${siteKey}/shares`, 'POST', { name: 'Stats' }, admin());
    expect(share.status).toBe(200);
    expect((await request(`/server/keys/${siteKey}/shares`, 'GET', undefined, admin())).data).toHaveLength(1);
  });
  test('action binding and siteverify header mode / Envoy ext_authz route', async () => {
    await request(`/server/keys/${siteKey}/config`, 'PUT', {
      protocol: 'sha256-pow',
      difficulty: 1,
      challengeCount: 2,
      behavior: 'report',
      requireInteraction: false,
      detectAutomatedInteractions: true,
      sha256Fallback: true,
    }, admin());
    const keyInfo = await request(`/server/keys/${siteKey}`, 'GET', undefined, admin());
    expect(keyInfo.data.key.config.behavior).toBe('report');
    expect(keyInfo.data.key.config.requireInteraction).toBe(false);
    expect(keyInfo.data.key.config.detectAutomatedInteractions).toBe(true);
    expect(keyInfo.data.key.config.sha256Fallback).toBe(true);

    // Mismatched action is rejected with 403
    const { data: ch1 } = await request(`/${siteKey}/challenge?action=checkout`, 'POST', {});
    const { data: r1 } = await request(`/${siteKey}/redeem`, 'POST', { token: ch1.token, solutions: await solve(ch1) });
    expect(r1.success).toBe(true);
    const mismatch = await request('/siteverify', 'POST', { secret: secretKey, response: r1.token, action: 'login' });
    expect(mismatch.status).toBe(403);
    expect(mismatch.data.error).toBe('Action mismatch');

    // Header mode + Envoy wildcard path succeeds and returns action
    const { data: ch2 } = await request(`/${siteKey}/challenge?action=login`, 'POST', {});
    const { data: r2 } = await request(`/${siteKey}/redeem`, 'POST', { token: ch2.token, solutions: await solve(ch2) });
    expect(r2.success).toBe(true);
    const headerRes = await request('/siteverify/envoy/path', 'GET', undefined, {
      'x-cap-secret': secretKey,
      'x-cap-token': r2.token,
      'x-cap-action': 'login',
    });
    expect(headerRes.status).toBe(200);
    expect(headerRes.headers.get('cache-control')).toBe('no-store');
    expect(headerRes.data.success).toBe(true);
    expect(headerRes.data.action).toBe('login');

    // Header mode returns 403 on missing/invalid credentials
    const headerDenied = await request('/siteverify', 'GET', undefined, {
      'x-cap-secret': 'wrong',
      'x-cap-token': r2.token,
    });
    expect(headerDenied.status).toBe(403);
  });
  test('secret rotation and deletion', async () => {
    const rotated = await request(`/server/keys/${siteKey}/rotate-secret`, 'POST', {}, admin());
    expect(rotated.data.secretKey).not.toBe(secretKey);
    expect((await request(`/server/keys/${siteKey}`, 'DELETE', undefined, admin())).data).toEqual({ success: true });
    expect((await request(`/${siteKey}/challenge`, 'POST', {})).status).toBe(404);
  });
});
