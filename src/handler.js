import { app } from './index.js';
import { loadHeaders, loadRatelimit, loadCorsDefault, loadFiltering, checkCorsOrigin, corsDecisions } from './settings-cache.js';
import { loadRswKeypair } from './rsw-store.js';
import { loadIPDB } from './ipdb.js';
import { updateCache } from './assets.js';
import { cleanupExpired } from './db.js';
import { maintenance, withBackground } from './background.js';
import { storageErrorResponse } from './storage-error.js';

let lastCleanup = 0;

export async function handle(request) {
  const path = new URL(request.url).pathname;
  // Liveness and the login HTML must not depend on a database connection.
  const needsStorage = path !== '/' && path !== '/health/live' && !path.startsWith('/public/');
  try {
    if (needsStorage) {
      await Promise.all([loadHeaders(), loadRatelimit(), loadCorsDefault(), loadFiltering()]);
      corsDecisions.set(request, path.startsWith("/assets/") || await checkCorsOrigin(request));
      await Promise.all([loadRswKeypair(), loadIPDB()]);
      if (path.startsWith('/assets/')) await updateCache();
      if (Date.now() - lastCleanup > 60000) {
        lastCleanup = Date.now();
        maintenance(cleanupExpired());
      }
    }
    return await withBackground(() => app.handle(request));
  } catch (error) {
    console.error('[cap] request failed:', error.message);
    return Response.json(storageErrorResponse(error), { status: 503 });
  }
}
