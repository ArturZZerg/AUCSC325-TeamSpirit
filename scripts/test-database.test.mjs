import assert from 'node:assert/strict';
import test from 'node:test';
import { findDatabaseTestFiles } from './test-database.mjs';

test('findDatabaseTestFiles selects guarded PostgreSQL suites and excludes unit-only suites', async () => {
  const files = await findDatabaseTestFiles();
  assert.ok(files.includes('test/account-db.spec.ts'));
  assert.ok(files.includes('test/canvas-sync.spec.ts'));
  assert.ok(files.includes('test/recovery-db.spec.ts'));
  assert.ok(!files.includes('test/auth-enumeration.spec.ts'));
  assert.deepEqual(files, [...files].sort());
});
