import SwiftUI
import UIKit
import VirtueKit

@main
struct VirtueIOSApp: App {
    @StateObject private var coordinator = MonitoringCoordinator()
    @StateObject private var ageAssurance = AgeAssurance()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if ageAssurance.gate == .allowed {
                    ContentView(coordinator: coordinator)
                } else {
                    AgeGateView(ageAssurance: ageAssurance)
                }
            }
            .onOpenURL { coordinator.handleOpenURL($0) }
            .tint(VirtueBrand.accent)
            .preferredColorScheme(.light)
            .task { await ageAssurance.check() }
            .onChange(of: scenePhase) { phase in
                if phase == .active && ageAssurance.gate != .allowed
                    && ageAssurance.gate != .checking
                {
                    Task { await ageAssurance.check() }
                }
            }
            .onChange(of: ageAssurance.gate) { gate in
                // The Terms of Use don't allow this account, so stop monitoring
                // as well as hiding the app.
                if gate == .underMinimumAge && coordinator.loggedIn {
                    coordinator.logout()
                }
            }
        }
    }
}

/// Home is the root. The menu and every screen under it are pushed.
enum Route: Hashable {
    case menu, setupSteps, statusDetails, whatVirtueMonitors, reportIssue, licenses
}

struct ContentView: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    @State private var path: [Route] = []
    @State private var showPauseConfirmation = false
    @State private var showLogoutConfirmation = false
    @State private var showReportSent = false

    var body: some View {
        NavigationStack(path: $path) {
            HomeView(coordinator: coordinator, onPause: { showPauseConfirmation = true })
                .navigationTitle(VText.t("apple.ios.home"))
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: Route.self) { route in
                    switch route {
                    case .menu:
                        MenuView(
                            coordinator: coordinator, onSignOut: { showLogoutConfirmation = true })
                    case .setupSteps:
                        SafariSetupGuide(coordinator: coordinator)
                    case .statusDetails:
                        StatusDetailsView(coordinator: coordinator)
                    case .whatVirtueMonitors:
                        WhatVirtueMonitorsView()
                    case .reportIssue:
                        ReportBugSheet(coordinator: coordinator) {
                            showReportSent = true
                        }
                    case .licenses:
                        LicensesView()
                    }
                }
        }
        // Pop back to Home only once sign-out has finished, so Home never
        // shows a stale active state with working buttons while it runs.
        .onChange(of: coordinator.loggedIn) { loggedIn in
            if !loggedIn { path = [] }
        }
        .alert(VText.t("apple.ios.report_sent"), isPresented: $showReportSent) {
            Button(VText.t("apple.ios.ok")) {}
        } message: {
            Text(VText.t("apple.ios.report_sent_thanks"))
        }
        .alert(VText.t("apple.ios.pause_confirm_title"), isPresented: $showPauseConfirmation) {
            Button(VText.t("apple.ios.cancel"), role: .cancel) {}
            Button(VText.t("apple.ios.pause_monitoring"), role: .destructive) {
                Haptics.tap()
                coordinator.toggleMonitoring()
            }
        } message: {
            Text(VText.t("apple.ios.pause_confirm_message"))
        }
        .alert(VText.t("apple.ios.sign_out_confirm_title"), isPresented: $showLogoutConfirmation) {
            Button(VText.t("apple.ios.cancel"), role: .cancel) {}
            Button(VText.t("apple.ios.sign_out"), role: .destructive) {
                coordinator.logout()
            }
        } message: {
            Text(
                VText.t("apple.ios.sign_out_confirm_message")
            )
        }
    }
}

enum Haptics {
    static func tap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
}

// MARK: - Home

