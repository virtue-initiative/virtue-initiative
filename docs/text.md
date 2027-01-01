# User-facing text

Text that users read is moving into `text/`, one screen at a time. Moving text never changes
its wording.

| File                                                           | What it is                                            |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| `text/strings/en.json`                                         | The English text, one flat `"key": "text"` per string |
| `scripts/text.ts`                                              | Writes the files below. Run it with `just text`       |
| `web/src/generated/text.ts`                                    | Generated. Never edit it                              |
| `api/src/generated/text.ts`                                    | Generated, for the emails. Never edit it              |
| `api-donate/src/generated/text.ts`                             | Generated, for donations and the newsletter           |
| `client/android/app/src/main/res/values/strings_generated.xml` | Generated. Never edit it                              |
| `client/shared-swift/Sources/VirtueKit/Generated/VText.swift`  | Generated, for iOS and Mac. Never edit it             |
| `client/windows/Virtue.WindowsApp.Core/Generated/VText.cs`     | Generated, for Windows. Never edit it                 |
| `client/core/src/generated/text.rs`                            | Generated, for the Rust clients. Never edit it        |

The generated files are not committed. The web app's Vite config, the `cloudflare.config.ts` of
the API and api-donate (dev, tests and deploy), their `bun run typecheck`, and Android's Gradle
build (`generateText`) run the script themselves, so `bun` must be installed. Run `just text` to write them by hand, for example after editing text while the dev server or
Android Studio is open.

Xcode builds through `client/scripts/generate-text.sh`, which the build scripts and the scheme's
pre-action run. The Swift package needs the file to exist before Xcode reads it, so run
`just text` once before opening a new clone in Xcode (`scripts/setup.sh` does). The Windows
project writes it from an MSBuild target. `remote-apple-build.sh` and `remote-windows-build.sh`
write both on Linux and send them over.

The Rust clients compile `client/core/src/generated/text.rs`, which `client/core/build.rs` writes
by running the script, so any Rust build needs `bun`. The `.deb` build container and the Windows
build VM see only `client/`, so `build-deb-docker.sh` and `remote-windows-build.sh` write the file
beforehand.

## Who wrote it

A value that starts with `~` was written by AI. A value with no `~` was written by a person.
The generator removes that one `~`, so users never see it.

```json
"web.login.submit": "~Log in"
```

- Agents adding or moving AI-written text MUST add the `~`. Anything an agent writes or edits
  is AI-written.
- A person rewriting a line removes the `~`.
- A real `~` at the start of the text is written `~~` in AI text and `\\~` in human text (two
  backslashes, as JSON needs).

## Keys

- Shared: `common.<name>`, for a string that means the same thing in the same kind of place
  on more than one platform, such as `common.cancel`. Every generator except the email and
  donation ones includes these. Android reads it as `common_<name>` and Rust as
  `text::COMMON_<NAME>`.
- Repeats within one platform: `web.common.<name>`, `apple.kit.<name>` and
  `api.email.common.<name>`.
- Web: `web.<page>.<name>`, for example `web.login.submit`.
- API (email text): `api.email.<name>`.
- api-donate: `donate.<area>.<name>`.
- Android: `android.<resource name>`, keeping the name from `strings.xml` exactly.
- iOS and Mac: `apple.ios.<name>`, `apple.mac.<name>`, and `apple.kit.<name>` for VirtueKit.
- Windows: `windows.<name>`.
- Rust: `rust.core.<name>` and `rust.linux.<name>`. Code reads them from `virtue_core::text`:
  `rust.core.blank_report` is the constant `text::CORE_BLANK_REPORT`, and a string with
  placeholders is a function, `text::linux_already_stopped(service)`.

Use lower case letters, digits and `_`. Share a key only when the places serve the same
purpose and would change together. Words that merely match, such as a button and a heading,
keep their own keys. Apple buttons in Title Case are `apple.` keys, apart from the sentence
case ones elsewhere.

## Placeholders, plurals and links

Write whole sentences. Put each value that changes in a `{named_placeholder}`, and never build a
sentence from smaller pieces of text. When a word inside a sentence changes, write one string for
each whole sentence:

```json
"web.report.incomplete_day": "~Note: today's report is incomplete. …",
"web.report.incomplete_week": "~Note: this week's report is incomplete. …"
```

Whole sentences may be joined with a space.

**Plurals.** A sentence with a count is one string for each form, ending `_one` and `_other`.
Code names it without the ending and always passes `count`. Zero uses `_other` in English, so a
"no devices" sentence is a string of its own.

```json
"web.report.blocked_one": "~An app blocked {count} screenshot.",
"web.report.blocked_other": "~An app blocked {count} screenshots."
```

```ts
t('web.report.blocked', { count: 2 });
```

A translation may also have `_zero`, `_two`, `_few` and `_many`, and must have `_other`. Android
gets a `<plurals>`, read with `getQuantityString(R.plurals.name, count, count)`. A sentence with
two counts has no good plural form. Say it as two sentences, or stop and report it.

Swift reads `VText.t("apple.mac.name", ["count": 2])` and C# reads
`VText.T("windows.name", ("count", 2))`. Both take the plural key without its ending, and
`just text-check` fails on a key that English does not have.

