// SPDX-License-Identifier: GPL-3.0-or-later
// Bindings and vars the Worker gets (wrangler.jsonc).
export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  // "true" only in env.dev (local and tests). check-config.mjs refuses it in production.
  ALLOW_DEV_LOGIN?: string;
  // Tests only: the Access public keys as JSON, instead of fetching them from Cloudflare.
  ACCESS_JWKS?: string;
}