private struct HomeView: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    let onPause: () -> Void
    @ScaledMetric(relativeTo: .title3) private var titleSize: CGFloat = 19

    private static let topID = "home-top"

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    header
                    focus { proxy.scrollTo(Self.topID, anchor: .top) }
                    LegalLinks()
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .id(Self.topID)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(VirtueBrand.bg)
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Link(destination: URL(string: "https://virtueinitiative.org")!) {
                HStack(spacing: 8) {
                    VirtueLogoShape()
                        .fill(VirtueBrand.logo)
                        .frame(width: 28, height: 30)
                        .accessibilityHidden(true)
                    Text(VText.t("apple.ios.app_name"))
                        .font(.system(size: titleSize, weight: .semibold))
                        .foregroundStyle(VirtueBrand.text)
                }
            }
            Spacer(minLength: 0)
            NavigationLink(value: Route.menu) {
                Image(systemName: "line.3.horizontal")
                    .font(.title2)
                    .foregroundStyle(VirtueBrand.text)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(VText.t("apple.ios.menu"))
        }
    }

    @ViewBuilder
    private func focus(scrollToTop: @escaping () -> Void) -> some View {
        switch coordinator.monitoringState {
        case .signedOut:
            SignInForm(coordinator: coordinator)
        case .needsSetup, .needsPermission:
            SetupWizard(coordinator: coordinator, onStepChange: scrollToTop)
        case .active, .waiting, .needsAttention, .paused:
            StatusFocus(coordinator: coordinator, onPause: onPause)
        }
    }
}

private struct SignInForm: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    @State private var isPasswordVisible = false
    @State private var showSignInConsent = false
    @FocusState private var focus: Field?

    private enum Field { case email, password, deviceName, server }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(VText.t("apple.ios.sign_in_heading"))
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(VirtueBrand.text)
                .accessibilityAddTraits(.isHeader)
            Text(VText.t("apple.ios.sign_in_intro"))
                .foregroundStyle(VirtueBrand.textMuted)

            VStack(spacing: 12) {
                TextField(VText.t("apple.ios.email"), text: $coordinator.email)
                    .textContentType(.username)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .focused($focus, equals: .email)
                    .onSubmit { focus = .password }
                    .fieldStyle()

                // SwiftUI has no reveal affordance on SecureField, so swap
                // in a plain TextField while the eye toggle is on. Both
                // bind the same password, so toggling never loses input.
                HStack(spacing: 8) {
                    Group {
                        if isPasswordVisible {
                            TextField(VText.t("apple.ios.password"), text: $coordinator.password)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        } else {
                            SecureField(VText.t("apple.ios.password"), text: $coordinator.password)
                        }
                    }
                    .textContentType(.password)
                    .submitLabel(.next)
                    .focused($focus, equals: .password)
                    .onSubmit { focus = .deviceName }

                    Button {
                        isPasswordVisible.toggle()
                    } label: {
                        Image(systemName: isPasswordVisible ? "eye.slash" : "eye")
                            .foregroundStyle(VirtueBrand.textMuted)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(
                        isPasswordVisible
                            ? VText.t("apple.ios.hide_password")
                            : VText.t("apple.ios.show_password"))
                }
                .fieldStyle(trailingPadding: 0)

                TextField(
                    VText.t("apple.ios.device_name_placeholder", ["name": UIDevice.current.name]),
                    text: $coordinator.deviceName
                )
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($focus, equals: .deviceName)
                .onSubmit { signIn() }
                .fieldStyle()

                // CLIENT-034: the server is chosen here and nowhere else, so
                // it can only change by signing out first. It sits under
                // Advanced so most users never see it.
                DisclosureGroup(isExpanded: $coordinator.advancedExpanded) {
                    TextField(
                        VText.t("apple.ios.custom_server_url"), text: $coordinator.serverAddress
                    )
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .focused($focus, equals: .server)
                    .onSubmit { signIn() }
                    .fieldStyle()
                    .padding(.top, 8)
                } label: {
                    Text(VText.t("apple.ios.advanced"))
                        .font(.subheadline)
                }
                .disclosureGroupStyle(AccordionStyle())
            }

            Button(
                coordinator.isSigningIn
                    ? VText.t("apple.ios.signing_in") : VText.t("apple.ios.sign_in_button")
            ) {
                signIn()
            }
            .buttonStyle(IOSButtonStyle(prominent: true, fullWidth: true))
            .disabled(coordinator.isSigningIn)

            if let error = coordinator.loginError {
                Text(error)
                    .font(.subheadline)
                    .foregroundStyle(VirtueBrand.bad)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // A custom server's accounts are made on its own website.
            if CustomServer.server(fromInput: coordinator.serverAddress) == nil {
                Link(
                    VText.t("apple.ios.sign_up_link"),
                    destination: WebAppLink.url("/signup", webAppUrl: nil)
                )
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.link)
                .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        // App Review 2.5.14 requires explicit consent before an app records
        // user activity, so every sign-in asks first. Keep the description in
        // step with WhatVirtueMonitorsView.
        .alert(VText.t("apple.ios.consent_title"), isPresented: $showSignInConsent) {
            Button(VText.t("apple.ios.cancel"), role: .cancel) {}
            Button(VText.t("apple.ios.agree_and_sign_in")) {
                coordinator.login()
            }
        } message: {
            Text(
                VText.t("apple.ios.consent_message")
            )
        }
    }

    private func signIn() {
        focus = nil
        showSignInConsent = true
    }
}

