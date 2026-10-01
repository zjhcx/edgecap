import { readFile } from 'node:fs/promises';
import { getSql } from '../src/db.js';
const migration = await readFile(new URL('../migrations/001_storage.sql', import.meta.url), 'utf8');
// Neon uses the extended query protocol: send each DDL statement separately.
const statements = migration.match(/CREATE TABLE[\s\S]*?;|CREATE INDEX[\s\S]*?;|CREATE OR REPLACE FUNCTION[\s\S]*/g);
const sql = getSql();
await sql.transaction(statements.map(statement => sql.query(statement)));
console.log('Neon schema installed.');
