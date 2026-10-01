import { handle } from '../src/handler.js';

Bun.serve({
  port: Number(process.env.SERVER_PORT || 3000),
  hostname: process.env.SERVER_HOSTNAME || '0.0.0.0',
  fetch: handle,
});
