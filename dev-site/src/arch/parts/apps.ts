// The platform apps around the core: client/linux, mac, windows, android and ios.
import type { Node } from '../types';
import { arrows, node } from './make';

const P = 'device/apps';
const linux = 'client/linux/src';
const mac = 'client/mac';
const win = 'client/windows';
const droid = 'client/android';
const droidKt = `${droid}/app/src/main/java/org/virtueinitiative/virtue`;
const droidRs = `${droid}/rust/src/lib.rs`;
const ios = 'client/ios';
const iosRs = `${ios}/rust/src/lib.rs`;
const safari = `${ios}/app/SafariWebExtension`;
const platform = 'client/core/src/platform.rs';
const text = 'client/text-detection/src';

const hooks = node(
  'hooks',
  'Platform hooks',
  'What an app must give the core.',
  [1, 1],
  'A short list of functions each platform fills in: take a screenshot, say whether the screen is locked, and read a few clocks. A trait is Rust’s name for such a list. Supporting a new platform starts here.',
  [platform],
  {
    specs: ['CLIENT-018'],
    children: [
      node(
        'take-screenshot',
        'ScreenshotHooks',
        'take_screenshot, and is the screen locked?',
        [0, 0],
        'The trait the core calls when it wants a screenshot. Each platform has its own implementation.',
        [
          [platform, 'pub trait ScreenshotHooks'],
          [`${linux}/capture.rs`, 'impl ScreenshotHooks for LinuxPlatformHooks'],
        ],
        { specs: ['CORE-003'] },
      ),
      node(
        'lifecycle-hooks',
        'LifecycleHooks',
        'Clocks, sign-ins and sign-outs.',
        [1, 0],
        'The signals the tamper checks need. iOS has none of them, so it turns the late wakeup check off.',
        [[platform, 'pub trait LifecycleHooks']],
        { specs: ['CLIENT-018', 'CORE-002'] },
      ),
    ],
  },
);

const recognize = node(
  'text',
  'Text recognition',
  'Finds text on the screen, on the device.',
  [2, 1],
  'A small Rust crate that gives every platform the same interface to text recognition, so the core knows what to black out. Nothing is sent anywhere to do it.',
  [`${text}/lib.rs`],
  {
    specs: ['CLIENT-019'],
    children: [
      node(
        'detect',
        'detect',
        'Returns a box around each piece of text.',
        [0, 0],
        'There is one version for each platform, with the same name and the same result. macOS and iOS share one.',
        [
          [`${text}/linux.rs`, 'pub fn detect'],
          [`${text}/apple.rs`, 'pub fn detect'],
          [`${text}/android.rs`, 'pub fn detect'],
        ],
        { specs: ['CLIENT-019'] },
      ),
    ],
  },
);

