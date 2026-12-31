# Testing

How specs and tests connect, and how to write a test. For what to run while you work, see
[`docs/checking-changes.md`](docs/checking-changes.md).

The specs say what the software must do, and the tests prove it. A test that proves
a guarantee should still pass after the code behind it is rewritten, so tests check
behavior at a component's public interface, not its internals.

## Specs and tests

Every component with behavior worth guaranteeing has a `SPEC.md` (see the table in
`AGENTS.md`). Each section has a stable ID such as `API-038` or `WEB-012`.

- Every test MUST cite at least one spec ID. `just spec-check` enforces this in CI.
- Cite the narrowest section that is true. Tag a whole `describe` block or Rust module
  only when every test in it proves the same section.
- An edge case worth guaranteeing goes in the spec as a sentence first, then as a test.
  If no sentence in the spec explains why a test exists, add one or delete the test.
- A test that guards no product behavior, such as a self-test of a test helper or fake,
  cites `NO-SPEC` instead, with a comment saying why. Use it rarely: if users or another
  component would notice the behavior, it belongs in a spec. `just spec-coverage` lists
  every `NO-SPEC` test.

Where the ID goes:

| Language            | Put the ID in                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| TypeScript (Vitest) | The `it`/`test` title or an enclosing `describe` title, as a suffix: `describe('POST /d/batch (API-038)', ...)`  |
| Rust                | A comment directly above `#[test]`, or above the enclosing `mod`, or the file's `//!` header: `// CORE-002: ...` |
| C#, Kotlin, Swift   | A comment directly above the test method or its enclosing class                                                  |

## Where tests attach

Test through the interface a user or another component uses. Anything behind it is
free to change.

| Component             | Test through                                                                                            | Test setup                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `api/`, `api-donate/` | HTTP requests via `SELF.fetch`, plus visible effects: later responses, logged emails, R2 objects        | Workers Vitest pool with real D1 and R2 (`api/TESTING.md`)     |
| `web/`                | What the user sees and does, by role and visible text (Testing Library), with the network mocked by MSW | `web/src/test-utils.tsx`, `web/src/mocks/`                     |
| `client/core/`        | The `Scenario` DSL, which drives the whole daemon with a fake clock, randomness, platform and API       | `client/core/src/testing/`, `client/core/tests/scenarios.rs`   |
| Platform clients      | Each platform's own test project, plus the device → API integration tests in `client/*/scripts/`        | `docs/ci-checks.md`                                            |
| Device to partner     | Stories on fake operating systems, with the real core, API and web app: `just e2e-fake`                 | `client/core/src/testing/fake_os/`, `client/scripts/e2e-fake/` |
| Contracts             | The shared vectors in `batch-format/vectors/`, checked by both the Rust and TypeScript implementations  | `batch-format/SPEC.md`                                         |

Test an internal function directly only when it is pure and its whole input space is
hard to reach from outside (encodings, time math, layout). It still cites the section
whose behavior it serves.

### Fake operating systems

`just e2e-fake` drives simulated devices through stories and reads the partner's log
in a headless Chromium. It takes about 30 seconds once built, and CI does not run it
yet. Each profile (Linux, iOS) sits at the core's `ScreenshotHooks` and
`LifecycleHooks` and imitates how that OS runs the daemon: its processes, clocks,
sleep, reboot and login. The devices live through the last 24 hours in fast-forward,
so a story can wait hours without waiting.

A run has its own settings (`api/.dev.vars.e2e`, read by `--mode e2e`), so a
`./scripts/launch.sh` stack keeps its own. The two share the local database,
because `cf dev` cannot be pointed at another one, and each run adds 16 test
accounts to it.

A passing story says nothing about:

- The native capture code, such as the Linux portal or the Safari extension's JavaScript.
- The app screens and buttons of the client apps.
- OS behaviour that nobody has taught the fakes. A profile is only as true as what
  was read from the real adapter, so update it when the adapter changes.
- Network failures, and emails sent by the API's scheduled jobs.

To add a profile, implement the two hook traits and `FakeDevice` beside `linux.rs`,
name it in `client/core/examples/fake_device.rs` and add it to `OSES` in
`client/scripts/e2e-fake/world.ts`.

### Android screens without a phone

`just e2e-android-screens` runs `MainActivity` and the Accessibility service on the
JVM with Robolectric, joined to the core built for this machine, the real API and
the web app. One story signs in, pauses and reads the partner's log. It needs the
Android SDK (`ANDROID_HOME`) and takes about 25 seconds once built. CI runs it in
the `screen-story` job of `client-android.yml` (`docs/ci-checks.md`). The first run
downloads about 350 MB: Robolectric's libraries go to the Gradle cache and its
Android jar to `~/.m2/repository/org/robolectric`.

The Kotlin half is the `screen` package of the app's unit tests (`ScreenStory.kt`) and runs
only with `-PscreenStory`. `client/scripts/e2e-fake/android-screens.test.ts` starts
it. It shares `api/.dev.vars.e2e` with `just e2e-fake`, so run one at a time.

A passing story says nothing about:

- How anything looks, or whether it can be reached by touch. A button is pressed by
  calling its click handler.
- Android starting, stopping or killing the app and its service, permissions,
  restricted settings, battery limits, boot and notifications.
- Real screenshots. A shadow returns a fixed picture and copies only Android's
  limit on how often they can be taken.
