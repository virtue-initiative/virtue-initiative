# CI checks

The exact commands each GitHub Actions workflow runs, per component, so you can run the same
thing locally. `just --list` wraps the everyday ones. When a workflow's commands change, update
this page, the matching `just` recipe and `scripts/check-changed.ts`, which `just check` uses to
run these for every area a branch touches. For what to run while working, see
[`checking-changes.md`](checking-changes.md).

## Web/API CI (`.github/workflows/web.yml`)

Run this when touching `api/`, `api-donate/`, `web/`, `landing/`, `shared-web/`, or `theme.json`.

### API

From `api/`:

```bash
bun install
bun run typecheck
bun run test
bun run format:check
```

Notes:

- `bun run test` runs `vitest run`. Plain `bun test` would start Bun's own test runner instead.
- API tests are documented in `api/TESTING.md`.

### Donate API

From `api-donate/`:

```bash
bun install
bun run typecheck
bun run test
bun run format:check
```

Notes:

- `bun run test` runs `vitest run` (Stripe calls are mocked via `cloudflare:test` `fetchMock`; webhook signatures are generated locally).
- Standalone Worker with separate `staging`/`prod` environments (own D1 database and route each), same pattern as `api/`. Deploys via `bun run deploy:staging` or `bun run deploy:prod`.
- Requires secrets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` per Worker (`bunx wrangler secret put ... --name staging-donate|donate`, since `cf` can't set a single secret yet).

### Web app

From `web/`:

```bash
bun install
bun run typecheck
bun run test
bun run format:check
bun run build
```

Notes:

- `web/src/generated/` is not committed. Vite, Vitest and `bun run typecheck` write it from `text/` first (docs/text.md).
- `bun run build` also writes `third-party-licenses.txt` into `dist/` and fails when a bundled package has no license, a license that is not allowed, or no license text (WEB-075). The allowlist is in `shared-web/notices.ts`.

### Landing site

From `landing/`:

```bash
bun install
GITHUB_TOKEN=stub bun run typecheck
bun run test
bun run format:check
GITHUB_TOKEN=stub bun run build
```

Notes:

- The production build holds back content marked for an unreleased version (LAND-015), so it needs the stable version. Deploys get it from the release data, and the check workflow sets `VIRTUE_STABLE_VERSION` from the latest release. A local `bun run build` needs `VIRTUE_STABLE_VERSION=0.1.10` (the current stable version) only when a page uses a marker.
- CI provides `GITHUB_TOKEN` for landing checks because release metadata scripts may read GitHub releases.
- `typecheck` and `build` both prepare release data first.
- `build` also writes `third-party-licenses.txt` into `dist/` and fails on a package with no license, a license that is not allowed, or no license text (LAND-014). `prebuild` first runs `landing/scripts/build-web-notices.mjs`, which builds the web app into a temporary folder and keeps its `third-party-licenses.txt` for the `/licenses` page, so the landing build needs the web dependencies installed (the root `bun install` does).

### Shared web package

`shared-web/` has no typecheck or test step of its own in CI, only the format check. If you change it, at minimum run:

From `shared-web/`:

```bash
bun run format:check
```

Also rerun the dependent checks in both `web/` and `landing/`, since that is where breakage will surface.

## Spec and doc checks (`.github/workflows/spec-check.yml`)

From the repo root:

```bash
bun scripts/spec-check.ts                      # every test cites a spec ID (just spec-check)
bun scripts/doc-check.ts                       # docs only name files that exist (just doc-check)
bun scripts/check-deploy-secrets.ts --check-usage
```

## Client version check (`.github/workflows/version-check.yml`)

This only applies to pull requests into `main` that change client release versions.

CI compares `client/version.properties` on the PR branch against the base branch. To run the same script locally:

```bash
base_version_file="$(mktemp)"
git show <base-sha>:client/version.properties > "${base_version_file}"
./client/scripts/check-version-bump.sh "${base_version_file}" ./client/version.properties
```

Replace `<base-sha>` with the commit or branch you are targeting, for example `origin/main`.
CI first runs the script's own test, `./client/scripts/check-version-bump-test.sh`.

## TestFlight "What to Test" (`.github/workflows/testflight-notes-check.yml`)

Pull requests into `main` must have a `# What to Test (iOS)` section in the PR body, with plain sentences for TestFlight testers. The check fails without it. The section is read by `client/scripts/extract-testflight-notes.sh`, which prints the text under the heading up to the next heading of the same or higher level. The `client-ios.yml` distribution job on `main` uses that text as the build's "What to Test". Staging builds keep the version label.

