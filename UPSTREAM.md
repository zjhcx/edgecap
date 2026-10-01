# Upstream attribution

- Project: https://github.com/tiagozip/cap
- Commit: ba093cdaf371b19368845f1658a065d81ce3bad2
- Standalone version: 3.1.14
- Core version: 0.1.3
- License: Apache-2.0, retained in LICENSE and vendor/core/LICENSE

`ui/` is based on upstream `standalone/public/`. The login page retains the original layout and distinguishes invalid passwords from service/database errors.
`vendor/core/` retains upstream challenge implementations and tests unchanged.
`src/` originates from upstream `standalone/src/`.

Adaptations:
- Replaced Redis storage with Neon SQL commands and migrations.
- Split app construction from the Vercel Bun server entrypoint.
- Replaced background timers with invocation-scoped maintenance.
- Persisted IP databases and progress in Neon; /tmp is an expendable local cache.
- Refreshed configuration across serverless instances and awaited CORS decisions.
- Registered background work with Vercel and completed metric writes before responses.
- Added cross-instance RSW generation coordination.
- Handled missing login/siteverify fields and exact site-key comparisons.
- Adjusted static file lookup to the bundled UI directory.
- Added deployment documentation and PostgreSQL-backed HTTP/storage tests.