- The Android build of the native library: ML Kit text detection, the release
  profile and the phone's CPU.

## Known bugs

When the code doesn't meet the spec and the fix belongs in a later change:

- Write the test for the spec'd behavior anyway.
- TypeScript: use `it.fails(...)` with a `// KNOWN-BUG: <what is wrong>` comment
  directly above. When the code is fixed the test starts failing, so drop `.fails`.
- `it.fails` passes whichever assertion throws, so its body holds only the check that shows
  the bug. If the test needs a setup check first (a status, a precondition), use a normal
  `it` that asserts today's wrong behavior instead, with the `KNOWN-BUG` comment saying what
  the spec wants. It then fails both when the bug is fixed and when something else breaks.
- Rust: add `#[should_panic(expected = "KNOWN-BUG")]` and give the assertion that shows
  the bug a message starting `KNOWN-BUG: <what is wrong>`. A setup failure panics with a
  different message, so it still fails the test. When the code is fixed the test fails
  with "did not panic", so drop the attribute and the message. Keep `#[ignore]` for tests
  that are not meant to run in CI, such as generators.
- `just spec-coverage` lists every `KNOWN-BUG`, so it doubles as the fix list.

## Coverage

`just spec-coverage` prints, for each spec section, how many tests cite it, plus the
uncovered sections and the known bugs.

`scripts/spec-coverage-allow.txt` lists the sections that have no test yet. CI fails
when a new section has no test, and when a listed section gains one (remove its line),
so the list only shrinks. Sections with nothing to test, such as overviews, stay on
the list with a reason.

## Keeping edge cases out of the main code

- Handle edge cases at the boundaries. Validate, clamp and normalize where data comes in
  (request parsing, the batch materializer, settings parsing), so the logic behind it
  only sees valid data. One clamp in one place needs one table test.
- Before adding a branch for an edge case, check whether the data model can make it
  impossible: an enum instead of several booleans, a required field after parsing.
- Write edge cases as rows of a table test (`it.each`, a Rust array of cases), not as
  a new test per case. Adding a case should mean adding a line.

## Workflow

1. Behavior change: update the spec first, then add or change a test that cites it,
   then change the code.
2. Bug fix: add a test that fails without the fix and cites the section it violates. If
   no section covers the case, add the sentence to the spec in the same change.
3. Refactor: the tests should not change. If they have to, they were testing the design;
   rewrite them against the interface.

## Property and mutation testing

Two extra tools that find what example-based tests miss. Neither replaces the rules above:
a property test still cites the spec ID of the sentence it proves, in the same places.

**Property tests** are for a large input space with a crisp invariant, such as "decoding
what was encoded gives the same event", "raising the rollout never turns a flag off for a
user", or "an encrypted batch opens only with its own key". They run `fast-check`
(TypeScript) or `proptest` (Rust) over generated inputs. Keep case counts modest so a file
runs in a few seconds, and keep them in their own `*.property.test.ts` or `properties.rs`
file. Use an example test, not a property, when the input space is small or the expected
value can only be written by repeating the code under test.

| Package        | Property tests                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `api/`         | `api/test/feature-flags.property.test.ts` (API-061)                                                                       |
| `web/`         | `web/src/utils/cache/sync.property.test.ts`, `web/src/utils/time.property.test.ts`, `web/src/utils/risk.property.test.ts` |
| `client/core/` | `client/core/tests/properties.rs` (BATCH-002, BATCH-003, BATCH-005)                                                       |

They run with each package's normal test command. When a property fails, the framework
prints a shrunk counterexample. Turn it into a table row of an example test so it stays
fixed, then fix the code.

**Mutation testing** changes the code on purpose (flips a comparison, deletes a statement,
returns a constant) and reruns the tests. A mutant that no test fails is _missed_: that
code can change without any test noticing. It is slow, so it is not part of CI for PRs.
`.github/workflows/mutation.yml` runs it monthly and on demand, one job per tool, and
uploads each report as an artifact.

| Command             | Tool          | Scope                                                                                                                                            |
| ------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `just mutants-core` | cargo-mutants | `client/core/src/crypto.rs`, `client/core/src/module/lifecycle.rs`, `client/core/src/module/upload.rs`, `client/core/src/module/upload/batch.rs` |
| `just mutants-web`  | Stryker       | `web/src/utils/api/crypto.ts`, `batch-materializer.ts`, `web/src/utils/cache/sync.ts`                                                            |

Install `cargo-mutants` once with `cargo install --locked cargo-mutants`. The scope lives
in `client/core/.cargo/mutants.toml` and
`web/stryker.config.json` (which narrows the tests with `web/vitest.mutation.config.ts`).
Flags after the recipe name go to the tool, for example
`just mutants-core --file core/src/crypto.rs`. The tools edit source files in place and
restore them, because the tests read `batch-format/vectors/` outside each package, so start
from a clean tree and do not run tests in the same checkout meanwhile. Reports are in
`mutants.out/` (see `missed.txt`) and `web/reports/mutation/index.html`. `api/` is not
mutated: Stryker cannot drive the Workers Vitest pool.

A surviving mutant means one of two things. Either the spec has no sentence that says
what the changed code must do, so add the sentence first, or the spec says it and no test
checks it, so add a test that cites that section. If the mutant changes nothing anyone can
observe (a log message, an equivalent rewrite), skip it, and exclude it in the tool's
config only when it keeps coming back.
