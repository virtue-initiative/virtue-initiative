import { readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import { defineWorkersProject } from '@cloudflare/vitest-pool-workers/config';
import { writeWranglerConfig } from '../scripts/cf-config';
import { TEST_APP_STORE_ROOT_SHA256 } from './test/app-store-test-keys';

// The pool reads bindings from a Wrangler config file, so it gets staging's from
// cloudflare.config.ts through one generated in .cloudflare/.
const configPath = await writeWranglerConfig('api', 'staging');

// The pool starts a Worker process for every test file at once: 33 of them and 6 GB of
// memory. So the files are split into a few groups, and each group's files run one after
// another in one Worker. Four was the fastest on 8 cores, and uses under 2 GB.
const GROUPS = Number(process.env.API_TEST_GROUPS) || Math.min(4, availableParallelism());

// Shares the files out by size, which is close enough to how long they take.
function groupTestFiles(count: number): string[][] {
  const files = readdirSync('test', { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => ({ path: `test/${name}`, size: statSync(`test/${name}`).size }))
    .sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
  const groups = Array.from({ length: count }, () => ({ size: 0, files: [] as string[] }));
  for (const file of files) {
    const smallest = groups.reduce((a, b) => (b.size < a.size ? b : a));
    smallest.size += file.size;
    smallest.files.push(file.path);
  }
  return groups.map((group) => group.files).filter((group) => group.length > 0);
}

export default defineConfig({
  test: {
    projects: groupTestFiles(GROUPS).map((include, i) =>
      defineWorkersProject({
        test: {
          name: `api-${i + 1}`,
          include,
          setupFiles: ['./test/setup.ts'],
          // Bundles these once. Otherwise every group fetches the AWS SDK's few hundred modules
          // one at a time.
          deps: {
            optimizer: {
              ssr: {
                enabled: true,
                include: [
                  '@aws-sdk/client-sesv2',
                  'zod',
                  '@hono/zod-validator',
                  'hono',
                  'hono/cors',
                  'hono/cookie',
                  'hono/http-exception',
                  'jose',
                  'uuid',
                  '@msgpack/msgpack',
                  '@noble/hashes/sha2.js',
                  'fast-check',
                ],
              },
            },
          },
          poolOptions: {
            workers: {
              singleWorker: true,
              wrangler: { configPath },
              miniflare: {
                bindings: {
                  AWS_ACCESS_KEY_ID: 'test-aws-key',
                  AWS_SECRET_ACCESS_KEY: 'test-aws-secret',
                  EMAIL_DELIVERY_MODE: 'log',
                  // As in local dev, so batch URLs point at GET /r2/* and it is served (API-040).
                  R2_URL: 'http://localhost/r2',
                  DEV_R2_ROUTE: 'true',
                  // Checked by the siteverify stub in test/setup.ts.
                  TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
                  LOGIN_SALT_SECRET: 'test-login-salt-secret',
                  SNS_TOPIC_ARNS:
                    'arn:aws:sns:us-east-1:111111111111:old-ses-events, arn:aws:sns:us-east-1:222222222222:ses-events',
                  // Pins the test chain in test/app-store-test-keys.ts instead of Apple's root.
                  APP_STORE_ROOT_SHA256: TEST_APP_STORE_ROOT_SHA256,
                },
              },
            },
          },
          testTimeout: 10000,
        },
      }),
    ),
  },
});
