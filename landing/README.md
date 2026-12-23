# Landing site

The Astro site at https://virtueinitiative.org: the home page, downloads, help pages, blog and
legal pages. It also publishes the feeds the client apps update from.

## Run it

`./scripts/launch.sh` from the repo root starts it with the rest of the stack. Alone:

```bash
just landing-dev
```

Starting the dev server first refreshes the release data `/download` shows
(`scripts/fetch-release-data.mjs`, which reads GitHub Releases). Run
`bun run sync-release-data` to refresh it by hand.

## Where things are

- `src/pages/`: routes.
- `src/content/help/`: the help pages, in Markdown, for people using Virtue. Developer docs live
  in the repo's `docs/` instead. Each page's frontmatter needs a `title`, a one-line
  `description` (shown on topic pages and in search), a `topic` and an `order`; the topics are
  listed in `src/help/navigation.ts`, and a page with bad frontmatter fails the build. The
  topic is not part of the URL, so pages can be regrouped without breaking the links the apps
  use. Follow the copy style checklist in the root `AGENTS.md`, and use the names the apps' UI
  uses.
- `src/content/download-instructions/`: per-platform install steps shown on `/download`.
- `src/content/blog/`: release notes and posts.
- `src/content/roadmap.yaml`: the items on `/roadmap` (`SPEC.md`, LAND-002 to LAND-007). The
  file's comment lists the fields. The order of open items is their priority. A bad item or a
  `notes` field naming a missing post fails the build.
- `scripts/build-appcast.mjs`: writes `appcast.xml`, the macOS Sparkle feed
  (`client/mac/RELEASING.md`).
- `scripts/build-android-update.mjs`: writes `android-update.json`, the Android update feed
  (`client/android/DESIGN.md`).

## Holding content back for a release (LAND-015)

The site deploys to production when a PR reaches `staging`, before the release ships. Help
text about a change in the next release would then show while people still run the old app, so
mark it with the version that ships it. Production hides it until that version is the stable
release, and staging and `astro dev` always show it.

- **A new page or post:** add `release: "0.1.11"` to its frontmatter. Until 0.1.11 is stable,
  production leaves the page out of the nav, help index, blog list, search and sitemap, and builds
  no route for it.
- **New text in an existing page:** use directives, so the page can stay `.md`.

  ```md
  :::release{version="0.1.11"}
  Open **Settings**, then **Sign out**.
  :::

  :::until{version="0.1.11"}
  Open the menu, then **Sign out**.
  :::
  ```

  Before 0.1.11 is stable, production shows the `until` text and drops the `release` text. After,
  it shows the `release` text. Staging always shows the `release` text. A `:::` line must start
  at the left edge, with a blank line before the block, and a version needs three numbers. When the
  block ends in a list, leave a blank line before the closing `:::`, or it becomes part of the list
  and the rest of the page goes with the block.

- **Links:** the production build fails, naming both files, when a page it shows links to a page it
  holds back. Put the link inside a `:::release` block, or add it after the release.
- **After the release:** run `bun run strip-release-markers 0.1.11`. It removes the markers for
  that version and every earlier one, keeps the `release` text, and deletes the `until` text.
  Skipping it is harmless, because the pages already show the right text.

The stable version comes from `src/data/releases.json`, which `prepare-release-data` writes, or
from `VIRTUE_STABLE_VERSION` when that is set. A production build that has content to decide on
and no stable version fails, and says so. Builds with `--mode staging` and `astro dev` never need
it. The code is in `src/lib/release-gate.ts` and `src/lib/release-directives.ts`.

Using the directives makes Astro render Markdown with the remark pipeline, so the HTML differs
slightly from before (`&` as `&#x26;`, straight quotes in image alt text). It looks the same.

## Check and deploy

```bash
just landing-typecheck
just landing-build
```

`bun run build` also runs Pagefind, which indexes the help pages into `dist/pagefind/` for the
search box. There is no index under `astro dev`, so check search with `bun run build` and
`bunx astro preview`.

Both need `GITHUB_TOKEN` set (any value works locally, for example `GITHUB_TOKEN=stub`)
because they prepare release data first. `bun run format:check` checks formatting.

CI deploys on pushes to `staging` and `main` (`.github/workflows/deploy-landing.yml`). By hand:
`bun run deploy:staging` or `bun run deploy:prod`.