const linuxApp = node(
  'linux',
  'Linux',
  'A command, a background service and a tray icon.',
  [0, 0],
  [
    'Written in Rust. One program, `virtue`, does everything. `virtue daemon` runs as a systemd user service and holds the monitoring loop and the tray icon. The other commands talk to it over a local socket.',
    'A daemon is a program that runs in the background. systemd is the part of Linux that starts it and keeps it running.',
  ],
  [`${linux}/main.rs`],
  {
    specs: ['CLIENT-020', 'CLIENT-021', 'CLIENT-022', 'CLIENT-023'],
    docs: [{ label: 'Linux design', file: 'client/linux/DESIGN.md' }],
    children: [
      node(
        'command',
        'The virtue command',
        'Reads the command line and acts on it.',
        [0, 0],
        'The entry point. It works out which command was typed, such as login, status or daemon, and runs it.',
        [[`${linux}/main.rs`, 'async fn run(']],
        { specs: ['CLIENT-020'] },
      ),
      node(
        'request',
        'request',
        'How a command reaches the core.',
        [1, 0],
        'Sends one request to the daemon over its socket. When the daemon is not running, it answers from the saved state file instead.',
        [[`${linux}/config.rs`, 'pub fn request(']],
        { specs: ['CLIENT-015'] },
      ),
      node(
        'run-daemon',
        'run_daemon',
        'Builds the core and runs its loop.',
        [2, 0],
        'Starts the tray icon, builds the core with the Linux hooks, opens the socket and runs the loop on its own thread. A stop signal from the system asks the loop to finish.',
        [[`${linux}/daemon.rs`, 'pub async fn run_daemon(']],
        { specs: ['CLIENT-022'] },
      ),
      node(
        'capture',
        'capture_screen',
        'Takes the screenshot.',
        [2, 1],
        'Linux has two display systems. On Wayland it runs the `grim` tool. On X11 it runs `import`, and `maim` if that fails.',
        [
          [`${linux}/capture.rs`, 'pub fn capture_screen('],
          [`${linux}/capture.rs`, 'fn capture_x11('],
        ],
      ),
      node(
        'tray',
        'start_daemon_tray',
        'The icon in the panel.',
        [3, 0],
        'Runs the tray icon on its own thread. A desktop with no place for tray icons does not stop monitoring.',
        [[`${linux}/tray.rs`, 'pub fn start_daemon_tray(']],
        { specs: ['CLIENT-021'] },
      ),
    ],
    edges: arrows(`${P}/linux`, [
      ['command', 'request', 'asks'],
      ['request', 'run-daemon', 'socket'],
      ['run-daemon', 'capture', 'on schedule'],
      ['run-daemon', 'tray', 'starts'],
    ]),
  },
);

const macApp = node(
  'macos',
  'macOS',
  'A menu bar app and a background daemon.',
  [1, 0],
  [
    'The window and menu bar item are written in SwiftUI. The monitoring loop runs in a second program, the daemon, which macOS keeps running as a LaunchAgent. The two talk through one request function.',
  ],
  [`${mac}/app/Sources/VirtueMacApp.swift`],
  {
    specs: ['CLIENT-024', 'CLIENT-025', 'CLIENT-026'],
    docs: [{ label: 'macOS design', file: 'client/mac/DESIGN.md' }],
    children: [
      node(
        'poll',
        'pollTick',
        'The app asks how things are going.',
        [0, 0],
        'Every 2 seconds the app reads the status, so the window and the menu bar stay current. It also checks the Screen Recording permission, less often while the window is closed.',
        [[`${mac}/app/Sources/MonitoringCoordinator.swift`, 'private func pollTick(']],
        { specs: ['CLIENT-025'] },
      ),
      node(
        'bridge',
        'NativeBridge.request',
        'Swift calls into Rust.',
        [1, 0],
        'The one Swift function that sends a request to the Rust library and decodes the reply.',
        [[`${mac}/app/Sources/NativeBridge.swift`, 'static func request(']],
        { specs: ['CLIENT-015'] },
      ),
      node(
        'native',
        'virtue_mac_native_request',
        'The Rust side of that call.',
        [2, 0],
        'Passes the request to the daemon over its socket. When the daemon is not running, it answers from the saved state.',
        [[`${mac}/rust/src/lib.rs`, 'pub extern "C" fn virtue_mac_native_request(']],
        { specs: ['CLIENT-015', 'CORE-030'] },
      ),
      node(
        'agent',
        'ensure_agent_running',
        'Keeps the daemon running.',
        [1, 1],
        'Writes the LaunchAgent file and asks `launchctl`, the macOS tool for background programs, to load and start it.',
        [[`${mac}/src/launch_agent.rs`, 'pub fn ensure_agent_running(']],
        { specs: ['CLIENT-024'] },
      ),
      node(
        'run-daemon',
        'run_daemon_service_loop',
        'The daemon and its loop.',
        [2, 1],
        'Builds the core with the macOS hooks, opens the socket and runs the loop. When the Mac wakes from sleep it sends the waiting batch right away.',
        [[`${mac}/src/daemon.rs`, 'async fn run_daemon_service_loop(']],
      ),
      node(
        'capture',
        'capture_all_displays',
        'Takes the screenshot.',
        [3, 1],
        'Runs the `screencapture` tool, which writes one image for each display, and joins the images into one.',
        [[`${mac}/src/capture.rs`, 'fn capture_all_displays(']],
        { specs: ['CLIENT-018'] },
      ),
    ],
    edges: arrows(`${P}/macos`, [
      ['poll', 'bridge', 'status'],
      ['bridge', 'native', 'request'],
      ['native', 'run-daemon', 'socket'],
      ['agent', 'run-daemon', 'starts'],
      ['run-daemon', 'capture', 'on schedule'],
    ]),
  },
);

