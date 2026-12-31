import SafariServices
import SwiftUI
import UIKit
import VirtueKit

/// The five setup steps. Each turns done from what the Safari extension
/// reports (`SafariSetupState`), so "signed in" is never mistaken for
/// "finished". The website's iOS install instructions
/// (landing/src/content/download-instructions/ios.md) show the same steps and
/// screenshots, so keep the two in step.
enum SetupStep: Int, CaseIterable, Identifiable {
    // Same order as the switches appear on the Settings page.
    case signIn, turnOnExtension, allowPrivate, allowAllWebsites, tryIt
    var id: Int { rawValue }

    var title: String {
        switch self {
        case .signIn: return VText.t("apple.ios.step_sign_in")
        case .turnOnExtension: return VText.t("apple.ios.step_turn_on")
        case .allowAllWebsites: return VText.t("apple.ios.step_all_websites")
        case .allowPrivate: return VText.t("apple.ios.step_private")
        case .tryIt: return VText.t("apple.ios.step_try")
        }
    }
}

/// Which steps are done, derived from the coordinator's facts.
struct SetupProgress {
    let setup: SafariSetupState
    let loggedIn: Bool

    /// `true` done, `false` not done, `nil` when Virtue can't tell.
    func isDone(_ step: SetupStep) -> Bool? {
        switch step {
        case .signIn: return loggedIn
        case .turnOnExtension: return setup.extensionTurnedOn
        // Safari does not always let the extension check this. Without an
        // answer, a captured page proves it; otherwise Virtue can't tell.
        case .allowAllWebsites: return setup.allSitesGranted ?? (setup.hasCaptured ? true : nil)
        case .allowPrivate: return setup.extensionTurnedOn ? setup.privateAllowed : false
        // Any message from the extension, the check page's "on" report
        // included, shows it works. A captured page is not required.
        case .tryIt: return setup.extensionTurnedOn
        }
    }

    var current: SetupStep? {
        SetupStep.allCases.first { isDone($0) == false }
    }

    var isComplete: Bool { current == nil }

    func statusLine(_ step: SetupStep) -> String? {
        let done = isDone(step)
        switch (step, done) {
        case (.turnOnExtension, false) where setup.reportedOff:
            return setup.reportedOffAt.map {
                VText.t("apple.ios.reported_off", ["time": relativeTime($0)])
            }
        case (.turnOnExtension, true):
            return setup.lastMessageAt.map {
                VText.t("apple.ios.last_heard", ["time": relativeTime($0)])
            }
        case (.tryIt, true):
            if let frame = setup.lastFrameAt {
                return VText.t("apple.ios.last_page_seen", ["time": relativeTime(frame)])
            }
            return setup.lastMessageAt.map {
                VText.t("apple.ios.last_heard", ["time": relativeTime($0)])
            }
        case (.allowPrivate, nil):
            return VText.t("apple.ios.cant_check")
        case (.allowAllWebsites, false) where setup.allSitesGranted == false:
            return VText.t("apple.ios.reports_not_allowed")
        case (.allowPrivate, false) where setup.privateAllowed == false:
            return VText.t("apple.ios.reports_off")
        default:
            return nil
        }
    }
}

