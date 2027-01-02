#!/usr/bin/env bun
// Writes the files each platform reads from the text in text/. See docs/text.md.
// Those files are not committed: the web and Android builds run this themselves.
//
//   bun scripts/text.ts               # write the generated files
//   bun scripts/text.ts --check       # exit 1 if the text has a problem; writes nothing
//   bun scripts/text.ts --root <dir>  # run against another tree (the tests)
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const argv = process.argv.slice(2);
const rootArg = argv.indexOf('--root');
const ROOT =
  rootArg >= 0 ? resolve(argv[rootArg + 1]) : join(dirname(fileURLToPath(import.meta.url)), '..');
const WEB_OUT = 'web/src/generated/text.ts';
const API_OUT = 'api/src/generated/text.ts';
const DONATE_OUT = 'api-donate/src/generated/text.ts';
const RES = 'client/android/app/src/main/res';
const ANDROID_FILE = 'strings_generated.xml';
// Inside the VirtueKit package, so both Apple apps get it with no project change.
const APPLE_OUT = 'client/shared-swift/Sources/VirtueKit/Generated/VText.swift';
const WINDOWS_OUT = 'client/windows/Virtue.WindowsApp.Core/Generated/VText.cs';

// Inside virtue-core, so every Rust client gets it. core/build.rs writes it.
const RUST_OUT = 'client/core/src/generated/text.rs';

const problems: string[] = [];
type Flat = Record<string, string>;

/** A flat JSON object of strings, which is what Weblate reads. */
function readFlat(file: string): Flat {
  if (!existsSync(join(ROOT, file))) {
    problems.push(`${file} is missing.`);
    return {};
  }
  const source = readFileSync(join(ROOT, file), 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (err) {
    problems.push(`${file} is not valid JSON: ${(err as Error).message}`);
    return {};
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    problems.push(`${file} must be one JSON object.`);
    return {};
  }
  // JSON.parse keeps only the last of two equal keys, so look for them in the source.
  const seen = new Set<string>();
  for (const [, key] of source.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)) {
    if (seen.has(key)) problems.push(`${file}: ${key} appears twice.`);
    seen.add(key);
  }
  for (const [key, value] of Object.entries(data)) {
    if (typeof value !== 'string') problems.push(`${file}: ${key} must be a string.`);
  }
  return data as Flat;
}

/**
 * The text of a stored value. A leading `~` marks AI-written text and is not part of it. A
 * human string that really starts with `~` is stored as `\\~`.
 */
const unmarked = (value: string) =>
  value.startsWith('\\~') ? value.slice(1) : value.replace(/^~/, '');

// `{name}`, or for Android `{name:2}`, `{name:d}` or `{name:2d}` (see androidValue).
const PLACEHOLDER = /\{([a-z][a-z0-9_]*)(?::([1-9]?d|[1-9]))?\}/g;
const placeholders = (text: string) => [
  ...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1])),
];

// `name_one` and `name_other` are the two English forms of the plural `name`. Other
// languages may also need zero, two, few and many.
const PLURAL_KEY = /^(.+)_(zero|one|two|few|many|other)$/;
type Forms = Record<string, string>;
type Entry = string | Forms;

/** Gathers the forms of each plural under its name. */
function grouped(table: Flat, file: string): Record<string, Entry> {
  const out: Record<string, Entry> = {};
  for (const [key, value] of Object.entries(table)) {
    const [, name, form] = key.match(PLURAL_KEY) ?? [];
    if (!name) {
      if (typeof out[key] === 'object')
        problems.push(`${file}: ${key} is both a plural and a plain string.`);
      else out[key] = value;
      continue;
    }
    if (typeof out[name] === 'string') {
      problems.push(`${file}: ${name} is both a plural and a plain string.`);
      continue;
    }
    ((out[name] ??= {}) as Forms)[form] = value;
  }
  for (const [name, entry] of Object.entries(out)) {
    if (typeof entry === 'object' && !('other' in entry))
      problems.push(`${file}: ${name} has plural forms but no ${name}_other.`);
  }
  return out;
}

const texts = (entry: Entry) => (typeof entry === 'string' ? [entry] : Object.values(entry));
/** The placeholders of all of an entry's forms, those of `other` first. */
const paramsOf = (entry: Entry) =>
  placeholders(
    (typeof entry === 'string' ? [entry] : [entry.other ?? '', ...Object.values(entry)]).join(' '),
  );