## Rust client workspace

The Rust workspace lives in `client/` (see `client/README.md`). Several members only compile on their own OS, so always name the package (`-p virtue-core`).

If you touch shared Rust code in `client/core/`, run the checks for every platform you can validate, because platform crates depend on it.

### The state file key (`VIRTUE_STATE_KEY`)

The client core encrypts its state file under a key it takes at build time from the `VIRTUE_STATE_KEY` environment variable (CORE-034, `client/core/build.rs`). Without it, a build uses a development key from the source, which is fine for local and fork builds (a release-profile build prints a cargo warning). Each of the five client workflows sets it from the repo secret `VIRTUE_STATE_KEY` at job level, so it reaches cargo directly (Linux, Windows), through Gradle (Android), through `xcodebuild` and its script phases (macOS, iOS), and into the `.deb` container, where `build-deb-docker.sh` passes it with `-e VIRTUE_STATE_KEY`. On a push to `staging` or `main`, the action `.github/actions/require-state-key` fails the job when the secret is missing or is not 64 hex characters. Pull requests are not checked: one from a branch of this repo builds with the secret, and one from a fork gets no secrets and builds with the development key.

The secret is 64 hex characters (32 bytes). Staging and release builds must use the same one, and it must never change: a build with another key cannot read the state file a build with the old key wrote, so changing it signs every device out on update. Andrew keeps a backup copy.

### Linux client CI (`.github/workflows/client-linux.yml`)

From `client/`:

```bash
cargo deny --locked check licenses
cargo fmt --all -- --check
cargo clippy -p virtue-core --all-targets -- -D warnings
cargo clippy -p virtue-linux --all-targets -- -D warnings
cargo test -p virtue-core
cargo test -p virtue-core --features testing --tests
cargo test -p virtue-linux
bun ../scripts/notices.ts
./linux/scripts/build-deb-docker.sh --debug
VIRTUE_DEB="$(ls target-docker/debian/*.deb)" cargo test -p virtue-linux --test deb_package -- --ignored
```

Notes:

- CI pins `cargo-deny` 0.22.3 and `cargo-about` 0.9.3. Install the same with `cargo install --locked cargo-deny@0.22.3` and `cargo install --locked cargo-about@0.9.3 --features cli`.
- `bun ../scripts/notices.ts` (`just notices`) writes every app's third party notices to `client/target-notices/<platform>/` and fails on a crate whose license isn't allowed in `client/about.toml` or can't be found (CLIENT-038). CI uploads them as the `third-party-notices` artifact. `cargo deny` checks the same allowlist (`client/deny.toml`) across the workspace, build-only crates included.

- This is the most complete Rust CI workflow and is the baseline for Linux or shared-core changes.
- `build-deb-docker.sh` is the packaging step CI runs after the tests and the integration test. It builds inside a container with an older glibc, so the `.deb` runs on older distributions. Pushes to `staging` and `main` build without `--debug` and with `VIRTUE_ENABLE_AUTO_UPDATE=1`. Locally, `client/linux/scripts/build-deb.sh` builds the same package against this machine's glibc, without Docker.

### Linux client integration test (`.github/workflows/client-linux.yml`, integration test step)

End-to-end smoke test: starts the API against a fresh local D1 database, runs the real `virtue-linux` daemon under Xvfb, signs in as the seeded dev account and checks that a device and its batches land in the database. See `client/linux/README.md`.

```bash
bun client/linux/scripts/integration-test.ts
```

Requires `bun`, `cargo`, `curl`, `xvfb-run` on `PATH` (on Debian/Ubuntu: `apt-get install xvfb`). The Linux, macOS and Windows tests share `client/scripts/integration-test-lib.ts`. Android and iOS have none yet.