/// The Setup Steps screen: all five steps as an accordion. The first
/// unfinished step starts expanded.
struct SafariSetupGuide: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    @State private var expandedStep: SetupStep?

    private var progress: SetupProgress {
        SetupProgress(setup: coordinator.safariSetup, loggedIn: coordinator.loggedIn)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(
                    progress.isComplete
                        ? VText.t("apple.ios.every_step_done")
                        : VText.t("apple.ios.only_after_extension")
                )
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.textMuted)
                .fixedSize(horizontal: false, vertical: true)

                Card(cornerRadius: VirtueRadius.cardLarge) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(SetupStep.allCases) { step in
                            stepRow(step)
                            if step != SetupStep.allCases.last {
                                Divider().overlay(VirtueBrand.border)
                            }
                        }
                    }
                }

                Link(
                    VText.t("apple.ios.see_steps_on_website"),
                    destination: URL(string: "https://virtueinitiative.org/download#ios")!
                )
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.link)
            }
            .padding(20)
        }
        .background(VirtueBrand.bg)
        .navigationTitle(VText.t("apple.ios.setup_steps"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func stepRow(_ step: SetupStep) -> some View {
        let done = progress.isDone(step)
        let current = progress.current
        let expanded = (expandedStep ?? current) == step
        return VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) {
                    expandedStep = expanded ? nil : step
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    StepBadge(number: step.rawValue + 1, done: done, current: step == current)
                    VStack(alignment: .leading, spacing: 2) {
                        // CLIENT-039: the arrow follows the label, in its color.
                        HStack(spacing: 6) {
                            Text(step.title)
                                .font(.body.weight(step == current ? .semibold : .regular))
                                .multilineTextAlignment(.leading)
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                        .foregroundStyle(VirtueBrand.text)
                        if let status = progress.statusLine(step) {
                            Text(status)
                                .font(.footnote)
                                .foregroundStyle(VirtueBrand.textMuted)
                                .multilineTextAlignment(.leading)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(
                expanded ? VText.t("apple.ios.expanded") : VText.t("apple.ios.collapsed")
            )
            .accessibilityHint(
                expanded ? VText.t("apple.ios.collapses_step") : VText.t("apple.ios.expands_step"))

            if expanded {
                SetupStepDetails(step: step, coordinator: coordinator)
                    .padding(.leading, 34)
            }
        }
        .padding(.vertical, 10)
    }
}

/// The Home focus area while setup is unfinished or a permission is missing:
/// one step at a time, with Back and Next.
struct SetupWizard: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    /// Each step is long enough to scroll, and Back and Next sit below it, so
    /// Home scrolls back up to the start of the new step.
    let onStepChange: () -> Void
    /// `nil` follows the first unfinished step, so the card moves on by
    /// itself when Virtue sees a step get done.
    @State private var selected: SetupStep?

    private var progress: SetupProgress {
        SetupProgress(setup: coordinator.safariSetup, loggedIn: coordinator.loggedIn)
    }

    // The wizard only shows while signed in, so Back stops at step 2.
    private var step: SetupStep { selected ?? progress.current ?? .tryIt }
    private var needsPermission: Bool { coordinator.monitoringState == .needsPermission }

    var body: some View {
        content
            // Follow the first unfinished step again whenever it changes.
            .onChange(of: progress.current) { _ in selected = nil }
            .onChange(of: step) { _ in onStepChange() }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 14) {
                StatusRing(
                    kind: needsPermission ? .bad : .warn,
                    size: 48,
                    border: 4,
                    label: needsPermission ? "!" : "\(step.rawValue + 1)"
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text(
                        needsPermission
                            ? VText.t("apple.ios.safari_permission_needed")
                            : VText.t("apple.ios.setup_not_finished")
                    )
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(VirtueBrand.text)
                    .accessibilityAddTraits(.isHeader)
                    Text(
                        VText.t(
                            "apple.ios.step_of",
                            ["number": step.rawValue + 1, "total": SetupStep.allCases.count])
                    )
                    .font(.subheadline)
                    .foregroundStyle(VirtueBrand.textMuted)
                }
            }

            HStack(spacing: 6) {
                ForEach(SetupStep.allCases) { s in
                    Capsule()
                        .fill(segmentColor(s))
                        .frame(height: 5)
                }
            }
            .accessibilityHidden(true)

            Card(cornerRadius: VirtueRadius.cardLarge) {
                VStack(alignment: .leading, spacing: 12) {
                    Text(step.title)
                        .font(.headline)
                        .foregroundStyle(VirtueBrand.text)
                    if let status = progress.statusLine(step) {
                        Text(status)
                            .font(.footnote)
                            .foregroundStyle(VirtueBrand.textMuted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    SetupStepDetails(step: step, coordinator: coordinator)
                }
            }

            HStack(spacing: 10) {
                Button(VText.t("apple.ios.back")) { move(-1) }
                    .buttonStyle(IOSButtonStyle(fullWidth: true))
                    .disabled(step == .turnOnExtension)
                Button(VText.t("apple.ios.next")) { move(1) }
                    .buttonStyle(IOSButtonStyle(prominent: true, fullWidth: true))
                    .disabled(step == SetupStep.allCases.last)
            }
        }
    }

    private func segmentColor(_ s: SetupStep) -> Color {
        if progress.isDone(s) == true { return VirtueBrand.good }
        if s == step { return VirtueBrand.accent }
        return VirtueBrand.border
    }

    private func move(_ delta: Int) {
        guard let next = SetupStep(rawValue: step.rawValue + delta) else { return }
        withAnimation(.easeInOut(duration: 0.15)) {
            selected = next
        }
    }
}

/// A step's instructions, images and buttons.
struct SetupStepDetails: View {
    let step: SetupStep
    @ObservedObject var coordinator: MonitoringCoordinator
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch step {
            case .signIn:
                Instruction(
                    VText.t("apple.ios.step_enter_credentials"))
            case .turnOnExtension:
                Instruction(openSettingsText)
                openSettingsButton
                if !hasDirectExtensionLink {
                    if #available(iOS 18.0, *) {
                        StepImage("ios_setup_apps_safari")
                    }
                    Instruction(
                        VText.t("apple.ios.step_tap_extensions"), image: "ios_setup_extensions")
                    Instruction(
                        VText.t("apple.ios.step_tap_capture"), image: "ios_setup_extension_list")
                } else {
                    Instruction(VText.t("apple.ios.step_tap_capture_if_list"))
                }
                Instruction(
                    VText.t("apple.ios.step_allow_extension"), image: "ios_setup_allow_extension")
                Instruction(VText.t("apple.ios.step_seen_next_time"))
                ScreenTimeNote()
            case .allowAllWebsites:
                Instruction(reopenText)
                openSettingsButton
                Instruction(
                    VText.t("apple.ios.step_tap_all_websites"), image: "ios_setup_all_websites")
                Instruction(
                    VText.t("apple.ios.step_tap_allow"), image: "ios_setup_all_websites_allow")
            case .allowPrivate:
                Instruction(reopenText)
                openSettingsButton
                Instruction(
                    VText.t("apple.ios.step_allow_private"), image: "ios_setup_allow_private")
            case .tryIt:
                Instruction(
                    VText.t("apple.ios.step_close_safari")
                )
                Instruction(
                    VText.t("apple.ios.step_tap_check")
                )
                Instruction(
                    VText.t("apple.ios.step_come_back")
                )
                ExtensionCheckButton(coordinator: coordinator, style: .prominent)
            }
        }
    }

    /// `openSettingsURLString` opens Settings, but where it lands depends on the
    /// iOS version: Virtue's own page on some, the Apps list on others (iOS 18.6
    /// showed the Apps list). iOS has no public URL for the Safari or extension
    /// settings (`App-prefs:` is private API and fails App Review), so the text
    /// has to be right wherever Settings opens.
    private var openSettingsText: String {
        if hasDirectExtensionLink {
            return VText.t("apple.ios.open_settings_direct")
        }
        if #available(iOS 18.0, *) {
            return
                VText.t("apple.ios.open_settings_apps")
        }
        return
            VText.t("apple.ios.open_settings_scroll")
    }

    private var reopenText: String {
        hasDirectExtensionLink
            ? VText.t("apple.ios.reopen_direct")
            : VText.t("apple.ios.reopen_path", ["path": extensionPath])
    }

    /// iOS 26.2 added a link straight to an extension's settings. It was
    /// not available to test, so `openSettings` falls back to the app's
    /// own Settings page if it throws.
    private var hasDirectExtensionLink: Bool {
        #if compiler(>=6.2.3)
            if #available(iOS 26.2, *) { return true }
        #endif
        return false
    }

    private var extensionPath: String {
        if #available(iOS 18.0, *) {
            return VText.t("apple.ios.extension_path_apps")
        }
        return VText.t("apple.ios.extension_path")
    }

    private var openSettingsButton: some View {
        Button(VText.t("apple.ios.open_settings")) {
            Task { await openSettings() }
        }
        .buttonStyle(IOSButtonStyle(prominent: true))
    }

    private func openSettings() async {
        #if compiler(>=6.2.3)
            if #available(iOS 26.2, *), let appID = Bundle.main.bundleIdentifier {
                do {
                    // The extension's bundle id is the app's plus ".broadcast"
                    // (project.yml).
                    try await SFSafariSettings.openExtensionsSettings(forIdentifiers: [
                        "\(appID).broadcast"
                    ])
                    return
                } catch {}
            }
        #endif
        // Before iOS 26.2 there is no public link to Safari's extension
        // settings; this gets the user to the app list that holds Safari.
        if let url = URL(string: UIApplication.openSettingsURLString) {
            openURL(url)
        }
    }
}

