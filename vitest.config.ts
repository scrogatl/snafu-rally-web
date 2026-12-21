// Worker tests run inside the Workers runtime (Miniflare) with the env.dev config.
// Every test starts from an empty D1 and R2 with the migrations applied (tests/worker/setup.ts).
//
// Staff sign-in: a key pair is made here for each run. The public half goes to the Worker as
// ACCESS_JWKS (test only; check-config.mjs refuses it in production), the private half to the
// tests as TEST_ACCESS_PRIVATE_JWK so they can sign Access tokens.
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
import { exportJWK, generateKeyPair } from 'jose';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('migrations');
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const pub = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const priv = { ...(await exportJWK(privateKey)), kid: 'test-key', alg: 'RS256' };
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc', environment: 'dev' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ACCESS_JWKS: JSON.stringify({ keys: [pub] }),
            TEST_ACCESS_PRIVATE_JWK: JSON.stringify(priv),
          },
        },
      }),
    ],
    test: {
      include: ['tests/worker/**/*.test.ts'],
      setupFiles: ['./tests/worker/setup.ts'],
    },
  };
});