### macOS client CI (`.github/workflows/client-macos.yml`)

Run these on macOS.

From `client/`:

```bash
cargo build --target aarch64-apple-darwin -p virtue-mac -p virtue-mac-ffi
cargo clippy --target aarch64-apple-darwin -p virtue-core --all-targets -- -D warnings
cargo clippy --target aarch64-apple-darwin -p virtue-mac --all-targets -- -D warnings
cargo test --target aarch64-apple-darwin -p virtue-core
cargo test --target aarch64-apple-darwin -p virtue-core --features testing --tests
cargo test --target aarch64-apple-darwin -p virtue-text-detection
(cd shared-swift && swift test)
./mac/scripts/build-dmg.sh --profile debug --arch arm64
./mac/scripts/check-notices.sh target/macos/Virtue.app
```

Notes:

- `build-dmg.sh` validates the app bundle and DMG packaging path. The build also needs Bun and `cargo-about` 0.9.3, which write the third party notices that a build phase bundles with Sparkle's license (CLIENT-038). `check-notices.sh` checks the app contains the file.
- Pushes to `staging` and `main` add `--release` to the cargo commands and run `build-dmg.sh` with no flags, which builds the release app for both architectures.

### macOS client integration test (`.github/workflows/client-macos.yml`, integration test step)

Same smoke test, run against the real `virtue-mac` daemon binary with capture mocked, since CI has no Screen Recording grant. `client/mac/DESIGN.md` explains why that is safe.

```bash
bun client/mac/scripts/integration-test.ts
```

macOS only. Requires `bun`, `cargo`, `curl` on `PATH`.

### Windows client CI (`.github/workflows/client-windows.yml`)

Run these on Windows.

From the repo root, write the Rust part of the third party notices (needs `bun` and `cargo-about`), then from `client/`:

```powershell
bun scripts/notices.ts windows
cargo clippy --target x86_64-pc-windows-msvc -p virtue-core --all-targets -- -D warnings
cargo clippy --target x86_64-pc-windows-msvc -p virtue-windows --all-targets -- -D warnings
cargo test --target x86_64-pc-windows-msvc -p virtue-core
cargo test --target x86_64-pc-windows-msvc -p virtue-core --features testing --tests
cargo test --target x86_64-pc-windows-msvc -p virtue-windows
dotnet test ./windows/Virtue.WindowsApp.Tests/Virtue.WindowsApp.Tests.csproj -c Debug
./windows/scripts/build-msix.ps1 -Profile Debug -SkipTests
./windows/scripts/check-notices.ps1 -Package (Get-ChildItem windows/dist/*.msix).FullName
```

Notes:

- `build-msix.ps1` adds the NuGet packages and the .NET runtime to the notices (`build-notices.ps1`, which uses the `nuget-license` tool pinned in `client/windows/.config/dotnet-tools.json`) and fails on a package whose license is not allowed or has no text (CLIENT-038). It checks its own MSIX with `check-notices.ps1`; the CI step checks again. `remote-windows-build.sh --mode msix` writes the Rust part on this machine and sends it to the VM.
- From Linux, run the same checks in the Windows VM with `./client/windows/scripts/remote-windows-build.sh --build-host <vm> --mode smoke` (see `client/windows/README.md`).
- `-SkipTests` stops `build-msix.ps1` running the .NET tests again after `dotnet test` has.
- Pushes to `staging` and `main` add `--release` to the cargo commands, test with `-c Release`, and package with `-Profile Release -Version <build_label>`. Debug packaging is the PR-time smoke test.

### Windows client integration test (`.github/workflows/client-windows.yml`, integration test step)

Same smoke test, driving the `virtue-windows` library through a small `virtue-windows-ci-runner` binary, since Windows has no separate daemon process. See `client/windows/DESIGN.md`.

```bash
bun client/windows/scripts/integration-test.ts
```

Windows only. Requires `bun`, `cargo` on `PATH`.

### Android client CI (`.github/workflows/client-android.yml`)

