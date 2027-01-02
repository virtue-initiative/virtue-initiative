// NO-SPEC: scripts/text.ts is a developer tool; users see only the text it copies.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

type Table = Record<string, string>;

/** A throwaway tree holding `text/`. */
function tree(languages: Record<string, Table>) {
  const root = mkdtempSync(join(tmpdir(), 'text-'));
  mkdirSync(join(root, 'text/strings'), { recursive: true });
  for (const [lang, table] of Object.entries(languages)) {
    writeFileSync(join(root, `text/strings/${lang}.json`), JSON.stringify(table, null, 2));
  }
  // The generated web module imports the web app's own drawing code.
  mkdirSync(join(root, 'web/src/utils'), { recursive: true });
  writeFileSync(join(root, 'web/src/utils/formatting.ts'), '');
  const run = (...args: string[]) => {
    const proc = Bun.spawnSync(['bun', join(import.meta.dir, 'text.ts'), '--root', root, ...args]);
    return { ok: proc.exitCode === 0, errors: proc.stderr.toString() };
  };
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  return { root, run, read, remove: () => rmSync(root, { recursive: true, force: true }) };
}

const RES = 'client/android/app/src/main/res';

describe('scripts/text.ts (NO-SPEC)', () => {
  test('named placeholders work on web and Android, in any order', async () => {
    const t = tree({
      en: { 'web.a.hi': '{who} has {count}.', 'android.hi': "{who}'s 100% of {count} & <b>" },
      fr: { 'android.hi': '{count} pour {who}' },
    });
    expect(t.run().errors).toBe('');
    const web = await import(join(t.root, 'web/src/generated/text.ts'));
    expect(web.t('web.a.hi', { who: 'Sam', count: 2 })).toBe('Sam has 2.');
    expect(t.read(`${RES}/values/strings_generated.xml`)).toContain(
      `<string name="hi">%1$s\\'s 100%% of %2$s &amp; &lt;b></string>`,
    );
    expect(t.read(`${RES}/values-fr/strings_generated.xml`)).toContain('%2$s pour %1$s');
    t.remove();
  });

  test('Rust gets a constant, a function or a plural function', () => {
    const t = tree({
      en: {
        'rust.a.plain': '~Say "hi"',
        'rust.a.hi': 'Hi {who}',
        'rust.a.n_one': 'One day',
        'rust.a.n_other': '{count} days',
      },
    });
    expect(t.run().errors).toBe('');
    const rust = t.read('client/core/src/generated/text.rs');
    expect(rust).toContain('pub const A_PLAIN: &str = "Say \\"hi\\"";');
    expect(rust).toContain('pub fn a_hi(who: impl std::fmt::Display) -> String {');
    expect(rust).toContain('format!("One day")');
    expect(rust).toContain('format!("{count} days")');
    t.remove();
  });

  test('bold and line breaks may be added to web and email text, and nowhere else', async () => {
    const t = tree({
      en: { 'web.a.hi': '<strong>Hi</strong> {who}.\n<link>More <em>here</em></link>.' },
      fr: { 'web.a.hi': 'Salut {who}. <link>Plus</link>.' },
    });
    expect(t.run().errors).toBe('');
    const web = await import(join(t.root, 'web/src/generated/text.ts'));
    const parts = web.tx('web.a.hi', { link: (words: string) => `[${words}]` }, { who: '<b>Sam' });
    expect(parts.join('')).toBe('\uE000Hi\uE001 <b>Sam.\uE006[More \uE004here\uE005].');
    t.remove();

    const bad = tree({ en: { 'rust.a.hi': '<b>Hi</b>', 'web.a.open': '<strong>Hi' } });
    const { errors } = bad.run('--check');
    expect(errors).toContain('rust.a.hi has bold or italics, which this string cannot show.');
    expect(errors).toContain('web.a.open has a <tag> that is not closed');
    bad.remove();
  });

  test('Android markup, positions and %d come out as written (NO-SPEC)', () => {
    const t = tree({
      en: {
        'android.a11y_disclosure_content': '<b>Bold.</b><br>• "{a}"{c:3}, <b>{b}</b>.',
        'android.step': 'Step {step:1d} of {total:2d}',
        'android.wait_one': '{count:d} second',
        'android.wait_other': '{count:d} seconds',
      },
      fr: { 'android.step': '{total} : {step}' },
    });
    expect(t.run().errors).toBe('');
    const xml = t.read(`${RES}/values/strings_generated.xml`);
    expect(xml).toContain('&lt;b>Bold.&lt;/b>&lt;br>• \\"%1$s\\"%3$s, &lt;b>%2$s&lt;/b>.');
    expect(xml).toContain('Step %1$d of %2$d');
    expect(xml).toContain('<item quantity="other">%d seconds</item>');
    expect(t.read(`${RES}/values-fr/strings_generated.xml`)).toContain('%2$d : %1$d');
    t.remove();
  });

  test('a {name:d} placeholder outside Android fails (NO-SPEC)', () => {
    const t = tree({ en: { 'web.a.n': '{n:d}' } });
    expect(t.run().errors).toContain('only Android reads');
    t.remove();
  });

  test('--check reports a problem and writes nothing', () => {
    const t = tree({ en: { 'web.a.hi': 'Hi' } });
    expect(t.run('--check').ok).toBe(true);
    expect(existsSync(join(t.root, 'web/src/generated/text.ts'))).toBe(false);
    writeFileSync(join(t.root, 'text/strings/en.json'), '{ "web.a.hi": "Hi {" }');
    expect(t.run('--check').errors).toContain('has a brace');
    t.remove();
  });

  test('the leading ~ that marks AI text is not part of the text', async () => {
    const t = tree({
      en: {
        'web.a.ai': '~Hi ~ there',
        'web.a.human': 'Hi',
        'web.a.ai_tilde': '~~5 minutes',
        'web.a.human_tilde': '\\~5 minutes',
        'android.ai': '~?',
      },
    });
    expect(t.run().errors).toBe('');
    const web = await import(join(t.root, 'web/src/generated/text.ts'));
    const keys = ['web.a.ai', 'web.a.human', 'web.a.ai_tilde', 'web.a.human_tilde'];
    expect(keys.map((key) => web.t(key))).toEqual(['Hi ~ there', 'Hi', '~5 minutes', '~5 minutes']);
    expect(t.read(`${RES}/values/strings_generated.xml`)).toContain(
      '<string name="ai">\\?</string>',
    );
    t.remove();
  });

  test('a translation that loses a placeholder fails', () => {
    const t = tree({ en: { 'web.a.hi': 'Hi {who}' }, de: { 'web.a.hi': 'Hallo' } });
    expect(t.run().errors).toContain('same placeholders');
    t.remove();
  });

  test('plurals pick the form by count on web, API and Android', async () => {
    const t = tree({
      en: {
        'web.a.n_one': 'One {what}',
        'web.a.n_other': '{count} {what}s',
        'api.a.n_one': '{count} day',
        'api.a.n_other': '{count} days',
        'android.n_one': '{count} day',
        'android.n_other': '{count} days',
      },
    });
    expect(t.run().errors).toBe('');
    const web = await import(join(t.root, 'web/src/generated/text.ts'));
    const api = await import(join(t.root, 'api/src/generated/text.ts'));
    expect([0, 1, 2].map((count) => web.t('web.a.n', { count, what: 'log' }))).toEqual([
      '0 logs',
      'One log',
      '2 logs',
    ]);
    expect(api.t('api.a.n', { count: 1 })).toBe('1 day');
    expect(t.read(`${RES}/values/strings_generated.xml`)).toContain(
      '<plurals name="n">\n        <item quantity="one">%1$s day</item>',
    );
    t.remove();
  });

  test('tags can move within a sentence, and filled-in text is never read as one', async () => {
    const t = tree({ en: { 'web.a.hi': '<i>Hi</i> {who}, <a>read {what}</a>.' } });
    expect(t.run().errors).toBe('');
    const web = await import(join(t.root, 'web/src/generated/text.ts'));
    const tags = { a: (w: string) => ({ a: w }), i: (w: string) => ({ i: w }) };
    expect(web.tx('web.a.hi', tags, { who: '<a>x</a>', what: 'this' })).toEqual([
      { i: 'Hi' },
      ' <a>x</a>, ',
      { a: 'read this' },
      '.',
    ]);
    t.remove();
  });

  test('a plural without _other, a lost tag and an unclosed tag fail', () => {
    const errors = (languages: Record<string, Table>) => {
      const t = tree(languages);
      const result = t.run('--check').errors;
      t.remove();
      return result;
    };
    expect(errors({ en: { 'web.a.n_one': 'x' } })).toContain('no web.a.n_other');
    expect(errors({ en: { 'web.a.hi': '<a>Hi</a>' }, de: { 'web.a.hi': 'Hallo' } })).toContain(
      'same <tags>',
    );
    expect(errors({ en: { 'web.a.hi': '<a>Hi' } })).toContain('not closed');
  });
});
