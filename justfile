# Catalog of the commands devs actually run day to day, grouped by component.
# Run `just --list` to see everything. Each recipe is a thin delegation to an
# existing script or package.json command — see docs/ci-checks.md for the exact
# command sequences CI runs.

set positional-arguments

# --- top-level ---------------------------------------------------------

# One-time repo bootstrap: installs deps, copies config, runs local migrations.
[group('dev')]
setup *args:
    ./scripts/setup.sh {{args}}

# (Re)seed local sample accounts, devices, and a week of activity ending now.
[group('dev')]
seed *args:
    bun scripts/seed/index.ts {{args}}

# Shared copy-on-write Rust build cache across worktrees: init, warm, link, prune, status.
[group('dev')]
cow-cache cmd="status":
    ./scripts/cow-cache.sh {{cmd}}

# Start api, web, landing and donate together.
[group('dev')]
dev domain="":
    ./scripts/launch.sh {{domain}}

# Same as `dev`, but also starts api-donate (and Stripe webhook forwarding).
[group('dev')]
dev-donate domain="":
    ./scripts/launch.sh --donate {{domain}}

# Run the CI checks for every area changed since staging. `--list` prints them; `just check web` runs one area.
[group('dev')]
check *args:
    bun scripts/check-changed.ts {{args}}

# --- text ------------------------------------------------------------------

# Write the web and Android files generated from text/ (docs/text.md).
[group('text')]
text:
    bun scripts/text.ts

# Check the strings in text/ and test the generator.
[group('text')]
text-check:
    bun scripts/text.ts --check
    bun test ./scripts/text.test.ts

# End-to-end stories on fake operating systems, with the real api and web app (TESTING.md).
[group('dev')]
e2e-fake:
    cd client && cargo build -q -p virtue-core --features testing --example fake_device
    bun test --timeout 90000 ./client/scripts/e2e-fake/stories.test.ts

# The Android app's screens on the JVM, against a real API and web app. Needs
# the Android SDK (ANDROID_HOME) and Java.
e2e-android-screens:
    cd client && cargo build -q -p virtue-android
    cd client && cargo build -q -p virtue-core --features testing --example fake_device
    bun test --timeout 600000 ./client/scripts/e2e-fake/android-screens.test.ts

# --- specs ---------------------------------------------------------------

# Check every test cites a SPEC.md section ID and uncovered sections match the allow-list.
[group('specs')]
spec-check:
    bun scripts/spec-check.ts

# Print a markdown report of spec section test coverage and untagged tests.
[group('specs')]
spec-coverage:
    bun scripts/spec-check.ts --report

# List the tests that cite each spec ID, with a command that runs just those, e.g. `just tests-for CORE-002`.
[group('specs')]
tests-for +ids:
    bun scripts/spec-check.ts --tests-for {{ids}}

# Check that every file path and relative link in the markdown docs exists.
[group('specs')]
doc-check:
    bun scripts/doc-check.ts

# --- api -----------------------------------------------------------------

# Run the API worker locally (cf dev).
[group('api')]
[working-directory: 'api']
api-dev:
    bun run dev

# Run the API test suite (vitest run).
[group('api')]
[working-directory: 'api']
api-test:
    bun run test

# Typecheck the API worker.
[group('api')]
[working-directory: 'api']
api-typecheck:
    bun run typecheck

# Format the API worker with prettier.
[group('api')]
[working-directory: 'api']
api-format:
    bun run format

# --- api-donate ------------------------------------------------------------

# Run the donations worker locally (cf dev).
[group('api-donate')]
[working-directory: 'api-donate']
api-donate-dev:
    bun run dev

# Run the donations worker test suite.
[group('api-donate')]
[working-directory: 'api-donate']
api-donate-test:
    bun run test

# Typecheck the donations worker.
[group('api-donate')]
[working-directory: 'api-donate']
api-donate-typecheck:
    bun run typecheck

# Format the donations worker with prettier.
[group('api-donate')]
[working-directory: 'api-donate']
api-donate-format:
    bun run format

# --- web -------------------------------------------------------------------

# Run the web app dev server (vite).
[group('web')]
[working-directory: 'web']
web-dev:
    bun run dev

# Build the web app for production.
[group('web')]
[working-directory: 'web']
web-build:
    bun run build

# Run the web app test suite.
[group('web')]
[working-directory: 'web']
web-test:
    bun run test

# Typecheck the web app.
[group('web')]
[working-directory: 'web']
web-typecheck:
    bun run typecheck

# Format the web app with prettier.
[group('web')]
[working-directory: 'web']
web-format:
    bun run format

# --- landing -----------------------------------------------------------

# Run the landing site dev server (astro).
[group('landing')]
[working-directory: 'landing']
landing-dev:
    bun run dev

# Build the landing site for production.
[group('landing')]
[working-directory: 'landing']
landing-build:
    bun run build

# Typecheck the landing site (astro check).
[group('landing')]
[working-directory: 'landing']
landing-typecheck:
    bun run typecheck

# Format the landing site with prettier.
[group('landing')]
[working-directory: 'landing']
landing-format:
    bun run format

# --- shared-web --------------------------------------------------------

