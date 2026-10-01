import { mkdir, readFile, access } from 'node:fs/promises';
// UI files are served by the application, preserving the upstream /public URL
// and cookie behavior. Do not expose login/dashboard HTML through the CDN.
await mkdir('dist', { recursive: true });
for (const file of ['ui/login.html', 'ui/index.html', 'ui/share.html', 'vendor/core/src/hashwx-wasm.js']) await access(file);
const config = JSON.parse(await readFile('vercel.json', 'utf8'));
if (!config.bunVersion || !config.functions['api/server.js']) throw new Error('Invalid Vercel runtime configuration');
if (typeof config.functions['api/server.js'].includeFiles !== 'string') {
  throw new Error('Vercel functions.includeFiles must be a string glob');
}
console.log('Vercel application files verified. Run db:migrate once before serving traffic.');