**Android placeholders.** A `{name}` becomes `%1$s`, numbered by where it first appears in the
English, skipping the positions set by hand (below). `{name:d}` is a number: `%1$d`, or a plain `%d` when it is the string's only
placeholder. `{name:3}` or `{name:2d}` sets the position, for code that passes its arguments in
another order than the sentence reads. Translations may write just `{name}`.

**Android markup.** In the Accessibility disclosure and setup step bodies, write `<b>`, `</b>` and `<br>` as they are. The app draws them with
`HtmlCompat.fromHtml`.

**Links and bold (web, emails and newsletter).** Mark the words with a tag of your choosing and draw each tag with
`tx`. A translator may move the tags anywhere in the sentence. Tags cannot be nested.

```json
"web.auth.accept_terms_label": "~I have read and agree to the <terms>Terms of Use</terms> and <privacy>Privacy Policy</privacy>."
```

```tsx
tx('web.auth.accept_terms_label', {
  terms: (words) => <a href="…">{words}</a>,
  privacy: (words) => <a href="…">{words}</a>,
});
```

With placeholders too, they are the third argument: `tx(key, tags, { email })`.

**Formatting (web and emails).** Any web or email string may use `<strong>`, `<em>` or `<b>`, and
a line break, whether or not the English does. No code changes for them: `t` returns them as
private use characters, which `web/src/utils/formatting.ts` and the email templates draw.
Tab titles, subjects and attributes show the words alone. Do not write a handler for these tags.
Text elsewhere cannot have them, except Android's setup steps (`android.a11y_step_*_body`), which
are read as HTML.

**Emails.** Use `t` from `api/src/generated/text` in `api/src/lib/email/templates.ts`. The same
string serves the plain-text and HTML parts, and `paragraph` and its neighbors escape it, so never
put HTML in the text. `renderDeviceLoggedOutTemplate` is the example to copy.

## Move one screen

Move one screen, or a few strings, per commit.

1. Before editing, write or find a test that asserts the screen's exact words, and run it.
   For Android, add the strings to a test like `SignInTextTest.kt`.
2. Copy each string into `text/strings/en.json`, character for character after a `~`. Keep `…`, curly
   quotes and punctuation as they are. In Android XML, `\'` becomes `'`, `\"` becomes `"`,
   `&amp;` becomes `&`, `&lt;` becomes `<` and `%1$s` becomes `{a_name_saying_what_goes_there}`
   (see "Android placeholders" for `%d`). A `<plurals>`
   becomes `android.<name>_one` and `_other`.
3. Web: replace the literal with `t('web.page.name')`, importing `t` from
   `src/generated/text`. With a placeholder, write `t('web.page.name', { count: 3 })`.
4. Android: delete the `<string>` line from `strings.xml`. Code and layouts stay as they are,
   because the resource name does not change.
5. Run `just check`. The test from step 1 must still pass unchanged.

## Stop and report instead

Leave these where they are, and list them in your report:

- A sentence with two counts, or a changing phrase, that the next section's way does not fit.
- Markup in email HTML.
- A literal with two or more placeholders whose order you are unsure of, or `%s` and `%d`
  whose meaning you cannot tell from the calling code.
- `<string-array>`, and strings with `translatable="false"`.
- A test that reads `strings.xml` directly and would stop seeing your string. Use
  `stringResources()` in the Android tests, which reads both files.

## Wording Google reviews

Google Play reviews the Accessibility disclosure, its consent and declined strings, the notice
about it and the service descriptions (`android.a11y_disclosure_*`, `a11y_declined_*`,
`disclosure_notice_*`, `accessibility_service_*`; CLIENT-037). Changing their words is a
separate decision from moving them, so ask first. `a11y_disclosure_intro` is compared with the
Play Console declaration (`client/android/README.md`), and the disclosure notice can show on a
lock screen. The words in bold in the setup guide must match what Android shows on screen.
`a11y_disclosure_windows`, `a11y_disclosure_alerts_windows` (in place of
`a11y_disclosure_alerts`) and `accessibility_service_description_windows` are for Android 14
and later (CLIENT-041).

## Other languages

There are none yet. A translation is `text/strings/<lang>.json` with the same keys (or some of
them), marked with `~` the same way. Placeholders must match the English.
Android gets a `values-<lang>` file from it. The web app has no language switch yet, so it
still shows English.

For Weblate, the file mask is `text/strings/*.json`, the monolingual base file is
`text/strings/en.json`. Use the format "i18next JSON file v4", which reads the `_one` and
`_other` endings as plurals. It writes placeholders as `{{name}}`, so turn off its placeholder
check and rely on `just text-check`.

## Not moved yet

- The dates in the web app's report ("September 24th, 2026"), which code writes.
- The web app's long relative times ("3 hours ago"), which `dayjs` writes.
- The web Admin pages, which only staff see.
- `shared-web/`, whose components and input errors the landing site and the API also use.
- `Info.plist` usage strings, the Windows package manifest, the Safari extension's manifest and
  its diagnostic errors. The operating system reads these from its own files.
- The units after a number of seconds on the status screens ("60s").
- The developer-only `virtue dev` output, option help and command-line usage text.

## Two counts, or a changing phrase

Write a plural for each count and a string that joins them, a string for each phrase, and whole
sentences with placeholders for both. The web report's `web.report.high_found` is the example.

## A length of time

A length of time with two units, such as "2 hours 5 minutes", is a plural for each unit, a
string that joins the two, and a whole sentence with a `{duration}` placeholder.
`rust.core.clock_behind` is the example.