# Format shared-web with prettier.
[group('shared-web')]
[working-directory: 'shared-web']
shared-web-format:
    bun run format

# --- core (Rust) -------------------------------------------------------

# Run the shared Rust core's test suite.
[group('core')]
[working-directory: 'client']
core-test:
    cargo test -p virtue-core

# Write each app's third party notices to client/target-notices/<platform>/ (CLIENT-038), e.g. `just notices linux`. Needs cargo-about.
[group('core')]
notices *platforms:
    bun scripts/notices.ts {{platforms}}

# Check the Rust workspace's licenses against client/deny.toml. Needs cargo-deny.
[group('core')]
[working-directory: 'client']
licenses-check:
    cargo deny --locked check licenses

# --- mutation testing ----------------------------------------------------
# Occasional runs (not per PR) that look for code the tests do not really check.
# See "Property and mutation testing" in TESTING.md. Reports: mutants.out/ (Rust),
# web/reports/mutation/ (web). All three edit source files in place (and restore them), because
# the tests read batch-format/vectors/ outside the crate. Pass extra flags, e.g. `-j 2`.

# Mutate the riskiest client/core files (client/core/.cargo/mutants.toml; edits in place, start clean).
[group('mutants')]
[working-directory: 'client']
mutants-core *args:
    cargo mutants -p virtue-core --config core/.cargo/mutants.toml --timeout 300 --in-place {{args}}

# Mutate the web crypto, batch materializer and cache sync (web/stryker.config.json; edits in place, start clean).
[group('mutants')]
[working-directory: 'web']
mutants-web *args:
    bunx stryker run {{args}}

# --- linux ---------------------------------------------------------------

# Build the Linux .deb package.
[group('linux')]
linux-build:
    ./client/linux/scripts/build-deb.sh

# Build the Linux .deb package and install it (sudo dpkg -i).
[group('linux')]
linux-install:
    ./client/linux/scripts/build-deb.sh
    sudo dpkg -i "$(ls -t client/target/debian/*.deb | head -1)"

# Run the Linux client's test suite.
[group('linux')]
[working-directory: 'client']
linux-test:
    cargo test -p virtue-linux

# --- mac -------------------------------------------------------------------

# Build the macOS app bundle (macOS only). Pass args after the recipe name, e.g. `just mac-build --arch arm64 --profile debug`.
[group('mac')]
mac-build *args:
    ./client/mac/scripts/build-app.sh {{args}}

# Build the macOS app from Linux: Rust here, Swift on the Mac. Run the script with --help for all options.
[group('mac')]
mac-remote *args:
    ./client/scripts/remote-apple-build.sh --platform mac {{args}}

# --- windows -------------------------------------------------------------

# Build the Windows MSIX package (Windows only). Run `client/windows/scripts/build-msix.ps1 -?` for all params.
[group('windows')]
windows-build profile="Debug":
    bun scripts/notices.ts windows
    pwsh ./client/windows/scripts/build-msix.ps1 -Profile {{profile}}

# Run the Windows client's test suite (Windows only).
[group('windows')]
[working-directory: 'client']
windows-test:
    cargo test --target x86_64-pc-windows-msvc -p virtue-windows

# --- android ---------------------------------------------------------------

# Build the app (+ Rust JNI core).
[group('android')]
android-build release="false":
    ./client/android/scripts/build.sh {{ if release == "true" { "--release" } else { "" } }}

# Build, install, and launch the app on the emulator.
[group('android')]
android-install release="false":
    ./client/android/scripts/install.sh {{ if release == "true" { "--release" } else { "" } }}

# Lint the debug build (closest thing Android has to a typecheck).
[group('android')]
[working-directory: 'client/android']
android-lint:
    ./gradlew --no-daemon :app:lintDebug

# Start the emulator and wait for boot.
[group('android')]
android-start headless="false":
    ./client/android/scripts/start-emulator.sh {{ if headless == "true" { "--headless" } else { "" } }}

# Stop the running emulator.
[group('android')]
android-stop:
    ./client/android/scripts/stop-emulator.sh

# Lock the emulator's screen.
[group('android')]
android-lock:
    ./client/android/scripts/lock-emulator.sh

# Show app logs.
[group('android')]
android-logs follow="false":
    ./client/android/scripts/logs.sh {{ if follow == "true" { "--follow" } else { "" } }}

# Force the emulator into Doze (deep idle).
[group('android')]
android-force-idle:
    ./client/android/scripts/force-idle.sh

# --- swift -----------------------------------------------------------------

# Format every tracked Swift file (mac, ios, shared-swift) with swift-format.
[group('swift')]
swift-format:
    ./scripts/swift-format.sh

# Check Swift formatting and lint rules without changing anything (what CI runs).
[group('swift')]
swift-format-check:
    ./scripts/swift-format.sh --check

# --- ios -------------------------------------------------------------------

# Build the iOS app (macOS + Xcode only). Run the script with --help for all options.
[group('ios')]
ios-build *args:
    ./client/ios/scripts/build-ios.sh {{args}}

# Build the iOS app from Linux: Rust here, Swift on the Mac. Run the script with --help for all options.
[group('ios')]
ios-remote *args:
    ./client/scripts/remote-apple-build.sh --platform ios {{args}}