const windowsApp = node(
  'windows',
  'Windows',
  'One program that lives in the tray.',
  [2, 0],
  [
    'The app is written in C# with WinUI. It loads the Rust library into its own process, and the monitoring loop runs there on a background thread.',
    'A Windows scheduled task, the watchdog, checks every minute and starts the app again if it is not running.',
  ],
  [`${win}/Virtue.WindowsApp/App.xaml.cs`],
  {
    specs: ['CLIENT-027', 'CLIENT-028', 'CLIENT-029'],
    docs: [{ label: 'Windows design', file: 'client/windows/DESIGN.md' }],
    children: [
      node(
        'launch',
        'OnLaunched',
        'Where the app starts.',
        [0, 0],
        'Makes sure only one copy runs, sets up the tray icon and the core, registers the watchdog and starts checking the Microsoft Store for updates.',
        [[`${win}/Virtue.WindowsApp/App.xaml.cs`, 'protected override async void OnLaunched(']],
        { specs: ['CLIENT-027', 'CLIENT-029'] },
      ),
      node(
        'watchdog',
        'Register watchdog',
        'Brings the app back if it stops.',
        [0, 1],
        'Creates the scheduled task. The task expires after a day unless the running app registers it again, so nothing is left behind after an uninstall.',
        [
          [
            `${win}/Virtue.WindowsApp.Core/Interop/RestartWatchdog.cs`,
            'public static string Register(',
          ],
        ],
        { specs: ['CLIENT-028', 'CLIENT-014'] },
      ),
      node(
        'bridge',
        'virtue_windows_request',
        'C# calls into Rust.',
        [1, 0],
        'The one function through which the app sends requests to the core, as JSON text.',
        [[`${win}/src/ffi.rs`, 'pub extern "C" fn virtue_windows_request(']],
        { specs: ['CLIENT-015', 'CORE-030'] },
      ),
      node(
        'start',
        'start_monitoring',
        'Builds the core and starts its thread.',
        [2, 0],
        'Creates the core with the Windows hooks and runs its loop on a new thread. It does nothing if the loop is already running.',
        [[`${win}/src/resident_monitor.rs`, 'pub fn start_monitoring(']],
      ),
      node(
        'capture',
        'capture_screen_png',
        'Takes the screenshot.',
        [3, 0],
        'Copies the whole desktop, across every monitor, using GDI, the Windows drawing library.',
        [[`${win}/src/capture.rs`, 'pub fn capture_screen_png(']],
        { specs: ['CLIENT-018'] },
      ),
    ],
    edges: arrows(`${P}/windows`, [
      ['launch', 'bridge', 'requests'],
      ['launch', 'watchdog', 'registers'],
      ['launch', 'start', 'starts'],
      ['start', 'capture', 'on schedule'],
    ]),
  },
);