// A link or bold part of a web or email sentence: `<name>words</name>`, not nested.
const TAG = /<([a-z][a-z0-9_]*)>(.*?)<\/\1>/gs;
// Bold and italics are formatting, not slots the code fills: any string that can show them may
// add or drop them, and a line break with them. The generated module turns each into a private
// use character, which the web app and the emails draw and everything else strips.
const FORMAT_TAG = /<(\/?)(strong|b|em)>/g;
const FORMAT_PAIR = /<(strong|b|em)>(.*?)<\/\1>/gs;
const unformatted = (text: string) => {
  let out = text;
  while (out !== (out = out.replace(FORMAT_PAIR, '$2')));
  return out;
};
const canFormat = (key: string) =>
  /^(web\.|api\.email\.|android\.a11y_step_.*_body|android\.a11y_disclosure_(intro|content|when|windows|shared|alerts|not_collected))/.test(
    key,
  ) && !key.endsWith('_subject');
const tagsOf = (text: string) => [...unformatted(text).matchAll(TAG)].map((m) => m[1]).sort();

/** What a translation or a plural form must share with the English. */
function shape(text: string, plural: boolean) {
  // A form such as "one device" may leave the number out.
  const names = placeholders(text).filter((p) => !(plural && p === 'count'));
  return { placeholders: names.sort().join(), tags: tagsOf(text).join() };
}

function load() {
  const dir = join(ROOT, 'text/strings');
  const langs = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .sort();
  if (!langs.includes('en')) problems.push('text/strings/en.json is missing.');
  const strings = new Map(
    langs.map((l) => {
      const entries = Object.entries(readFlat(`text/strings/${l}.json`));
      return [
        l,
        Object.fromEntries(entries.map(([k, v]) => [k, typeof v === 'string' ? unmarked(v) : v])),
      ];
    }),
  );
  const flatEn = strings.get('en') ?? {};
  const en = grouped(flatEn, 'text/strings/en.json');
  const tables = new Map<string, Record<string, Entry>>();

  for (const [lang, flat] of strings) {
    const file = `text/strings/${lang}.json`;
    for (const [key, value] of Object.entries(flat)) {
      if (
        !/^((common|web|api|donate|apple|windows|rust)\.[a-z0-9_.]+|android\.[a-z][a-z0-9_]*)$/.test(
          key,
        )
      )
        problems.push(
          `${file}: bad key ${key}. Use common.<name>, web.<page>.<name>, api.<area>.<name>, donate.<area>.<name>, apple.<area>.<name>, rust.<area>.<name>, windows.<area>.<name> or android.<name>.`,
        );
      if (typeof value !== 'string') continue;
      if (!key.startsWith('android.') && [...value.matchAll(PLACEHOLDER)].some((m) => m[2]))
        problems.push(`${file}: ${key} has a {name:...} placeholder, which only Android reads.`);
      if (/[{}]/.test(value.replace(PLACEHOLDER, '')))
        problems.push(`${file}: ${key} has a brace that is not a {named_placeholder}.`);
      if (
        (canFormat(key) && FORMAT_TAG.test(unformatted(value))) ||
        (/^(web|api|donate)\./.test(key) &&
          /<\/?[a-z][a-z0-9_]*>/.test(unformatted(value).replace(TAG, '')))
      )
        problems.push(`${file}: ${key} has a <tag> that is not closed, or is inside another.`);
      FORMAT_TAG.lastIndex = 0;
      if (!canFormat(key) && unformatted(value) !== value)
        problems.push(`${file}: ${key} has bold or italics, which this string cannot show.`);
    }
    const table = lang === 'en' ? en : grouped(flat, file);
    tables.set(lang, table);
    for (const [name, entry] of Object.entries(table)) {
      const english = en[name];
      if (english === undefined) {
        problems.push(`${file}: ${name} is not in the English file.`);
        continue;
      }
      if (typeof english !== typeof entry) {
        problems.push(`${file}: ${name} must be a plural exactly when the English is.`);
        continue;
      }
      const plural = typeof english !== 'string';
      const want = shape(typeof english === 'string' ? english : (english.other ?? ''), plural);
      for (const text of texts(entry)) {
        if (typeof text !== 'string') continue;
        const got = shape(text, plural);
        if (got.placeholders !== want.placeholders)
          problems.push(`${file}: ${name} must have the same placeholders as the English.`);
        if (got.tags !== want.tags)
          problems.push(`${file}: ${name} must have the same <tags> as the English.`);
      }
    }
  }
  return { tables, en };
}

const under = (table: Record<string, Entry>, ...prefixes: string[]) =>
  Object.entries(table).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix)));

const union = (names: string[]) => names.map((name) => `'${name}'`).join(' | ');

