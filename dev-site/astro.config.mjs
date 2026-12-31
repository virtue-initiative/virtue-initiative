import { defineConfig } from 'astro/config';
import preact from '@astrojs/preact';

export default defineConfig({
  site: 'https://dev.virtueinitiative.org',
  trailingSlash: 'never',
  build: { format: 'file' },
  integrations: [preact()],
});
