// NO-SPEC: scripts/text.ts is a developer tool; users see only the text it copies.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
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

  test('--check fails on a stale generated file and passes on a fresh one', () => {
    const t = tree({ en: { 'web.a.hi': 'Hi' } });
    expect(t.run('--check').errors).toContain('is stale');
    t.run();
    expect(t.run('--check').ok).toBe(true);
    writeFileSync(join(t.root, 'text/strings/en.json'), '{ "web.a.hi": "Hello" }');
    expect(t.run('--check').errors).toContain('is stale');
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
});
