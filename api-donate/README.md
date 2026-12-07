# api-donate

Standalone Cloudflare Worker that powers the donations flow on the landing site. It creates
Stripe Checkout sessions and records completed donations in its own D1 database. It is intentionally
separate from the main `api/` worker and has no shared auth. The one shared piece of data is the
newsletter list (`newsletter_signups`), which lives in this database but is written by the main
`api/` worker through its `DONATE_DB` binding (see "Newsletter" below).

## Endpoints

- `GET /` — health check.
- `POST /checkout` — body `{ amount: number (USD), recurring: boolean }`. Creates a Stripe Checkout
  session (`payment` or `subscription` mode) and returns `{ url }` to redirect the donor to.
- `GET /goals` — active fundraising goals from the `goals` table, each with `targetCents` and
  `raisedCents`. Both are entered by hand in the `goals` table. Shown as a progress bar on the donate page.
- `POST /webhook` — Stripe webhook receiver. Verifies the signature, then on
  `checkout.session.completed` records the donation and on `customer.subscription.deleted` marks the
  matching donations cancelled. Idempotent on event id.

Donor name, email, and phone are collected inside Stripe Checkout, so the landing form only asks for
an amount and frequency. "Manage donations" links directly to Stripe's hosted Customer Portal login
page (configured on the landing site via `PUBLIC_STRIPE_PORTAL_URL`); no server session is created.

## Local development

```bash
bun install
bun run db:migrate:local   # apply migrations to the local D1
bun run dev                # cf dev on http://localhost:8788
```

To exercise the webhook locally, forward Stripe events with the Stripe CLI:

```bash
stripe listen --forward-to http://localhost:8788/webhook
```

Put the signing secret it prints into `.dev.vars` as `STRIPE_WEBHOOK_SECRET`, along with a test
`STRIPE_SECRET_KEY`.

### Running via `./scripts/launch.sh --donate`

The repo's launch script can run this worker alongside the web/api/landing dev servers. Pass
`--donate` to enable it:

```bash
./scripts/launch.sh --donate            # localhost
./scripts/launch.sh --donate mydomain   # https://donate.mydomain.localhost via Caddy
```

Rather than editing `.dev.vars` each time, put shared secrets in `~/.config/virtue-dev.env`
(machine-wide) and/or `.env` at the repo root (per-worktree override — see `.env.example`).
These are the repo's general-purpose "set once, available everywhere" mechanism — see the
`docs/development.md` for the full list of recognized keys across `api`, `api-donate`, the client
build, and Android, plus `scripts/setup.sh`, which copies any of these values it finds into a
freshly created `.dev.vars`. Both files are read as shell, so use `KEY=value`:

```sh
STRIPE_SECRET_KEY=sk_test_...
PUBLIC_STRIPE_PORTAL_URL=https://billing.stripe.com/p/login/...   # landing "Manage donations" link
```

With `--donate`, the script also runs `stripe listen`, captures the webhook signing secret it
prints, and injects it as `STRIPE_WEBHOOK_SECRET` — so you don't need to set that yourself (it
falls back to the value in `~/.config/virtue-dev.env` if the Stripe CLI isn't available). These
launch-time values override whatever is in `.dev.vars`.

## Deploy

Like `api/`, this worker has separate `staging` and `prod` environments defined in
`cloudflare.config.ts` (selected with `--mode`), each with its own D1 database and route:

- `staging` → `staging-donate`, served at
  `staging.donate-api.virtueinitiative.org`
- `prod` → `donate`, served at `donate-api.virtueinitiative.org`

`.github/workflows/deploy.yml` deploys automatically on every push: `staging` on push to
`staging`, `prod` on push to `main`. No CI step runs D1 migrations — apply those manually
(see below) before code that depends on a schema change goes out.

### First-time setup per environment

1. Create the D1 database:
   ```bash
   bunx cf d1 create --name donate-db --mode prod           # prod
   bunx cf d1 create --name staging-donate-db --mode staging    # staging
   ```
   and paste the resulting id into the matching `prod`/`staging` entry of `MODES` in
   `cloudflare.config.ts`.
2. Point a proxied (orange-clouded) DNS record in the `virtueinitiative.org` zone at each
   hostname above — Worker routes only intercept traffic for hostnames that already have a
   DNS record in the zone; they don't create one.
