/// <reference types="vitest" />
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite';
import preact from '@preact/preset-vite';
import { thirdPartyNotices } from '@virtueinitiative/shared-web/notices';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const rootDir = fileURLToPath(new URL('.', import.meta.url));
  // src/generated/ is not committed. Writing it here covers every way Vite and Vitest start.
  execFileSync('bun', [`${rootDir}../scripts/text.ts`], { stdio: 'inherit' });
  const env = loadEnv(mode, rootDir, '');
  const allowedHosts = env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS
    ?.split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  // `launch.sh --host` serves the app on a VPN or LAN address, where it needs https for Web
  // Crypto. These name a certificate for that address.
  const https =
    env.VIRTUE_DEV_TLS_CERT && env.VIRTUE_DEV_TLS_KEY
      ? { cert: readFileSync(env.VIRTUE_DEV_TLS_CERT), key: readFileSync(env.VIRTUE_DEV_TLS_KEY) }
      : undefined;

  // WEB-075: every package in the files the build writes, including the cache worker.
  const notices = thirdPartyNotices({
    title: 'Virtue web app',
    // The npm package leaves out its LICENSE.md.
    overrides: {
      '@sqlite.org/sqlite-wasm': {
        text: readFileSync(new URL('./notices/sqlite-wasm-LICENSE.md', import.meta.url), 'utf8'),
      },
    },
  });

  return {
    define:
      mode === 'test'
        ? {
            'import.meta.env.VITE_API_URL': JSON.stringify('http://localhost:8787'),
          }
        : undefined,
    plugins: [
      notices.collect(),
      notices.emit(),
      // Keep non-production deployments (staging, feature branches) out of search
      // engines by injecting a robots meta tag into the prerendered <head>.
      mode !== 'production' && {
        name: 'inject-noindex-meta',
        transformIndexHtml(html: string) {
          return html.replace(
            '</head>',
            '    <meta name="robots" content="noindex, nofollow" />\n  </head>',
          );
        },
      },
      preact({
        prerender: {
          enabled: true,
          renderTarget: '#app',
          additionalPrerenderRoutes: ['/404'],
          previewMiddlewareEnabled: true,
          previewMiddlewareFallback: '/',
        },
      }),
    ],
    server: {
      https,
      // Vite's dev server answers CORS preflight requests itself (before the
      // /api proxy below even runs) using its own default cors options, which
      // don't set Access-Control-Allow-Credentials. Since api.ts's req()
      // always sets Content-Type: application/json (forcing a preflight) and
      // fetches with credentials: 'include', that default silently breaks
      // every API call in domain mode (app.<domain>.localhost, where /api is
      // proxied rather than same-port). Configure it to match what the real
      // API's cors() middleware (api/src/index.ts) sends.
      cors: {
        origin: true,
        credentials: true,
      },
      proxy: {
        '/api': {
          target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:8787',
          changeOrigin: true,
        },
        '/r2': {
          target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:8787',
          changeOrigin: true,
        },
      },
      allowedHosts: allowedHosts?.length ? allowedHosts : undefined,
      fs: {
        allow: [searchForWorkspaceRoot(rootDir), '..'],
      },
      // OPFS synchronous VFS requires cross-origin isolation
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      },
    },
    // The cache worker imports shared chunks, so it needs code-splitting, which
    // is only supported with the ES module worker format (default is 'iife').
    worker: {
      format: 'es',
      plugins: () => [notices.collect()],
    },
    optimizeDeps: {
      exclude: ['@virtueinitiative/shared-web', '@sqlite.org/sqlite-wasm'],
    },
    resolve: {
      preserveSymlinks: false,
      dedupe: ['preact'],
    },
    test: {
      environment: 'happy-dom',
      globals: true,
      setupFiles: ['./src/test-setup.ts'],
      silent: true,
      server: {
        deps: {
          // Inline so Vite applies the react→preact/compat alias (avoids duplicate hook system)
          inline: ['@tanstack/react-virtual', '@tanstack/virtual-core'],
        },
      },
    },
  };
});