/** A `type Name = { key: 'a' | 'b' }` for the keys that have any such names. */
function namesType(type: string, entries: [string, string[]][]) {
  const lines = entries
    .filter(([, names]) => names.length)
    .map(([key, names]) => `  '${key}': ${union(names)};\n`);
  return `type ${type} = ${lines.length ? `{\n${lines.join('')}}` : 'Record<never, never>'};`;
}

// The web app, the emails, the Apple apps and the Windows app have no language switch yet, so they get English only.
function tsModule(en: Record<string, Entry>, prefix: string): string {
  // Only the web app shows the strings it shares with the client apps.
  const entries = under(en, prefix, ...(prefix === 'web.' ? ['common.'] : []));
  const params = entries.map(([key, entry]): [string, string[]] => [
    key,
    typeof entry === 'string' ? paramsOf(entry) : [...new Set(['count', ...paramsOf(entry)])],
  ]);
  const tags = entries.map(([key, entry]): [string, string[]] => [
    key,
    [...new Set(texts(entry).flatMap(tagsOf))],
  ]);
  // The web app draws the formatting characters. The emails do it in their own templates.
  const drawing = prefix === 'web.' ? `\nimport '../utils/formatting';\n` : '';
  return `// Generated by scripts/text.ts from text/strings/en.json. Do not edit: run \`just text\`.
${drawing}
const en = {
${entries.map(([key, entry]) => `  '${key}': ${JSON.stringify(entry)},\n`).join('')}} as const;

export type TextKey = keyof typeof en;

/** The named placeholders of each string that has some. A plural always takes \`count\`. */
${namesType('Params', params)}

/** The <tags> of each string that has some. */
${namesType('Tags', tags)}

type Args<K extends TextKey> = K extends keyof Params
  ? [Record<Params[K], string | number>]
  : [];
type Named = Record<string, string | number> | undefined;

const plurals = new Intl.PluralRules('en');

function template(key: TextKey, named: Named): string {
  const entry = en[key] as string | Partial<Record<Intl.LDMLPluralRule, string>>;
  if (typeof entry === 'string') return entry;
  return entry[plurals.select(Number(named?.count))] ?? entry.other!;
}

// <strong>, <b>, <em> and line breaks become one private use character each.
const marks: Record<string, string> = {
  '<strong>': '\\uE000',
  '</strong>': '\\uE001',
  '<b>': '\\uE002',
  '</b>': '\\uE003',
  '<em>': '\\uE004',
  '</em>': '\\uE005',
  '\\n': '\\uE006',
};
const mark = (text: string) => text.replace(/<\\/?(?:strong|b|em)>|\\n/g, (m) => marks[m]);
const fill = (text: string, named: Named) =>
  text.replace(/\\{([a-z][a-z0-9_]*)\\}/g, (all, name) => String(named?.[name] ?? all));

export function t<K extends Exclude<TextKey, keyof Tags>>(key: K, ...args: Args<K>): string {
  const [named] = args as Named[];
  return fill(mark(template(key, named)), named);
}

/** A sentence with links or bold in it: each <tag> is drawn by the function of that name. */
export function tx<K extends keyof Tags & TextKey, T>(
  key: K,
  tags: Record<Tags[K], (words: string) => T>,
  ...args: Args<K>
): (string | T)[] {
  const [named] = args as Named[];
  const draw = tags as Record<string, (words: string) => T>;
  // Split before filling, so a filled-in value is never read as a tag.
  const parts = mark(template(key, named)).split(/<([a-z][a-z0-9_]*)>(.*?)<\\/\\1>/s);
  return parts.flatMap((part, i): (string | T)[] => {
    if (i % 3 === 0) return part ? [fill(part, named)] : [];
    return i % 3 === 1 ? [draw[part](fill(parts[i + 1], named))] : [];
  });
}
`;
}

// Swift and C# look strings up by key. A plural is stored as its two English forms.
const flatEntries = (en: Record<string, Entry>, prefix: string): [string, string][] =>
  under(en, prefix, 'common.').flatMap(([key, entry]): [string, string][] =>
    typeof entry === 'string'
      ? [[key, entry]]
      : [
          [`${key}_one`, entry.one ?? entry.other],
          [`${key}_other`, entry.other],
        ],
  );

const literal = (value: string) =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;