3. Set secrets per environment:
   ```bash
   bunx wrangler secret put STRIPE_SECRET_KEY --name staging-donate
   bunx wrangler secret put STRIPE_WEBHOOK_SECRET --name staging-donate
   bunx wrangler secret put STRIPE_SECRET_KEY --name donate
   bunx wrangler secret put STRIPE_WEBHOOK_SECRET --name donate
   ```
4. Apply migrations remotely:
   ```bash
   bun run db:migrate:staging
   bun run db:migrate:prod
   ```
5. In the Stripe dashboard, add a webhook endpoint per environment pointing at
   `https://<host>/webhook` (events: `checkout.session.completed`,
   `customer.subscription.deleted`) and enable the hosted Customer Portal login page; put that
   login URL into the landing site's `PUBLIC_STRIPE_PORTAL_URL` for that environment.

## Newsletter

The `newsletter_signups` table holds one row per email, with the country and region (a US state, for
example) Cloudflare reported when it was added, or the next time that account logged in. Nothing in
this worker serves it. The main `api/` worker manages it through its `DONATE_DB` binding:

- The landing form (`POST /newsletter`, API-058) adds an unconfirmed row and emails a confirmation
  link. The landing page `/newsletter/confirm` then posts to `POST /newsletter/confirm` (API-059).
- The opt-in box at account signup (API-010) adds a confirmed row, since signup verified the address.
- Every newsletter links to `/newsletter/unsubscribe` and carries RFC 8058 one-click headers. Both
  reach `POST /newsletter/unsubscribe` (API-060).
- Hard bounces and complaints reach the API's `POST /email/sns` through the `newsletter` SES
  configuration set's SNS topic, and unsubscribe the address (API-041).
- An address that unsubscribed can come back through the landing form. It gets a new token and a
  fresh confirmation email, and stays unsubscribed until it confirms.

Only rows that are confirmed and not unsubscribed get newsletters. Each row's random `token` is what
its confirm and unsubscribe links carry.

`scripts/newsletter.ts` sends issues. An issue is usually a blog post, so it goes out by email and
on the blog. Run it from `api-donate/`:

```bash
POST=../landing/src/content/blog/release-0-1-9/index.md
# Write a preview (.newsletter/release-0-1-9.html) and count the audience. Sends nothing.
bun run newsletter send $POST --env prod --country US --region CA
# Send a test to one address.
bun run newsletter send $POST --env prod --to you@example.com
# Send to everyone who matches, after a prompt. Reruns skip addresses in
# .newsletter/release-0-1-9.sent.txt.
bun run newsletter send $POST --env prod --send
# Unsubscribe someone who asked by email instead of using the link.
bun run newsletter unsubscribe reader@example.com --env prod
```

For a blog post, the frontmatter `subject` is the email's subject, or the `title` if it has none.
The `title` is still the email's heading, the email ends with "Thanks for reading," and the `author` (the blog shows only the byline), and
the email links to the post. To end it differently, set `signature` in the frontmatter, writing `\n`
for a new line, for example `signature: "With thanks,\nAndrew"`. An empty `signature: ""` leaves the sign-off
out. The blog page ignores it. Relative links and images point at the published post, so deploy the landing
site before sending, and keep the post's images in its folder beside `index.md`. The landing build publishes them unchanged at
`/blog/<folder>/<file>` (`landing/blog-assets.mjs`), because the blog page's own copies are re-encoded
WebP, which Outlook can't show. A post marked `draft: true` can't be sent. Any other Markdown file
works too, with its first `# Heading` as the subject. Previews and sent logs go in `.newsletter/`,
which is gitignored because the logs list subscribers.

`--env local` reads the local API's D1 (under `api/.cloudflare/state`), which is what the dev API writes to.
Set `NEWSLETTER_LANDING_URL` and `NEWSLETTER_API_URL` to the ports `launch.sh` printed so the
unsubscribe links, and a blog post's images, point at them.

Sending needs `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` for the `virtue-newsletter` IAM user,
which can only send from `news.virtueinitiative.org` through the `newsletter` SES configuration set.
Mail goes from `newsletter@news.virtueinitiative.org` with a `Reply-To` of
`help@virtueinitiative.org`.

`scripts/import-buttondown.ts` is a one-time copy of Buttondown's active subscribers, imported as
confirmed. It is safe to rerun:

```bash
BUTTONDOWN_API_KEY=... bun run import-buttondown --env prod
```

## Checks

```bash
bun run typecheck
bun test
bun run format:check
```
