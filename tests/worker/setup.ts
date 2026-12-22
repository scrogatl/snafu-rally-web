// SPDX-License-Identifier: GPL-3.0-or-later
// Runs around every test: wipes D1 and R2, then applies the migrations, so each test starts
// from an empty database (tests add their own data with seed()).
import { applyD1Migrations, env, reset } from 'cloudflare:test';
import { beforeEach } from 'vitest';

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