const androidApp = node(
  'android',
  'Android',
  'Captures through an accessibility service.',
  [0, 2],
  [
    'Written in Kotlin, with the core loaded as a Rust library. Everything runs in one process.',
    'An accessibility service is an Android feature that a person turns on in settings. It gives the app permission to take screenshots, and it is also where the monitoring loop runs.',
  ],
  [`${droidKt}/VirtueAccessibilityService.kt`],
  {
    specs: ['CLIENT-030', 'CLIENT-037', 'CLIENT-041'],
    docs: [{ label: 'Android design', file: 'client/android/DESIGN.md' }],
    children: [
      node(
        'connected',
        'onServiceConnected',
        'Android turned the service on.',
        [0, 0],
        'Sets up the core, shows the monitoring notification to a signed in person and starts the loop.',
        [[`${droidKt}/VirtueAccessibilityService.kt`, 'override fun onServiceConnected(']],
        { specs: ['CLIENT-030'] },
      ),
      node(
        'loop',
        'nativeRunDaemonLoop',
        'Runs the core loop.',
        [1, 0],
        'The Rust side of the call. It refuses to run two loops at once, and waits for an old loop to finish before starting a new one.',
        [[droidRs, 'Java_org_virtueinitiative_virtue_NativeBridge_nativeRunDaemonLoop<']],
      ),
      node(
        'capture',
        'captureOnce',
        'Takes the screenshot.',
        [2, 0],
        'Asks Android for a screenshot and notices when an app has blocked it, so the block can be reported instead of a black picture.',
        [[`${droidKt}/VirtueAccessibilityService.kt`, 'private fun captureOnce(']],
        { specs: ['CLIENT-041'] },
      ),
      node(
        'bridge',
        'nativeRequest',
        'How the screens reach the core.',
        [1, 1],
        'Takes a request as JSON, hands it to the core and returns the reply. Signing in and reading the status both come through here.',
        [[droidRs, 'Java_org_virtueinitiative_virtue_NativeBridge_nativeRequest<']],
        { specs: ['CLIENT-015', 'CORE-030'] },
      ),
      node(
        'keep-alive',
        'KeepAliveWorker',
        'Brings the app back after Android stops it.',
        [0, 1],
        'Runs about every 15 minutes. For a signed in person it starts the foreground service again, which keeps the process alive. `BootReceiver` does the same after a restart.',
        [
          [`${droidKt}/KeepAliveWorker.kt`, 'class KeepAliveWorker('],
          [`${droidKt}/BootReceiver.kt`, 'class BootReceiver'],
        ],
        { specs: ['CLIENT-030'] },
      ),
    ],
    edges: arrows(`${P}/android`, [
      ['connected', 'loop', 'starts'],
      ['loop', 'capture', 'on schedule'],
      ['bridge', 'loop', 'requests'],
    ]),
  },
);

const iosApp = node(
  'ios',
  'iOS',
  'Watches Safari through an extension.',
  [1, 2],
  [
    'iOS does not let an app capture other apps unattended, so Virtue monitors Safari only. A Safari extension captures the visible page, and the core runs inside that extension.',
    'Nothing runs a loop here. Each message from the extension gives the core one pass.',
  ],
  [`${safari}/SafariWebExtensionHandler.swift`],
  {
    specs: ['CLIENT-032', 'CORE-015'],
    docs: [{ label: 'iOS design', file: 'client/ios/DESIGN.md' }],
    children: [
      node(
        'content',
        'startTickLoop',
        'A script on each page asks for captures.',
        [0, 0],
        'While a page is visible, it sends a short message every 1.2 seconds.',
        [[`${safari}/Resources/content.js`, 'function startTickLoop(']],
      ),
      node(
        'background',
        'captureAndSend',
        'Captures the visible tab.',
        [1, 0],
        'Takes a picture of the visible tab and sends it to the Swift side of the extension.',
        [[`${safari}/Resources/background.js`, 'async function captureAndSend(']],
        { specs: ['CLIENT-032'] },
      ),
      node(
        'handler',
        'handleRequest',
        'The native side of the extension.',
        [2, 0],
        'Keeps the newest picture and records what Safari reported. A new picture, or a check in with no picture, also lets the core run. While monitoring is paused it drops the picture.',
        [[`${safari}/SafariWebExtensionHandler.swift`, 'private func handleRequest(']],
      ),
      node(
        'tick',
        'virtue_ios_native_tick_once',
        'One pass of the core.',
        [3, 0],
        'Runs one pass and returns. The core takes its screenshot from the newest picture when one is due.',
        [[iosRs, 'pub extern "C" fn virtue_ios_native_tick_once(']],
        { specs: ['CORE-015'] },
      ),
      node(
        'app-request',
        'virtue_ios_native_request',
        'How the app reaches the core.',
        [2, 1],
        'The app and the extension are two processes. The app sends requests here, and reads the status from the state file the extension saved.',
        [[iosRs, 'pub extern "C" fn virtue_ios_native_request(']],
        { specs: ['CLIENT-015'] },
      ),
    ],
    edges: arrows(`${P}/ios`, [
      ['content', 'background', 'message'],
      ['background', 'handler', 'picture'],
      ['handler', 'tick', 'runs'],
    ]),
  },
);

