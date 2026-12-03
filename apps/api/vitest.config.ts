import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: { NODE_ENV: 'test', OIDC_ALLOW_INSECURE: 'true', PUBLIC_URL: 'http://localhost:5173' },
  },
});
