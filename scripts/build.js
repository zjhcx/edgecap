import { mkdir, readFile, access, copyFile } from 'node:fs/promises';
// UI files are served by the application, preserving the upstream /public URL
// and cookie behavior. Do not expose login/dashboard HTML through the CDN.
for (const file of ['ui/login.html', 'ui/index.html', 'ui/share.html', 'vendor/core/src/hashwx-wasm.js']) await access(file);
const config = JSON.parse(await readFile('vercel.json', 'utf8'));
if (!config.bunVersion || !config.functions['api/server.js']) throw new Error('Invalid Vercel runtime configuration');
if (typeof config.functions['api/server.js'].includeFiles !== 'string') {
  throw new Error('Vercel functions.includeFiles must be a string glob');
}
// Vercel's Other preset requires a nonempty static output directory.
// The logo is public upstream and is also the favicon used by every page.
await mkdir('dist/public', { recursive: true });
await copyFile('ui/logo-small.webp', 'dist/public/logo-small.webp');
console.log('Vercel static output generated and application files verified. Run db:migrate once before serving traffic.');
