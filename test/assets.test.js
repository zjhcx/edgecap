import './setup.js';
import { expect, test } from 'bun:test';
import { handle } from '../src/handler.js';
import { db } from '../src/db.js';

test('asset fetch failures remain retryable; successful resources are cached in Neon', async () => {
  const originalFetch = globalThis.fetch;
  process.env.ENABLE_ASSETS_SERVER = 'true';
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return new Response('Unavailable', { status: 503 }); };
    const failed = await handle(new Request('http://localhost/assets/widget.js'));
    expect(failed.status).toBe(503);
    expect(await db.get('asset:cache-config')).toBeNull();
    const fetchedUrls = [];
    globalThis.fetch = async url => {
      calls++;
      fetchedUrls.push(String(url));
      return String(url).endsWith('.wasm')
        ? new Response(Uint8Array.from([0, 97, 115, 109]))
        : new Response('/* official resource fixture */');
    };
    const success = await handle(new Request('http://localhost/assets/widget.js'));
    expect(success.status).toBe(200);
    expect(await success.text()).toContain('official resource fixture');
    expect(fetchedUrls.some(u => u.includes('@cap.js/widget@0.1.69/cap-floating.min.js'))).toBe(true);
    const afterFill = calls;
    const floating = await handle(new Request('http://localhost/assets/floating.js'));
    expect(floating.status).toBe(200);
    expect(floating.headers.get('content-type')).toBe('text/javascript');
    expect(floating.headers.get('cache-control')).toBe('public, max-age=3600');
    const wasm = await handle(new Request('http://localhost/assets/hashwx.wasm'));
    expect(wasm.status).toBe(200);
    expect(wasm.headers.get('content-type')).toBe('application/wasm');
    expect(new Uint8Array(await wasm.arrayBuffer())).toEqual(Uint8Array.from([0, 97, 115, 109]));
    expect(calls).toBe(afterFill);
  } finally {
    globalThis.fetch = originalFetch;
    process.env.ENABLE_ASSETS_SERVER = 'false';
  }
});
