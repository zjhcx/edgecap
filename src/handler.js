import { app } from './index.js';
import { loadAllSettings, checkCorsOrigin, corsDecisions } from './settings-cache.js';
import { loadIPDB } from './ipdb.js';
import { updateCache } from './assets.js';
import { cleanupExpired } from './db.js';
import { maintenance, withBackground } from './background.js';
import { storageErrorResponse } from './storage-error.js';

let lastCleanup = 0;

export async function handle(request) {
  const path = new URL(request.url).pathname;
  const isAssets = path === '/assets' || path.startsWith('/assets/');
  // Liveness, login HTML, and health readiness checks must not preload settings.
  const needsSettings =
    path !== '/' &&
    path !== '/health' &&
    path !== '/health/live' &&
    !path.startsWith('/public/') &&
    !isAssets;
  try {
    if (isAssets) {
      corsDecisions.set(request, true);
      await updateCache();
    } else if (needsSettings) {
      const rawIpdb = await loadAllSettings();
      const [corsAllowed] = await Promise.all([
        checkCorsOrigin(request),
        loadIPDB(rawIpdb),
      ]);
      corsDecisions.set(request, corsAllowed);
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
