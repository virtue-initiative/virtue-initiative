import { defineConfig } from 'astro/config';

import mdx from '@astrojs/mdx';

import preact from '@astrojs/preact';

import sitemap from '@astrojs/sitemap';

import mermaid from 'astro-mermaid';

import blogAssets from './blog-assets.mjs';
import { thirdPartyNotices } from '@virtueinitiative/shared-web/notices';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import remarkDirective from 'remark-directive';
import { gateFor, stableTag } from './src/lib/release-gate.ts';
import { remarkReleaseDirectives } from './src/lib/release-directives.ts';
import { checkReleaseLinks } from './src/lib/release-pages.ts';

// LAND-015: which site this build is (Vite's mode: `production`, `staging` or `development`)
// and which version is stable. Markdown is compiled long after this file loads, so both are
// worked out when first needed.
let buildMode = 'production';
const currentGate = () => {
  const file = new URL('./src/data/releases.json', import.meta.url);
  const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  return gateFor(buildMode, stableTag(data));
};
const releaseGate = {
  name: 'virtue-release-gate',
  config: (_config, { mode }) => {
    buildMode = mode;
  },
};
// LAND-015: a prod build fails when a page it shows links to a page it holds back.
const releaseLinkCheck = {
  name: 'virtue-release-link-check',
  hooks: {
    'astro:build:start': () => {
      checkReleaseLinks(
        fileURLToPath(new URL('./src/content', import.meta.url)),
        fileURLToPath(new URL('..', import.meta.url)),
        currentGate(),
      );
    },
  },
};

// LAND-014: every package in the files the site sends, and the Excalifont font that
// security-flow.svg embeds.
const notices = thirdPartyNotices({
  title: 'virtueinitiative.org',
  // khroma's package.json names no license, but its license file is the MIT License.
  overrides: {
    khroma: { license: 'MIT' },
    // Neither the package nor its repository has a license file.
    fastdom: {
      text: readFileSync(new URL('./notices/fastdom-LICENSE.txt', import.meta.url), 'utf8'),
    },
  },
  extras: [
    {
      name: 'Excalifont (embedded in the security diagram)',
      license: 'OFL-1.1',
      source:
        'https://github.com/excalidraw/excalidraw/tree/master/packages/excalidraw/fonts/Excalifont',
      text: readFileSync(new URL('./notices/Excalifont-OFL.txt', import.meta.url), 'utf8'),
    },
  ],
});

// LAND-014: the web app's notices (WEB-075), made by scripts/build-web-notices.mjs before the
// build. The build fails without them, so the page never shows only half.
const webNotices = {
  name: 'virtue-web-app-notices',
  generateBundle() {
    const file = new URL('./src/data/web-third-party-licenses.txt', import.meta.url);
    if (!existsSync(file)) {
      throw new Error(
        'Missing src/data/web-third-party-licenses.txt. Run bun run build-web-notices.',
      );
    }
    this.emitFile({
      type: 'asset',
      fileName: 'web-app-third-party-licenses.txt',
      source: readFileSync(file, 'utf8'),
    });
  },
};

// Pages that exist but shouldn't be offered to search engines: the 404 page
// and the post-checkout thank-you page.
const EXCLUDED_FROM_SITEMAP = new Set([
  '/404',
  '/check-extension',
  '/donate/success',
  '/newsletter/check-email',
  '/newsletter/confirm',
  '/newsletter/subscribed',
  '/newsletter/unsubscribe',
  '/newsletter/unsubscribed',
  '/newsletter/error',
]);

const DOCS = 'https://github.com/virtue-initiative/virtue-initiative/blob/staging';

export default defineConfig({
  site: 'https://virtueinitiative.org',
  // The developer pages moved out of /help into the repo's docs (#921).
  redirects: {
    '/help/developer': '/help',
    '/help/developer/security': '/help/security',
    '/help/developer/lifecycle': `${DOCS}/client/core/tampering.md`,
    '/help/developer/tamper-controls': `${DOCS}/client/core/tampering.md`,
    '/help/developer/testing': `${DOCS}/docs/manual-testing.md`,
    '/help/developer/overrides': `${DOCS}/docs/development.md`,
    '/help/web': '/help/topics/activity',
  },
  markdown: {
    remarkPlugins: [remarkDirective, [remarkReleaseDirectives, { gate: currentGate }]],
  },
  trailingSlash: 'never',
  build: {
    format: 'file',
  },
  integrations: [
    mermaid({
      theme: 'base',
      autoTheme: false,
      // `themeVariables` must live under `mermaidConfig` — astro-mermaid's top-level
      // options object only reads theme/autoTheme/mermaidConfig/iconPacks/enableLog
      // and silently drops anything else, including a top-level `themeVariables`.
      mermaidConfig: {
        themeVariables: {
          primaryColor: '#ebe4ce', // --bg-subtle
          primaryTextColor: '#1b1a16', // --text
          primaryBorderColor: '#1e3a2e', // --accent
          lineColor: '#6a6655', // --text-muted
          background: '#fbf7ea', // --surface
          textColor: '#1b1a16',
          // Deliberately a system stack, not the site's "IBM Plex Sans" webfont: Mermaid
          // measures node/text box sizes with canvas measureText at render time, which
          // runs before the async Google Fonts request resolves. If the configured font
          // isn't loaded yet, boxes get sized against fallback-font metrics and then
          // overflow once the real font swaps in. System fonts are always available
          // immediately, so there's no swap and no size mismatch.
          fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        },
        // Mermaid's default HTML-label rendering sizes each node via a `<foreignObject>`
        // measured in a hidden div; in Firefox in particular that measured width can
        // disagree with the box dagre actually lays out, clipping label text against
        // the node edge. Plain SVG `<text>`/`<tspan>` sizing doesn't have this bug.
        // Must be the top-level `htmlLabels`, not `flowchart.htmlLabels` — that's a
        // deprecated per-diagram key that most mermaid v11 render paths ignore in
        // favor of this global one.
        htmlLabels: false,
      },
    }),
    mdx(),
    releaseLinkCheck,
    blogAssets(),
    preact({ compat: true }),
    // Writes sitemap-index.xml + sitemap-0.xml against `site`, which
    // src/pages/robots.txt.ts advertises to crawlers.
    sitemap({
      filter: (page) => !EXCLUDED_FROM_SITEMAP.has(new URL(page).pathname),
    }),
  ],
  vite: {
    plugins: [
      releaseGate,
      // Astro also runs a server build; only the one that writes what visitors download counts.
      { ...notices.collect(), applyToEnvironment: (env) => env.name === 'client' },
      { ...notices.emit(), applyToEnvironment: (env) => env.name === 'client' },
      { ...webNotices, applyToEnvironment: (env) => env.name === 'client' },
    ],
    esbuild: {
      jsx: 'automatic',
      jsxImportSource: 'preact',
    },
    optimizeDeps: {
      esbuildOptions: {
        jsx: 'automatic',
        jsxImportSource: 'preact',
      },
    },
  },
});
