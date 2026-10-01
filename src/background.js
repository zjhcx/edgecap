import { AsyncLocalStorage } from 'node:async_hooks';
import { waitUntil } from '@vercel/functions';
const context = new AsyncLocalStorage();
export function background(promise) {
  const handled = Promise.resolve(promise).catch(error => console.error('[cap] background task:', error.message));
  const pending = context.getStore();
  if (pending) pending.push(handled);
  else if (process.env.VERCEL) waitUntil(handled);
  return handled;
}
// Wait for short metric writes before returning a response. Long maintenance
// jobs use Vercel waitUntil, so they survive the end of the HTTP invocation.
export async function withBackground(run) {
  const pending = [];
  return context.run(pending, async () => {
    const response = await run();
    while (pending.length) await Promise.all(pending.splice(0));
    return response;
  });
}
export function maintenance(promise) {
  const handled = Promise.resolve(promise).catch(error => console.error('[cap] maintenance:', error.message));
  if (process.env.VERCEL) waitUntil(handled);
  else background(handled);
  return handled;
}
