import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import rehypeStringify from 'rehype-stringify';
import remarkDirective from 'remark-directive';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { stripReleaseMarkers } from '../../scripts/strip-release-markers.mjs';
import { remarkReleaseDirectives } from './release-directives';
import { checkReleaseLinks } from './release-pages';
import { compareVersions, gateFor, isVisible, type Gate } from './release-gate';

const staging = gateFor('staging', '0.1.9');
const before = gateFor('production', '0.1.10');
const after = gateFor('production', 'v0.1.11');

function render(markdown: string, gate: Gate) {
  return String(
    unified()
      .use(remarkParse)
      .use(remarkDirective)
      .use(remarkReleaseDirectives, { gate })
      .use(remarkRehype)
      .use(rehypeStringify)
      .processSync(markdown),
  );
}

describe('version comparison (LAND-015)', () => {
  it('compares versions as numbers, not strings (LAND-015)', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.2.0', '0.1.99')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0);
    expect(compareVersions('0.1.11', 'v0.1.11')).toBe(0);
  });

  it('rejects text that is not a version (LAND-015)', () => {
    expect(() => compareVersions('0.1', '0.1.1')).toThrow(/not a version/);
  });
});

describe('held-back pages and posts (LAND-015)', () => {
  it('shows a page with no release field everywhere (LAND-015)', () => {
    expect(isVisible(undefined, before)).toBe(true);
    expect(isVisible(undefined, staging)).toBe(true);
  });

  it('holds a page back in prod until its version is stable (LAND-015)', () => {
    expect(isVisible('0.1.11', before)).toBe(false);
    expect(isVisible('0.1.11', after)).toBe(true);
    expect(isVisible('0.1.10', before)).toBe(true);
  });

  it('shows a held-back page on staging and in local dev (LAND-015)', () => {
    expect(isVisible('0.1.11', staging)).toBe(true);
    expect(isVisible('9.9.9', gateFor('development', null))).toBe(true);
  });

  it('fails a prod build that needs the stable version and has none (LAND-015)', () => {
    const unknown = gateFor('production', null);
    expect(() => isVisible('0.1.11', unknown)).toThrow(/stable release version/);
    expect(isVisible(undefined, unknown)).toBe(true);
  });
});

describe('release and until directives (LAND-015)', () => {
  const page = [
    'Intro.',
    '',
    ':::release{version="0.1.11"}',
    'Open **Settings**, then **Sign out**.',
    ':::',
    '',
    ':::until{version="0.1.11"}',
    'Open the menu, then **Sign out**.',
    ':::',
    '',
    'End.',
  ].join('\n');

  it('shows the until text and drops the release text before the release (LAND-015)', () => {
    const html = render(page, before);
    expect(html).toContain('Open the menu');
    expect(html).not.toContain('Settings');
  });

  it('shows the release text and drops the until text after the release (LAND-015)', () => {
    const html = render(page, after);
    expect(html).toContain('<strong>Settings</strong>');
    expect(html).not.toContain('Open the menu');
  });

  it('shows the release text on staging whatever the stable version (LAND-015)', () => {
    const html = render(page, staging);
    expect(html).toContain('Settings');
    expect(html).not.toContain('Open the menu');
  });

  it('leaves colons in ordinary text alone (LAND-015)', () => {
    const text = 'Note:this at 10:30 and https://example.com and ::leaf here.';
    expect(render(text, before)).toBe(`<p>${text}</p>`);
  });

  it('fails a directive with no version (LAND-015)', () => {
    expect(() => render(':::release\nText\n:::', before)).toThrow(/needs a version/);
  });
});

describe('broken links to held-back pages (LAND-015)', () => {
  function site(files: Record<string, string>) {
    const root = mkdtempSync(path.join(tmpdir(), 'release-links-'));
    const content = path.join(root, 'landing', 'src', 'content');
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(content, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    mkdirSync(path.join(content, 'blog'), { recursive: true });
    mkdirSync(path.join(content, 'help'), { recursive: true });
    return { root, content };
  }
  const held = '---\ntitle: New\nrelease: "0.1.11"\n---\nNew page.\n';

  it('names both files when a visible page links to a held-back one (LAND-015)', () => {
    const { root, content } = site({
      'help/new.md': held,
      'help/old.md': '---\ntitle: Old\n---\nSee [the new page](/help/new#top).\n',
    });
    expect(() => checkReleaseLinks(content, root, before)).toThrow(
      /landing\/src\/content\/help\/old\.md links to \/help\/new .*landing\/src\/content\/help\/new\.md/,
    );
  });

  it('allows the link once the release is stable, on staging, or inside a release block (LAND-015)', () => {
    const { root, content } = site({
      'help/new.md': held,
      'help/old.md': '---\ntitle: Old\n---\nSee [new](/help/new).\n',
    });
    expect(() => checkReleaseLinks(content, root, after)).not.toThrow();
    expect(() => checkReleaseLinks(content, root, staging)).not.toThrow();
    const guarded = site({
      'help/new.md': held,
      'blog/old.md':
        '---\ntitle: Old\n---\n:::release{version="0.1.11"}\nSee [new](/help/new).\n:::\n',
    });
    expect(() => checkReleaseLinks(guarded.content, guarded.root, before)).not.toThrow();
  });
});

describe('strip-release-markers (LAND-015)', () => {
  const page = [
    '---',
    'title: Page',
    'release: "0.1.11"',
    '---',
    'Intro.',
    '',
    ':::release{version="0.1.11"}',
    'New way.',
    ':::',
    '',
    ':::until{version="0.1.11"}',
    'Old way.',
    ':::',
    '',
    ':::release{version="0.1.12"}',
    'Later way.',
    ':::',
    '',
    'End.',
    '',
  ].join('\n');

  it('unwraps release blocks, drops until blocks and frontmatter, and leaves later versions (LAND-015)', () => {
    expect(stripReleaseMarkers(page, '0.1.11')).toBe(
      [
        '---',
        'title: Page',
        '---',
        'Intro.',
        '',
        'New way.',
        '',
        ':::release{version="0.1.12"}',
        'Later way.',
        ':::',
        '',
        'End.',
        '',
      ].join('\n'),
    );
  });

  it('leaves everything alone when the version has not been reached (LAND-015)', () => {
    expect(stripReleaseMarkers(page, '0.1.10')).toBe(page);
  });

  it('renders the same before and after stripping once the release is stable (LAND-015)', () => {
    const body = page.split('---\n')[2];
    const stripped = stripReleaseMarkers(page, '0.1.11').split('---\n')[2];
    expect(render(stripped, after)).toBe(render(body, after));
  });
});