const builds = node(
  'builds',
  'Builds and versions',
  'Which server a build uses, and its number.',
  [0, 1],
  'Every app shares one version. The branch decides the rest: a build from main is a stable release, and any other build is a dev build that uses the staging server.',
  ['client/version.properties', 'client/scripts/version.sh', 'client/core/build.rs'],
  {
    docs: [{ label: 'Releasing', file: 'docs/releasing.md' }],
    why: {
      text: 'These values used to be in a file that anyone could edit, which was an easy way around monitoring. Now they are fixed when the app is built.',
      decision: '0003-compile-time-client-config',
    },
    children: [
      node(
        'channel',
        'virtue_release_channel',
        'Stable or dev, from the branch.',
        [0, 0],
        'Answers stable on main and dev everywhere else. A setting can override it.',
        [['client/scripts/version.sh', 'virtue_release_channel() {']],
        { docs: [{ label: 'What each branch does', file: 'docs/releasing.md' }] },
      ),
      node(
        'server-url',
        'default_api_base_url',
        'Writes the server address into the app.',
        [1, 0],
        'Runs while the core is being compiled, so the address is part of the program.',
        [['client/core/build.rs', 'fn default_api_base_url(']],
        { specs: ['CORE-024'] },
      ),
      node(
        'version-code',
        'virtue_android_build_version_code',
        'The number Android orders builds by.',
        [1, 1],
        'A release gets a round thousand. Dev builds count up in between, so they can be tested on Google Play without using up the number of the release.',
        [['client/scripts/version.sh', 'virtue_android_build_version_code() {']],
        { docs: [{ label: 'Versions', file: 'docs/releasing.md' }] },
      ),
    ],
    edges: arrows(`${P}/builds`, [
      ['channel', 'server-url', 'decides'],
      ['channel', 'version-code', 'decides'],
    ]),
  },
);

export const appsNode: Node = node(
  'apps',
  'Client apps',
  'Linux, macOS, Windows, Android and iOS.',
  [0, 0],
  'Each platform has its own app, written in what suits it: Rust on Linux, Swift on macOS and iOS, C# on Windows and Kotlin on Android. An app draws the window, asks for permissions and takes the raw screenshot. Then it hands over to the core.',
  ['client/linux/src/main.rs'],
  {
    specs: ['CLIENT-001', 'CLIENT-018'],
    docs: [
      { label: 'Client spec', file: 'client/SPEC.md' },
      { label: 'Client README', file: 'client/README.md' },
    ],
    children: [hooks, linuxApp, macApp, windowsApp, androidApp, iosApp, recognize, builds],
    edges: arrows(P, [
      ['linux', 'hooks', 'fills in'],
      ['macos', 'hooks', 'fills in'],
      ['windows', 'hooks', 'fills in'],
      ['android', 'hooks', 'fills in'],
      ['ios', 'hooks', 'fills in'],
    ]),
  },
);