extension View {
    fileprivate func fieldStyle(trailingPadding: CGFloat = 14) -> some View {
        self
            .padding(.leading, 14)
            .padding(.trailing, trailingPadding)
            .padding(.vertical, trailingPadding == 0 ? 0 : 12)
            .frame(minHeight: 48)
            .background(VirtueBrand.surface)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(VirtueBrand.border, lineWidth: 1)
            )
    }
}

/// The active and paused home screen: a ring, the headline, one sentence and
/// the buttons that fit.
private struct StatusFocus: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    let onPause: () -> Void
    @Environment(\.openURL) private var openURL

    /// Partners are managed in the web app, not from this client. A
    /// self-hosted server names its own (CLIENT-034).
    private var partnersURL: URL { WebAppLink.url("/partners", status: coordinator.coreStatus) }

    private var paused: Bool { coordinator.monitoringState == .paused }
    private var needsAttention: Bool { coordinator.monitoringState == .needsAttention }
    /// A missing count means unknown, not zero, so it never claims there are
    /// no partners.
    private var partnersTitle: String {
        guard let count = coordinator.coreStatus?.partnerCount else {
            return VText.t("apple.ios.manage_partners")
        }
        return count > 0
            ? VText.t("apple.ios.add_more_partners") : VText.t("apple.ios.add_partners")
    }

    var body: some View {
        VStack(spacing: 14) {
            StatusRing(
                kind: coordinator.monitoringState.kind,
                size: 112,
                border: 6,
                systemImage: ringSymbol
            )
            .padding(.top, 16)
            Text(coordinator.monitoringState.headline)
                .font(.title.weight(.semibold))
                .foregroundStyle(VirtueBrand.text)
                .accessibilityAddTraits(.isHeader)
            Text(sentence)
                .foregroundStyle(VirtueBrand.textMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)

            if let error = coordinator.actionError {
                Text(error)
                    .font(.subheadline)
                    .foregroundStyle(VirtueBrand.bad)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 10) {
                if paused {
                    Button(VText.t("apple.ios.resume_monitoring")) {
                        Haptics.tap()
                        coordinator.toggleMonitoring()
                    }
                    .buttonStyle(IOSButtonStyle(prominent: true, fullWidth: true))
                } else {
                    Button(partnersTitle) {
                        openURL(partnersURL)
                    }
                    .buttonStyle(IOSButtonStyle(prominent: true, fullWidth: true))
                    if needsAttention {
                        NavigationLink(
                            VText.t("apple.ios.report_an_issue"), value: Route.reportIssue
                        )
                        .buttonStyle(IOSButtonStyle(fullWidth: true))
                    }
                    Button(VText.t("apple.ios.pause_monitoring"), action: onPause)
                        .buttonStyle(IOSButtonStyle(fullWidth: true))
                    ExtensionCheckButton(coordinator: coordinator, style: .link)
                }
            }
            .frame(maxWidth: 300)
            .padding(.top, 8)

            // CLIENT-033: below the main actions, while signed in.
            if let announcement = coordinator.coreStatus?.announcement {
                AnnouncementBanner(announcement)
                    .frame(maxWidth: 300)
                    .padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private var ringSymbol: String {
        switch coordinator.monitoringState {
        case .paused: return "pause.fill"
        case .needsAttention: return "exclamationmark"
        case .waiting: return "ellipsis"
        default: return "checkmark"
        }
    }

    private var sentence: String {
        if paused {
            return VText.t("apple.ios.sentence_paused")
        }
        if needsAttention {
            return VText.t("apple.ios.sentence_captures_failed")
        }
        if coordinator.monitoringState == .waiting {
            return VText.t("apple.ios.sentence_getting_ready")
        }
        var text = VText.t("apple.ios.sentence_watching")
        if let lastSeen = coordinator.safariSetup.lastMessageAt {
            text += VText.t("apple.ios.sentence_last_reported", ["time": relativeTime(lastSeen)])
            if Date().timeIntervalSince(lastSeen) > 24 * 60 * 60 {
                text += VText.t("apple.ios.sentence_if_used_since")
            }
        }
        return text
    }
}

// MARK: - Menu and small screens

/// App Review 5.1.1(i) requires the privacy policy to be reachable in the app,
/// signed in or not.
private struct LegalLinks: View {
    var body: some View {
        HStack(spacing: 16) {
            Link(
                VText.t("apple.ios.privacy_policy"),
                destination: URL(string: "https://virtueinitiative.org/privacy")!)
            Link(
                VText.t("apple.ios.terms_of_use"),
                destination: URL(string: "https://virtueinitiative.org/terms")!)
        }
        .font(.footnote)
        .foregroundStyle(VirtueBrand.link)
        .frame(maxWidth: .infinity, minHeight: 44)
    }
}

private struct MenuView: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    let onSignOut: () -> Void

    var body: some View {
        List {
            Section {
                NavigationLink(VText.t("apple.ios.setup_steps"), value: Route.setupSteps)
                NavigationLink(VText.t("apple.ios.status_details"), value: Route.statusDetails)
                NavigationLink(
                    VText.t("apple.ios.what_virtue_monitors"), value: Route.whatVirtueMonitors)
            }
            .listRowBackground(VirtueBrand.surface)

            Section {
                NavigationLink(VText.t("apple.ios.report_an_issue"), value: Route.reportIssue)
                NavigationLink(VText.t("apple.ios.licenses"), value: Route.licenses)
                if coordinator.loggedIn {
                    // App Review 5.1.1(v) requires account deletion in any app that
                    // offers sign-up. It lives on the web Settings page (API-021),
                    // and Apple accepts a direct link to it. A self-hosted server's
                    // web app has its own (CLIENT-034).
                    Link(
                        VText.t("apple.ios.delete_account"),
                        destination: WebAppLink.url("/settings", status: coordinator.coreStatus)
                    )
                    .foregroundStyle(VirtueBrand.bad)
                    Button(
                        coordinator.isSigningOut
                            ? VText.t("apple.ios.signing_out") : VText.t("apple.ios.sign_out"),
                        role: .destructive,
                        action: onSignOut
                    )
                    .foregroundStyle(VirtueBrand.bad)
                    .disabled(coordinator.isSigningOut)
                }
            }
            .listRowBackground(VirtueBrand.surface)

            Section {
                Text(VText.t("apple.ios.build", ["build_label": VirtueShared.buildLabel]))
                    .font(.footnote)
                    .foregroundStyle(VirtueBrand.textMuted)
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
            }
        }
        .foregroundStyle(VirtueBrand.text)
        .scrollContentBackground(.hidden)
        .background(VirtueBrand.bg)
        .navigationTitle(VText.t("apple.ios.menu"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

// Short summary; the full list is on the linked help page. Keep both in step
// with what the Safari extension and daemon actually do (core SPEC CORE-003, CORE-004).
private struct WhatVirtueMonitorsView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(
                    VText.t("apple.ios.monitoring_explainer")
                )
                .foregroundStyle(VirtueBrand.text)
                .fixedSize(horizontal: false, vertical: true)
                Link(
                    VText.t("apple.ios.learn_more"),
                    destination: URL(
                        string: "https://virtueinitiative.org/help/what-virtue-monitors/ios")!
                )
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.link)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .background(VirtueBrand.bg)
        .navigationTitle(VText.t("apple.ios.what_virtue_monitors"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Licenses

/// The whole third party notices file (CLIENT-038), as selectable text.
private struct LicensesView: View {
    private let notices = ThirdPartyNotices.load() ?? ThirdPartyNotices.missingMessage

    var body: some View {
        NoticesTextView(text: notices)
            .background(VirtueBrand.bg)
            .navigationTitle(VText.t("apple.ios.licenses"))
            .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Status Details

/// The status page (see `client/core/SPEC.md` CORE-010) written for users,
/// with everything for developers under Advanced.
private struct StatusDetailsView: View {
    @ObservedObject var coordinator: MonitoringCoordinator

    private var status: CoreServiceStatus? { coordinator.coreStatus }
    private var setup: SafariSetupState { coordinator.safariSetup }

    var body: some View {
        List {
            summarySection
            accountSection
            safariSection
            screenshotsSection
            problemsSection
            advancedSection
        }
        .scrollContentBackground(.hidden)
        .background(VirtueBrand.bg)
        .navigationTitle(VText.t("apple.ios.status_details"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private var summarySection: some View {
        Section {
            HStack(alignment: .top, spacing: 12) {
                StatusDot(kind: coordinator.monitoringState.kind)
                    .padding(.top, 6)
                VStack(alignment: .leading, spacing: 4) {
                    Text(coordinator.monitoringState.headline)
                        .font(.headline)
                    Text(coordinator.monitoringState.summarySentence)
                        .font(.subheadline)
                        .foregroundStyle(VirtueBrand.textMuted)
                }
            }
            .accessibilityElement(children: .combine)
            .listRowBackground(VirtueBrand.surface)
        }
    }

    private var accountSection: some View {
        Section(VText.t("apple.ios.account")) {
            if coordinator.loggedIn {
                DetailRow(
                    kind: .good,
                    label: VText.t("apple.ios.signed_in"),
                    value: status?.accountEmail ?? VText.t("apple.ios.yes"),
                    hint: VText.t(
                        "apple.ios.device_hint",
                        ["name": status?.deviceName ?? UIDevice.current.name])
                )
            } else {
                DetailRow(
                    kind: .neutral, label: VText.t("apple.ios.signed_in"),
                    value: VText.t("apple.ios.no"))
            }
            if let count = status?.partnerCount {
                DetailRow(
                    kind: count > 0 ? .good : .warn,
                    label: VText.t("apple.ios.partners"),
                    value: "\(count)",
                    hint: count == 0 ? VText.t("apple.ios.nobody_receiving") : nil
                )
            } else {
                DetailRow(
                    kind: .neutral, label: VText.t("apple.ios.partners"),
                    value: VText.t("apple.ios.unknown"))
            }
        }
    }

    private var safariSection: some View {
        Section(VText.t("apple.ios.safari_section")) {
            if setup.extensionTurnedOn {
                DetailRow(
                    kind: .good,
                    label: VText.t("apple.ios.safari_extension"),
                    value: VText.t("apple.ios.on"),
                    hint: setup.lastMessageAt.map {
                        VText.t("apple.ios.last_heard", ["time": relativeTime($0)])
                    }
                )
            } else {
                DetailRow(
                    kind: setup.reportedOff ? .bad : .warn,
                    label: VText.t("apple.ios.safari_extension"),
                    value: VText.t("apple.ios.off"),
                    hint: VText.t("apple.ios.turn_on_in_settings")
                )
            }
            accessRow
        }
    }

    @ViewBuilder
    private var accessRow: some View {
        let progress = SetupProgress(setup: setup, loggedIn: coordinator.loggedIn)
        let missing = [
            setup.allSitesGranted == false ? VText.t("apple.ios.all_websites") : nil,
            setup.privateAllowed == false ? VText.t("apple.ios.private_browsing") : nil,
        ].compactMap { $0 }
        if !missing.isEmpty {
            DetailRow(
                kind: .bad,
                label: VText.t("apple.ios.access"),
                value: VText.t(
                    "apple.ios.access_missing_list", ["missing": missing.joined(separator: ", ")]),
                valueColor: VirtueBrand.bad,
                hint: VText.t("apple.ios.allow_in_settings_hint")
            )
        } else if progress.isDone(.allowAllWebsites) == true && setup.privateAllowed == true {
            DetailRow(
                kind: .good, label: VText.t("apple.ios.access"),
                value: VText.t("apple.ios.all_and_private"))
        } else {
            DetailRow(
                kind: .warn, label: VText.t("apple.ios.access"),
                value: VText.t("apple.ios.not_confirmed"))
        }
    }

    private var screenshotsSection: some View {
        let pending = status?.pendingBatchCount ?? 0
        return Section(VText.t("apple.ios.screenshots")) {
            if let ms = status?.lastScreenshotAtMs {
                DetailRow(
                    kind: .good,
                    label: VText.t("apple.ios.last_screenshot"),
                    value: coordinator.formatStatusTimestamp(ms),
                    hint: coordinator.safariLastPageHost.map {
                        VText.t("apple.ios.last_page", ["host": $0])
                    }
                )
            } else if status == nil {
                DetailRow(
                    kind: .neutral, label: VText.t("apple.ios.last_screenshot"),
                    value: VText.t("apple.ios.unknown"))
            } else {
                DetailRow(
                    kind: .warn,
                    label: VText.t("apple.ios.last_screenshot"),
                    value: VText.t("apple.ios.none_yet"),
                    hint: VText.t("apple.ios.open_page_hint")
                )
            }
            if status == nil {
                DetailRow(
                    kind: .neutral, label: VText.t("apple.ios.waiting_to_upload"),
                    value: VText.t("apple.ios.unknown"))
            } else {
                DetailRow(
                    kind: pending == 0 ? .good : .warn,
                    label: VText.t("apple.ios.waiting_to_upload"),
                    value: pending == 0
                        ? VText.t("apple.ios.none")
                        : VText.t("apple.ios.pending_screenshots", ["count": pending]),
                    hint: status?.lastBatchAtMs.map {
                        VText.t(
                            "apple.ios.last_upload", ["time": coordinator.formatStatusTimestamp($0)]
                        )
                    }
                )
            }
        }
    }

    private var problemsSection: some View {
        Section(VText.t("apple.ios.problems")) {
            if status == nil {
                DetailRow(
                    kind: .neutral, label: VText.t("apple.ios.recent_problems"),
                    value: VText.t("apple.ios.unknown"))
            } else if let error = status?.recentErrors?.first {
                let fresh = Date().timeIntervalSince1970 * 1000 - Double(error.atMs) < 86_400_000
                DetailRow(
                    kind: fresh ? .warn : .neutral,
                    // The warn dot's usual "Not yet" fits a setup step, not an error.
                    kindLabel: fresh ? VText.t("apple.ios.warning") : nil,
                    label: VText.t("apple.ios.recent_problems"),
                    value: error.message,
                    hint: "\(coordinator.formatStatusTimestamp(error.atMs)) · \(error.context)"
                )
            } else {
                DetailRow(
                    kind: .good, label: VText.t("apple.ios.recent_problems"),
                    value: VText.t("apple.ios.none"))
            }
        }
    }

    private var advancedSection: some View {
        Section {
            DisclosureGroup {
                DetailRow(label: VText.t("apple.ios.device_id"), value: coordinator.deviceId)
                DetailRow(
                    label: VText.t("apple.ios.api_url"),
                    value: status?.apiBaseUrl ?? coordinator.currentApiBaseUrl)
                DetailRow(
                    label: VText.t("apple.ios.capture_interval"),
                    value: status?.captureIntervalSeconds.map { "\($0)s" }
                        ?? "\(VirtueShared.defaultCaptureIntervalSeconds)s"
                )
                DetailRow(
                    label: VText.t("apple.ios.batch_window"),
                    value: status?.batchWindowSeconds.map { "\($0)s" }
                        ?? "\(VirtueShared.defaultBatchWindowSeconds)s"
                )
                DetailRow(label: VText.t("apple.ios.build_row"), value: VirtueShared.buildLabel)
                DetailRow(
                    label: VText.t("apple.ios.waiting_in_batch"),
                    value: "\(status?.pendingBatchCount ?? 0)")
                DetailRow(
                    label: VText.t("apple.ios.pending_requests"),
                    value: "\(coordinator.pendingRequestCount)")
                DetailRow(label: VText.t("apple.ios.last_loop"), value: coordinator.lastCoreLoop)
                DetailRow(
                    label: VText.t("apple.ios.last_attempt"),
                    value: coordinator.lastCoreScreenshotAttempt)
                DetailRow(
                    label: VText.t("apple.ios.last_skip_reason"),
                    value: status?.lastSkipMessage ?? VText.t("apple.kit.value_none"))
                DetailRow(
                    label: VText.t("apple.ios.capture_health"),
                    value: coordinator.safariCaptureHealth)
                DetailRow(
                    label: VText.t("apple.ios.permission_state"),
                    value: coordinator.safariPermissionSummary)
                DetailRow(
                    label: VText.t("apple.ios.extension_status"),
                    value: coordinator.safariDaemonStatus)
                DetailRow(
                    label: VText.t("apple.ios.last_heartbeat"),
                    value: coordinator.safariLastHeartbeat)
                DetailRow(
                    label: VText.t("apple.ios.last_frame"), value: coordinator.safariLastFrame)
                DetailRow(
                    label: VText.t("apple.ios.last_page_row"), value: coordinator.safariLastPage)
                DetailRow(
                    label: VText.t("apple.ios.last_error"), value: coordinator.safariLastError)
                DetailRow(label: VText.t("apple.ios.status_row"), value: coordinator.statusMessage)
                if let errors = status?.recentErrors, !errors.isEmpty {
                    ForEach(Array(errors.enumerated()), id: \.offset) { _, error in
                        DetailRow(
                            label: VText.t("apple.ios.recent_error"),
                            value: error.message,
                            hint:
                                "\(coordinator.formatStatusTimestamp(error.atMs)) · \(error.context)"
                        )
                    }
                } else {
                    DetailRow(
                        label: VText.t("apple.ios.recent_errors"),
                        value: VText.t("apple.kit.value_none"))
                }

                Button(
                    coordinator.forceCaptureRequested
                        ? VText.t("apple.ios.waiting_for_safari")
                        : VText.t("apple.ios.capture_next_page")
                ) {
                    coordinator.requestForceCapture()
                }
                .disabled(coordinator.forceCaptureRequested || !coordinator.loggedIn)

                Text(
                    VText.t("apple.ios.capture_next_explainer")
                )
                .font(.footnote)
                .foregroundStyle(VirtueBrand.textMuted)
            } label: {
                Text(VText.t("apple.ios.advanced"))
                    .font(.subheadline)
            }
            .disclosureGroupStyle(AccordionStyle())
            .listRowBackground(VirtueBrand.surface)
        }
    }
}

/// One row: optional status dot, muted label, value, and an optional hint.
/// Stacks the label above the value at accessibility text sizes.
private struct DetailRow: View {
    var kind: StatusKind?
    var kindLabel: String?
    let label: String
    let value: String
    var valueColor: Color = VirtueBrand.text
    var hint: String?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 2) {
                    labelView
                    valueView
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    labelView
                    Spacer(minLength: 8)
                    valueView.multilineTextAlignment(.trailing)
                }
            }
            if let hint {
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(VirtueBrand.textMuted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
        .listRowBackground(VirtueBrand.surface)
    }

    private var labelView: some View {
        HStack(spacing: 8) {
            if let kind { StatusDot(kind: kind, label: kindLabel) }
            Text(label)
                .font(.subheadline)
                .foregroundStyle(VirtueBrand.textMuted)
        }
    }

    private var valueView: some View {
        Text(value)
            .font(.subheadline)
            .foregroundStyle(valueColor)
            .textSelection(.enabled)
    }
}

// MARK: - Status vocabulary

enum StatusKind {
    case good, warn, bad, neutral

    var color: Color {
        switch self {
        case .good: return VirtueBrand.good
        case .warn: return VirtueBrand.warn
        case .bad: return VirtueBrand.bad
        case .neutral: return VirtueBrand.textMuted.opacity(0.5)
        }
    }

    var accessibilityLabel: String {
        switch self {
        case .good: return VText.t("apple.ios.status_working")
        case .warn: return VText.t("apple.ios.status_not_yet")
        case .bad: return VText.t("apple.ios.status_needs_attention")
        case .neutral: return VText.t("apple.ios.status_not_applicable")
        }
    }
}

extension MonitoringState {
    var headline: String {
        switch self {
        case .signedOut: return VText.t("apple.ios.headline_signed_out")
        case .paused: return VText.t("apple.ios.headline_paused")
        case .needsSetup: return VText.t("apple.ios.setup_not_finished")
        case .needsPermission: return VText.t("apple.ios.safari_permission_needed")
        case .needsAttention: return VText.t("apple.ios.headline_needs_attention")
        case .active: return VText.t("apple.ios.headline_active")
        case .waiting: return VText.t("apple.ios.headline_waiting")
        }
    }

    var kind: StatusKind {
        switch self {
        case .signedOut: return .neutral
        case .paused, .needsSetup, .waiting: return .warn
        case .needsPermission, .needsAttention: return .bad
        case .active: return .good
        }
    }

    var summarySentence: String {
        switch self {
        case .signedOut:
            return VText.t("apple.ios.sign_in_intro")
        case .paused:
            return VText.t("apple.ios.sentence_paused")
        case .needsSetup:
            return VText.t("apple.ios.summary_needs_setup")
        case .needsPermission:
            return
                VText.t("apple.ios.summary_needs_permission")
        case .needsAttention:
            return VText.t("apple.ios.sentence_captures_failed")
        case .active:
            return VText.t("apple.ios.summary_active")
        case .waiting:
            return VText.t("apple.ios.summary_waiting")
        }
    }
}

struct StatusDot: View {
    let kind: StatusKind
    var label: String?

    var body: some View {
        Circle()
            .fill(kind.color)
            .frame(width: 10, height: 10)
            .accessibilityElement()
            .accessibilityLabel(label ?? kind.accessibilityLabel)
    }
}

/// A circle in the state color with a symbol or short text centered inside.
struct StatusRing: View {
    let kind: StatusKind
    let size: CGFloat
    let border: CGFloat
    var label: String?
    var systemImage: String?

    var body: some View {
        ZStack {
            Circle()
                .fill(VirtueBrand.surface)
            Circle()
                .strokeBorder(kind.color, lineWidth: border)
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.system(size: size * 0.42, weight: .bold))
                    .foregroundStyle(kind.color)
            } else if let label {
                Text(label)
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(kind.color)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: - Shared styling

/// The V from landing/public/logo.svg, cropped to the V itself (viewBox
/// `3 6 54 58` of the 60 unit drawing).
struct VirtueLogoShape: Shape {
    func path(in rect: CGRect) -> Path {
        let originX = 21.459
        let originY = 201.684
        let width = 54.0
        let height = 58.0
        func p(_ x: Double, _ y: Double) -> CGPoint {
            CGPoint(
                x: rect.minX + (x - originX) / width * rect.width,
                y: rect.minY + (y - originY) / height * rect.height
            )
        }
        var path = Path()
        path.move(to: p(22.334, 203.140))
        path.addLine(to: p(41.952, 249.639))
        path.addLine(to: p(48.160, 234.879))
        path.addLine(to: p(36.141, 203.138))
        path.closeSubpath()

        path.move(to: p(64.839, 203.161))
        path.addLine(to: p(43.551, 252.456))
        path.addCurve(
            to: p(55.923, 247.815), control1: p(43.551, 252.456), control2: p(50.473, 261.429))
        path.addCurve(
            to: p(74.555, 203.156), control1: p(62.757, 230.379), control2: p(69.101, 220.585))
        path.closeSubpath()
        return path
    }
}

// Deliberately separate from `VirtueKit`'s `VirtueButtonStyle`, which Mac uses.
// The iOS look (44pt minimum height, 10pt corners, semibold text, 0.4 disabled
// opacity, `fullWidth`) differs from the shared one, and iOS keeps it. It has
// its own name so it can't be mistaken for, or silently swapped with, the shared one.
struct IOSButtonStyle: ButtonStyle {
    var prominent: Bool = false
    var fullWidth: Bool = false
    /// Pill-shaped ends instead of 10pt corners, for a button in a Form row, which iOS 26 clips round.
    var capsule: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        StyledButton(
            configuration: configuration, prominent: prominent, fullWidth: fullWidth,
            capsule: capsule)
    }

    private struct StyledButton: View {
        let configuration: Configuration
        let prominent: Bool
        let fullWidth: Bool
        let capsule: Bool
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            configuration.label
                .font(.body.weight(.semibold))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
                .background(
                    prominent
                        ? (configuration.isPressed
                            ? VirtueBrand.accent.opacity(0.85) : VirtueBrand.accent)
                        : (configuration.isPressed ? VirtueBrand.border : VirtueBrand.bgSubtle)
                )
                .foregroundStyle(prominent ? Color.white : VirtueBrand.accent)
                .clipShape(shape)
                .overlay(
                    shape.stroke(prominent ? Color.clear : VirtueBrand.border, lineWidth: 1)
                )
                .opacity(isEnabled ? 1 : 0.4)
                .animation(.easeInOut(duration: 0.1), value: configuration.isPressed)
        }

        private var shape: AnyShape {
            capsule
                ? AnyShape(Capsule())
                : AnyShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}
