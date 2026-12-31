# User-facing text

Text that users read is moving into `text/`, one screen at a time. Moving text never changes
its wording.

| File                                                           | What it is                                            |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| `text/strings/en.json`                                         | The English text, one flat `"key": "text"` per string |
| `text/origin/en.json`                                          | Who wrote each string: `"ai"` or `"human"`            |
| `scripts/text.ts`                                              | Writes the two files below. Run it with `just text`   |
| `web/src/generated/text.ts`                                    | Generated. Never edit it                              |
| `client/android/app/src/main/res/values/strings_generated.xml` | Generated. Never edit it                              |

Set a mark to `"human"` only when a person wrote or rewrote that string. Anything an agent
writes or edits is `"ai"`.

## Keys

- Web: `web.<page>.<name>`, for example `web.login.submit`.
- Android: `android.<resource name>`, keeping the name from `strings.xml` exactly.

Use lower case letters, digits and `_`. Do not reuse one key for two places just because
the words match.

## Move one screen

Move one screen, or a few strings, per commit.

1. Before editing, write or find a test that asserts the screen's exact words, and run it.
   For Android, add the strings to a test like `SignInTextTest.kt`.
2. Copy each string into `text/strings/en.json`, character for character. Keep `…`, curly
   quotes and punctuation as they are. In Android XML, `\'` becomes `'`, `\"` becomes `"`,
   `&amp;` becomes `&` and `%1$s` becomes `{a_name_saying_what_goes_there}`.
3. Add the same key to `text/origin/en.json` with `"ai"`.
4. Web: replace the literal with `t('web.page.name')`, importing `t` from
   `src/generated/text`. With a placeholder, write `t('web.page.name', { count: 3 })`.
5. Android: delete the `<string>` line from `strings.xml`. Code and layouts stay as they are,
   because the resource name does not change.
6. Run `just text`, then `just check`. The test from step 1 must still pass unchanged.

## Stop and report instead

Leave these where they are, and list them in your report:

- Plurals: `<plurals>` in Android, or code that picks a word by a count.
- Sentences built from pieces: strings joined with `+` or a template, a word chosen inside a
  sentence, or one string placed inside another.
- Sentences with markup or an element inside them: links, `<strong>`, `<b>`, `<br>`, or JSX
  such as `Please <a>report it</a>.`
- A literal with two or more placeholders whose order you are unsure of, or `%s` and `%d`
  whose meaning you cannot tell from the calling code.
- `<string-array>`, and strings with `translatable="false"`.
- The Android Accessibility disclosure and its service descriptions (`a11y_disclosure_*`,
  `a11y_declined_*`, `disclosure_notice_*`, `accessibility_service_*`). Google Play reviews
  that wording (CLIENT-037).
- A test that reads `strings.xml` directly and would stop seeing your string. Use
  `stringResources()` in the Android tests, which reads both files.

## Other languages

There are none yet. A translation is `text/strings/<lang>.json` with the same keys (or some of
them) and `text/origin/<lang>.json` with a mark for each. Placeholders must match the English.
Android gets a `values-<lang>` file from it. The web app has no language switch yet, so it
still shows English.

For Weblate, the file mask is `text/strings/*.json`, the monolingual base file is
`text/strings/en.json`, and the format is "JSON file".