function swiftModule(en: Record<string, Entry>): string {
  const lines = flatEntries(en, 'apple.').map(
    ([k, v]) => `        ${literal(k)}: ${literal(v)},\n`,
  );
  return `// Generated by scripts/text.ts from text/strings/en.json. Do not edit: run \`just text\`.

/// The text of the iOS and Mac apps. A plural always takes \`count\`.
public enum VText {
    public static func t(_ key: String, _ args: [String: Any] = [:]) -> String {
        var name = key
        if let count = args["count"] {
            name += "\\(count)" == "1" ? "_one" : "_other"
        }
        // Split on the braces, so a filled-in value is never read as a placeholder.
        let parts = (strings[name] ?? key).split(
            omittingEmptySubsequences: false, whereSeparator: { $0 == "{" || $0 == "}" })
        return parts.enumerated().map { index, part in
            guard index % 2 == 1 else { return String(part) }
            return args[String(part)].map { "\\($0)" } ?? "{\\(part)}"
        }.joined()
    }

    private static let strings: [String: String] = [
${lines.join('') || '        :\n'}    ]
}
`;
}

function csharpModule(en: Record<string, Entry>): string {
  const lines = flatEntries(en, 'windows.').map(
    ([k, v]) => `        [${literal(k)}] = ${literal(v)},\n`,
  );
  return `// <auto-generated/>
// Generated by scripts/text.ts from text/strings/en.json. Do not edit: run \`just text\`.
#nullable enable
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace Virtue.WindowsApp.Core;

/// <summary>The text of the Windows app. A plural always takes count.</summary>
public static class VText
{
    public static string T(string key, params (string Name, object? Value)[] args)
    {
        var values = new Dictionary<string, string>();
        foreach (var (name, value) in args)
        {
            values[name] = value?.ToString() ?? string.Empty;
        }

        var entry = values.TryGetValue("count", out var count) ? key + (count == "1" ? "_one" : "_other") : key;
        var text = Strings.TryGetValue(entry, out var found) ? found : key;
        return Regex.Replace(text, @"\\{([a-z][a-z0-9_]*)\\}",
            match => values.TryGetValue(match.Groups[1].Value, out var filled) ? filled : match.Value);
    }

    private static readonly Dictionary<string, string> Strings = new()
    {
${lines.join('')}    };
}
`;
}

// A key named in Swift or C# that the English file does not have would show as itself.
function checkKeys(en: Record<string, Entry>) {
  const walk = (dir: string): string[] =>
    existsSync(join(ROOT, dir))
      ? readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
          e.isDirectory()
            ? ['bin', 'obj', 'Generated'].includes(e.name) || e.name.startsWith('.')
              ? []
              : walk(`${dir}/${e.name}`)
            : /\.(swift|cs)$/.test(e.name)
              ? [`${dir}/${e.name}`]
              : [],
        )
      : [];
  for (const file of ['client/ios', 'client/mac', 'client/shared-swift', 'client/windows'].flatMap(
    walk,
  )) {
    const source = readFileSync(join(ROOT, file), 'utf8');
    for (const [, key] of source.matchAll(/VText\.[tT]\(\s*"([^"]+)"/g)) {
      if (!(key in en)) problems.push(`${file}: ${key} is not in text/strings/en.json.`);
    }
  }
}

// Rust gets a constant for a plain string and a function for one with placeholders, so a
// wrong key or a missing value does not compile.
function rustModule(en: Record<string, Entry>): string {
  const items = under(en, 'rust.', 'common.').map(([key, entry]) => {
    const name = key.replace(/^rust\./, '').replace(/\./g, '_');
    const plural = typeof entry !== 'string';
    const params = plural ? [...new Set(['count', ...paramsOf(entry)])] : paramsOf(entry);
    if (!params.length)
      return `pub const ${name.toUpperCase()}: &str = ${literal(entry as string)};\n`;
    const args = params.map((p) => `${p}: impl std::fmt::Display`).join(', ');
    // The strings capture the arguments by name.
    const format = (text: string) => `format!(${literal(text)})`;
    const body =
      typeof entry === 'string'
        ? `    ${format(entry)}\n`
        : `    let count = count.to_string();\n    if count == "1" {\n        ${format(entry.one ?? entry.other)}\n    } else {\n        ${format(entry.other)}\n    }\n`;
    return `pub fn ${name}(${args}) -> String {\n${body}}\n`;
  });
  return `// Generated by scripts/text.ts from text/strings/en.json. Do not edit: run \`just text\`.\n\n${items.join('')}`;
}

/** The `:2d` part of each placeholder that has one, by name. */
const specsOf = (entry: Entry) =>
  Object.fromEntries(
    texts(entry)
      .flatMap((text) => [...text.matchAll(PLACEHOLDER)])
      .filter((m) => m[2])
      .map((m) => [m[1], m[2]]),
  );

