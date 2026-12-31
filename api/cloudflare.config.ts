import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindings, defineConfig, triggers } from 'cf/config';
import { CRONS } from './src/crons.ts';

// src/generated/ is not committed. Writing it here covers dev, deploy and the tests, which
// all load this file first (docs/text.md).
execFileSync('bun', [resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/text.ts')], {
  stdio: 'inherit',
});

// Select a deployment with `--mode prod` or `--mode staging`. Local dev, tests and
// seeding use staging's bindings. `--mode launch` is staging too, under its own name so
// scripts/launch.sh can hand the dev server a `.dev.vars.launch` of its own, and `--mode e2e`
// does the same for `just e2e-fake` (`.dev.vars.e2e`). Modes don't
// inherit from each other, so anything they share is built here once.
const MODES = {
  prod: {
    name: 'api',
    db: { name: 'app-db', id: '141a161a-a16b-41cb-a8b3-e5e40803391a' },
    donateDb: { name: 'donate-db', id: 'e5917246-2afa-445e-8aa4-9cd7d240bc11' },
    bucket: 'app-bucket',
    routes: ['api.virtueinitiative.org/*', 'app.virtueinitiative.org/api/*'],
    vars: {
      R2_URL: 'https://r2.virtueinitiative.org',
      APP_URL: 'https://app.virtueinitiative.org',
      // API-072: only App Store downloads. TestFlight and App Review builds are Sandbox, even
      // the ones that talk to this API, so their notifications are ignored here.
      APP_STORE_ENVIRONMENT: 'Production',
      LANDING_URL: 'https://virtueinitiative.org',
      SNS_TOPIC_ARNS:
        'arn:aws:sns:us-east-1:599243104123:virtue-ses-bounces,arn:aws:sns:us-east-1:599243104123:virtue-ses-complaints,arn:aws:sns:us-east-1:599243104123:virtue-newsletter-events',
    },
  },
  staging: {
    name: 'staging-api',
    db: { name: 'staging-app-db', id: 'f00a68e9-9ca0-4fa9-98e9-c135a489df3f' },
    donateDb: { name: 'staging-donate-db', id: '0eb0216c-c399-425b-9e60-c569f75fee02' },
    bucket: 'staging-app-bucket',
    routes: ['staging.app.virtueinitiative.org/api/*'],
    vars: {
      R2_URL: 'https://staging.r2.virtueinitiative.org',
      APP_URL: 'https://staging.app.virtueinitiative.org',
      APP_STORE_ENVIRONMENT: 'Sandbox',
      LANDING_URL: 'https://staging.virtueinitiative.org',
      SNS_TOPIC_ARNS:
        'arn:aws:sns:us-east-1:599243104123:virtue-ses-bounces,arn:aws:sns:us-east-1:599243104123:virtue-ses-complaints,arn:aws:sns:us-east-1:599243104123:virtue-newsletter-events',
    },
  },
};

// help@virtueinitiative.org's account. CLOUDFLARE_ACCOUNT_ID, when set, wins.
const ACCOUNT_ID = '5bf62eb0ef0229b690dfeb2513b5bd54';

const SHARED_VARS = {
  API_BASE_PATH: '/api',
  APP_NAME: 'Virtue Initiative',
  AWS_SES_REGION: 'us-east-1',
  AWS_SES_FROM_EMAIL: 'notifications@virtueinitiative.org',
  EMAIL_DELIVERY_MODE: 'ses',
  BUG_REPORT_EMAIL: 'help@virtueinitiative.org',
};

export default defineConfig(({ mode }) => {
  if (mode !== 'prod' && mode !== 'staging' && mode !== 'launch' && mode !== 'e2e') {
    throw new Error(`Pass --mode prod or --mode staging (got ${mode}).`);
  }
  const m = MODES[mode === 'launch' || mode === 'e2e' ? 'staging' : mode];
  const vars: Record<string, string> = { ...SHARED_VARS, ...m.vars };
  // Set by the deploy workflow; `GET /` reports it.
  if (process.env.COMMIT_SHA) vars.COMMIT_SHA = process.env.COMMIT_SHA;

  return {
    accountId: ACCOUNT_ID,
    worker: {
      name: m.name,
      compatibilityDate: '2024-12-01',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint: 'src/index.ts',
      workersDev: false,
      observability: { logs: { enabled: true, invocationLogs: true } },
      triggers: [
        ...m.routes.map((pattern) => triggers.fetch({ pattern, zone: 'virtueinitiative.org' })),
        ...CRONS.map((schedule) => triggers.scheduled({ schedule })),
      ],
      env: {
        ...Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, bindings.text(v)])),
        DB: bindings.d1(m.db),
        DONATE_DB: bindings.d1(m.donateDb),
        BUCKET: bindings.r2({ name: m.bucket }),
        RATE_LIMITER: bindings.rateLimit({ namespace: '1001', simple: { limit: 60, period: 60 } }),
      },
    },
  };
});
