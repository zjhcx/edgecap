# Upstream attribution

- Project: https://github.com/tiagozip/cap
- Base commit: ba093cdaf371b19368845f1658a065d81ce3bad2 (Standalone 3.1.14)
- Synced commit: 8d4da05 (capd 4.1.5 / widget 0.1.69 / capjs-core 0.1.26)
- License: Apache-2.0, retained in LICENSE and vendor/core/LICENSE

`ui/` is based on upstream `standalone/public/`. The login page retains the original layout and distinguishes invalid passwords from service/database errors. The tester page adds floating mode (`cap-floating.min.js`), invisible mode, inline widget mode, and action binding testing. The dashboard key settings add behavior scoring (`requireInteraction` for floating/invisible compatibility), automated interaction detection, and SHA-256 no-WASM fallback controls.
`vendor/core/` tracks upstream `core/` (`capjs-core` 0.1.26) with SHA-256 PoW, RSW, HashWX, instrumentation, behavior scoring, agent detection, and signal analysis.
`src/` originates from upstream `standalone/src/` with feature parity synced from `capd` 4.1.5.

Adaptations:
- Replaced Redis storage with Neon SQL commands and migrations.
- Split app construction from the Vercel Bun server entrypoint.
- Replaced background timers with invocation-scoped maintenance.
- Persisted IP databases and progress in Neon; /tmp is an expendable local cache.
- Refreshed configuration across serverless instances and awaited CORS decisions.
- Registered background work with Vercel and completed metric writes before responses.
- Added cross-instance RSW generation coordination.
- Handled missing login/siteverify fields and exact site-key comparisons.
- Synced `siteverify` header mode (`x-cap-secret`, `x-cap-token`, `x-cap-action`), `GET`/wildcard Envoy `ext_authz` routes, action binding verification, and rich token metadata (`riskFlags`, `behavior`, `agent`).
- Synced `?wasm=0` SHA-256 fallback (`sha256Fallback`), behavior scoring options (defaulting `requireInteraction: false` so floating/invisible modes work), and automated interaction detection.
- Updated default `WIDGET_VERSION` to `0.1.69` (serving `/assets/widget.js` and `/assets/floating.js` with `Cache-Control: public, max-age=3600`).
- Adjusted static file lookup to the bundled UI directory.
- Added deployment documentation and PostgreSQL-backed HTTP/storage tests.