/**
 * The format specifier of each placeholder. A spec is a position, then `d` for a number.
 * Placeholders with no position take the free ones in the order they appear, except that a
 * lone `{name:d}` is a plain `%d`.
 */
function formatSpecifiers(order: string[], specs: Record<string, string>) {
  const taken = new Set(order.map((name) => parseInt(specs[name] ?? '', 10)));
  let next = 1;
  return Object.fromEntries(
    order.map((name) => {
      const spec = specs[name] ?? '';
      if (spec === 'd' && order.length === 1) return [name, '%d'];
      let position = parseInt(spec, 10);
      if (!position) {
        while (taken.has(next)) next++;
        position = next++;
      }
      return [name, `%${position}$${spec.endsWith('d') ? 'd' : 's'}`];
    }),
  );
}

/** Escapes text for an Android string resource. `order` numbers the placeholders. */
function androidValue(value: string, order: string[], specs: Record<string, string>): string {
  const formats = formatSpecifiers(order, specs);
  let out = value.replace(/\\/g, '\\\\');
  if (order.length) out = out.replace(/%/g, '%%');
  out = out
    .replace(PLACEHOLDER, (_, name) => formats[name])
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
    .replace(/^([@?])/, '\\$1');
  // Android collapses runs of spaces and trims the ends unless the value is quoted.
  return /^ | $| {2}/.test(out) ? `"${out}"` : out;
}

// `pt-BR` and `zh_Hant` become `values-b+pt+BR` and `values-b+zh+Hant`.
const valuesDir = (lang: string) =>
  lang === 'en'
    ? 'values'
    : /[-_]/.test(lang)
      ? `values-b+${lang.split(/[-_]/).join('+')}`
      : `values-${lang}`;

function androidXml(lang: string, table: Record<string, Entry>, en: Record<string, Entry>): string {
  const lines = under(table, 'android.', 'common.').map(([key, entry]) => {
    // The English decides each placeholder's position and type, for every language.
    const order = paramsOf(en[key] ?? entry);
    const specs = specsOf(en[key] ?? entry);
    const name = key.replace(/^android\./, '').replace(/\./g, '_');
    if (typeof entry === 'string')
      return `    <string name="${name}">${androidValue(entry, order, specs)}</string>\n`;
    const items = Object.entries(entry).map(
      ([form, text]) =>
        `        <item quantity="${form}">${androidValue(text, order, specs)}</item>\n`,
    );
    return `    <plurals name="${name}">\n${items.join('')}    </plurals>\n`;
  });
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/text.ts from text/strings/${lang}.json. Do not edit: run \`just text\`. -->
<resources>
${lines.join('')}</resources>
`;
}

const { tables, en } = load();

// A key still in the hand-written file would be declared twice.
const handWritten = join(ROOT, RES, 'values/strings.xml');
if (existsSync(handWritten)) {
  const xml = readFileSync(handWritten, 'utf8');
  for (const [key] of under(en, 'android.', 'common.')) {
    if (xml.includes(`name="${key.replace(/^android\./, '').replace(/\./g, '_')}"`))
      problems.push(`${RES}/values/strings.xml still declares ${key}. Delete it there.`);
  }
}

checkKeys(en);

function fail(): never {
  console.error(problems.join('\n'));
  process.exit(1);
}
if (problems.length) fail();

const outputs = new Map<string, string>([
  [WEB_OUT, tsModule(en, 'web.')],
  [API_OUT, tsModule(en, 'api.')],
  [DONATE_OUT, tsModule(en, 'donate.')],
  [APPLE_OUT, swiftModule(en)],
  [WINDOWS_OUT, csharpModule(en)],
  [RUST_OUT, rustModule(en)],
]);
for (const [lang, table] of tables) {
  if (under(table, 'android.', 'common.').length)
    outputs.set(`${RES}/${valuesDir(lang)}/${ANDROID_FILE}`, androidXml(lang, table, en));
}
// Generated Android files for a language that has no strings any more.
const orphans = (existsSync(join(ROOT, RES)) ? readdirSync(join(ROOT, RES)) : [])
  .map((dir) => `${RES}/${dir}/${ANDROID_FILE}`)
  .filter((file) => existsSync(join(ROOT, file)) && !outputs.has(file));

if (argv.includes('--check')) process.exit(0);

for (const [file, content] of outputs) {
  const path = join(ROOT, file);
  if (existsSync(path) && readFileSync(path, 'utf8') === content) continue;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  console.log(`wrote ${file}`);
}
for (const file of orphans) rmSync(join(ROOT, file));