Run these on a machine with JDK 17, the Android SDK, NDK `26.1.10909125`, the Rust Android targets, Bun and `cargo-about` installed (see `client/android/README.md`).

From `client/android/`:

```bash
./gradlew --no-daemon -PrustProfile=debug :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
./scripts/check-notices.sh app/build/outputs/apk/debug/*.apk
```

Notes:

- CI also installs `cargo-ndk`, and `cargo-about` 0.9.3 and Bun, which the build uses to write the third party notices into the app's assets (CLIENT-038). The build fails on an Android library whose license isn't allowed or can't be found. `check-notices.sh` checks that the APK packages the file.
- Pushes to `staging` and `main` run this instead, to build the signed release APK and the app bundle for Google Play, and check both for the notices:

```bash
./gradlew --no-daemon -PrustProfile=release :app:lintRelease :app:assembleRelease :app:bundleRelease
./scripts/check-notices.sh app/build/outputs/apk/release/*.apk app/build/outputs/bundle/release/*.aab
```

### Android screen story (`.github/workflows/client-android.yml`, `screen-story` job)

Runs the app's screens and Accessibility service on the JVM against the real API and web app (`TESTING.md`). From the repo root, on Linux:

```bash
just e2e-android-screens
```

Notes:

- Needs the Android SDK (`ANDROID_HOME`, no NDK), JDK 17, `cargo-about`, Chromium or Chrome, and the OCR libraries the Linux client needs (`libleptonica-dev`, `libtesseract-dev`, `libclang-dev`, `clang`).
- On a PR into `staging` it runs when the Android app, the shared Rust paths, `api/`, `web/`, `shared-web/`, `scripts/seed/` or the other paths listed in the workflow change. Every other trigger runs it.
- It uses no repo secrets and no Cloudflare login. A failed run uploads the API and web logs and the test results as `android-screen-story-logs`.
- `just check` runs it after the Android build. For a change only to `api/`, `web/` or the core, run it yourself.

### iOS client CI (`.github/workflows/client-ios.yml`)

Run these on macOS with Xcode.

From `client/`:

```bash
cargo clippy -p virtue-ios --all-targets -- -D warnings
```

From `client/ios/`:

```bash
./scripts/build-ios.sh --destination "generic/platform=iOS" --derived-data .derived-data-ci-ios --code-signing-allowed NO
./scripts/check-notices.sh .derived-data-ci-ios/Build/Products/*-iphoneos/VirtueIOS.app
```

Notes:

- The build also needs Bun and `cargo-about` 0.9.3, which write the third party notices that a build phase bundles (CLIENT-038). `check-notices.sh` checks the app contains the file.
- CI's PR-time smoke test is the unsigned device build above.
- Pushes to `staging` and `main` add `--configuration Release`, then package the app and upload it to TestFlight with `client/ios/scripts/build-and-upload-testflight.sh`. A separate Linux job, `distribute-testflight`, then adds the build to its TestFlight group with `client/ios/scripts/distribute-testflight-build.mjs` (see `client/ios/RELEASING.md`).

### Swift style (`.github/workflows/swift-format.yml`)

Run this when touching any `.swift` file (`client/mac/`, `client/ios/`, `client/shared-swift/`).

From the repo root:

```bash
./scripts/swift-format.sh --check
```

Notes:

- Uses Apple's `swift-format` with the repo-root `.swift-format` config (4-space indent, 100 columns). It ships with Xcode 16+ and Swift 6 toolchains, so there's nothing extra to install, on macOS or Linux.
- `./scripts/swift-format.sh` (`just swift-format`) fixes formatting in place. `--check` (`just swift-format-check`) also fails on lint rules the formatter can't fix.
- It only looks at tracked files, so build output and checked-out packages are skipped.
- CI pins `swift:6.1.2`, because `swift-format`'s output can change between releases. If your local version formats differently from CI, CI's version wins.
- C FFI declarations (`@_silgen_name`/`@_cdecl`) keep their snake_case Rust symbol names, with `// swift-format-ignore: AlwaysUseLowerCamelCase` above each one.
