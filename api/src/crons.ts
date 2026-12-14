// The Worker's cron triggers, registered by cloudflare.config.ts and dispatched in
// index.ts. Each tick runs only its own case, so the daily snapshot never displaces
// hourly work: 23:05 still fires hourly, and the 23:59 daily tick never lands on one.
export const HOURLY_CRON = '5 * * * *';
export const DAILY_CRON = '59 23 * * *';
export const CRONS = [HOURLY_CRON, DAILY_CRON];
