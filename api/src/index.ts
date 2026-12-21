import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { InvalidUuidError } from './lib/db';
import admin from './routes/admin';
import appStore from './routes/app-store';
import auth from './routes/auth';
import bugReport from './routes/bug-report';
import data from './routes/data';
import deviceOnly from './routes/device-only';
import devEmails from './routes/dev-emails';
import devices from './routes/devices';
import emailWebhooks from './routes/email-webhooks';
import hashStub from './routes/hash-stub';
import lockedPasswords from './routes/locked-password';
import newsletter from './routes/newsletter';
import partners from './routes/partners';
import passkeys from './routes/passkeys';
import { snapshotAnalytics } from './lib/analytics';
import { isApiVersionGone, stripApiVersion } from './lib/api-version';
import { stripApiBasePath } from './lib/base-path';
import {
  pruneExpiredBatches,
  pruneExpiredDeviceLinks,
  pruneExpiredPasskeyChallenges,
  pruneExpiredDeviceSessions,
  pruneExpiredEmailTokens,
  pruneExpiredLockedPasswords,
  pruneExpiredUserSessions,
} from './lib/retention';
import { runNotificationSchedule } from './lib/scheduler';
import { Env, Variables } from './types/bindings';
import { DAILY_CRON, HOURLY_CRON } from './crons';
import {
  apiError,
  INVALID_REQUEST_MESSAGE,
  internalError,
  notFound,
  versionGone,
} from './lib/errors';

const app = new Hono<{ Bindings: Env; Variables: Variables }>({
  getPath: (request, options) => {
    const basePathStripped = stripApiBasePath(
      new URL(request.url).pathname,
      options?.env?.API_BASE_PATH,
    );
    return stripApiVersion(basePathStripped, request);
  },
});

app.use('/*', async (c, next) => {
  if (isApiVersionGone(c.req.raw)) {
    return versionGone(c);
  }
  await next();
});

app.use(
  '/*',
  cors({
    origin: (origin, c) => {
      const allowedOrigins = [c.env.APP_URL, c.env.LANDING_URL, 'http://localhost:5173'].map(
        (url) => new URL(url).origin,
      );
      return allowedOrigins.find((o) => o === origin);
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
    credentials: true,
  }),
);

app.get('/', (c) =>
  c.json({
    name: 'Virtue Initiative API',
    version: '1.0.0',
    commit: c.env.COMMIT_SHA ?? 'unknown',
    status: 'ok',
    // API-007: lets a client signed in to a self-hosted server link to its website.
    app_url: c.env.APP_URL,
  }),
);

app.route('/', auth);
app.route('/', bugReport);
app.route('/', partners);
app.route('/', emailWebhooks);
app.route('/', appStore);
app.route('/', newsletter);
app.route('/passkey', passkeys);
app.route('/device', devices);
app.route('/locked-password', lockedPasswords);
app.route('/data', data);
app.route('/d', deviceOnly);
app.route('/hash', hashStub);
app.route('/admin', admin);
app.route('/dev', devEmails);

app.get('/r2/*', async (c) => {
  // API-040: only local dev turns this on.
  if (c.env.DEV_R2_ROUTE !== 'true') {
    return notFound(c);
  }

  const key = c.req.path.replace(/^\/r2\//, '');
  const object = await c.env.BUCKET.get(key);

  if (!key || !object) {
    return notFound(c);
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);

  return new Response(object.body, {
    headers,
  });
});

app.onError((error, c) => {
  // API-004: the validator throws this for a body that is not valid JSON.
  if (error instanceof HTTPException) {
    return (
      error.res ??
      apiError(c, {
        code: 'invalid_request',
        error: INVALID_REQUEST_MESSAGE,
        status: error.status as ContentfulStatusCode,
        details: { message: error.message },
      })
    );
  }
  // API-004: a path ID that is not a UUID names nothing. Any other bad UUID is a server bug.
  if (error instanceof InvalidUuidError && Object.values(c.req.param()).includes(error.uuid)) {
    return notFound(c);
  }
  console.error(error);
  return internalError(c, error);
});

app.notFound((c) => notFound(c));

export default {
  fetch: app.fetch,
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    switch (controller.cron) {
      case DAILY_CRON:
        // Batch cleanup visits every user, so it runs once a day rather than hourly (see
        // lib/retention.ts). The snapshot (API-051, at the end of each UTC day) waits for
        // it, so its batch counts don't depend on how far a concurrent delete has got.
        ctx.waitUntil(
          pruneExpiredBatches(env, controller.scheduledTime)
            .catch((err) => console.error('[cron] batch cleanup failed', err))
            .then(() => snapshotAnalytics(env, controller.scheduledTime)),
        );
        break;
      case HOURLY_CRON:
        ctx.waitUntil(runNotificationSchedule(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredEmailTokens(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredUserSessions(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredDeviceSessions(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredDeviceLinks(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredPasskeyChallenges(env, controller.scheduledTime));
        ctx.waitUntil(pruneExpiredLockedPasswords(env, controller.scheduledTime));
        break;
      default:
        console.error(`Unhandled cron expression: ${controller.cron}`);
    }
  },
};