enum VirtueSetupLinks {
    /// Any page would do for the app's check. The extension also fills in
    /// this one (content.js), so it shows the result inside Safari too.
    static let checkPage = URL(string: "https://virtueinitiative.org/check-extension")!
}

/// Opens the check page in Safari and shows what Virtue heard once the user
/// comes back. See `MonitoringCoordinator.startExtensionCheck`.
struct ExtensionCheckButton: View {
    enum Style { case prominent, link }

    @ObservedObject var coordinator: MonitoringCoordinator
    var style: Style = .prominent
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(alignment: style == .link ? .center : .leading, spacing: 8) {
            Button(VText.t("apple.ios.check_extension")) {
                openURL(coordinator.startExtensionCheck())
            }
            .modifier(CheckButtonStyle(style: style))

            if let result {
                Label(result.text, systemImage: result.icon)
                    .font(.footnote)
                    .foregroundStyle(result.passed ? VirtueBrand.accent : VirtueBrand.textMuted)
                    .multilineTextAlignment(style == .link ? .center : .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private struct CheckButtonStyle: ViewModifier {
        let style: Style

        func body(content: Content) -> some View {
            switch style {
            case .prominent:
                content.buttonStyle(IOSButtonStyle(prominent: true))
            case .link:
                content
                    .font(.subheadline)
                    .foregroundStyle(VirtueBrand.link)
                    .frame(minHeight: 44)
            }
        }
    }

    private var result: (text: String, icon: String, passed: Bool)? {
        switch coordinator.extensionCheck {
        case .waiting(_, true):
            return (
                VText.t("apple.ios.check_no_answer"),
                "hourglass", false
            )
        case .passed:
            return (VText.t("apple.ios.check_on"), "checkmark.circle.fill", true)
        case .failed:
            return (
                VText.t("apple.ios.check_off"),
                "exclamationmark.triangle", false
            )
        case .waiting(_, false), nil:
            return nil
        }
    }
}

private struct StepBadge: View {
    let number: Int
    let done: Bool?
    var current = false

    var body: some View {
        ZStack {
            if done == true {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(VirtueBrand.good)
            } else {
                Circle()
                    .stroke(
                        current
                            ? VirtueBrand.accent
                            : (done == nil ? VirtueBrand.ochre : VirtueBrand.border),
                        lineWidth: current ? 2 : 1.5
                    )
                    .frame(width: 22, height: 22)
                Text("\(number)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(VirtueBrand.text)
            }
        }
        .frame(width: 24, height: 24)
        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 5 }
        .accessibilityLabel(
            done == true
                ? VText.t("apple.ios.step_done_label", ["number": number])
                : VText.t("apple.ios.step_label", ["number": number]))
    }
}

private struct Instruction: View {
    let text: String
    let image: String?

    init(_ text: String, image: String? = nil) {
        self.text = text
        self.image = image
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.text)
                .fixedSize(horizontal: false, vertical: true)
            if let image {
                StepImage(image)
            }
        }
    }
}

/// A cropped Settings screenshot with the thing to tap outlined. Made on an
/// iOS 18 simulator; the same images are on the website's install page.
private struct StepImage: View {
    let name: String

    init(_ name: String) {
        self.name = name
    }

    var body: some View {
        if let uiImage = UIImage(named: name) {
            Image(uiImage: uiImage)
                .resizable()
                .scaledToFit()
                .frame(maxWidth: 260, alignment: .leading)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .stroke(VirtueBrand.border, lineWidth: 1)
                )
                .accessibilityHidden(true)
        }
    }
}

private struct ScreenTimeNote: View {
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "hourglass")
                .foregroundStyle(VirtueBrand.ochre)
            Text(
                VText.t("apple.ios.screen_time_note")
            )
            .font(.footnote)
            .foregroundStyle(VirtueBrand.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .background(VirtueBrand.bgSubtle)
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}
