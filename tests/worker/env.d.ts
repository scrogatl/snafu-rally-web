// SPDX-License-Identifier: GPL-3.0-or-later
// Test bindings added in vitest.config.ts.
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    PHOTOS: R2Bucket;
    ASSETS: Fetcher;
    ACCESS_TEAM_DOMAIN: string;
    ACCESS_AUD: string;
    ALLOW_DEV_LOGIN?: string;
    ACCESS_JWKS?: string;
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
    TEST_ACCESS_PRIVATE_JWK: string;
    TEST_SPEC: string;
    TEST_WEB_HEADERS: string;
    TEST_WORKER_SOURCE: string;
  }
}
