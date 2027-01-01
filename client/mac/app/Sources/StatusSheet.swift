import AppKit
import SwiftUI
import VirtueKit

/// Status Details (CLIENT-007, CLIENT-024): a summary, the sections a user
/// cares about, and every CORE-010 field under Advanced.
struct StatusDetailsView: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    @State private var showAdvanced = false

    private var status: CoreServiceStatus? { coordinator.coreStatus }
    private var state: HomeState { coordinator.homeState }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                summary
                // Two columns of sections at their natural heights when they
                // fit, one column otherwise.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 24) {
                        VStack(spacing: 26) {
                            thisMac
                            screenshots
                        }
                        .frame(minWidth: 300, idealWidth: 300, maxWidth: .infinity, alignment: .top)
                        VStack(spacing: 26) {
                            account
                            problems
                        }
                        .frame(minWidth: 300, idealWidth: 300, maxWidth: .infinity, alignment: .top)
                    }
                    VStack(spacing: 26) {
                        thisMac
                        screenshots
                        account
                        problems
                    }
                }
                advanced
            }
            .frame(maxWidth: 840, alignment: .leading)
            .padding(28)
            .frame(maxWidth: .infinity)
        }
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                StatusDot(kind: state.kind)
                Text(state.headline)
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(VirtueBrand.text)
            }
            Text(summarySentence)
                .font(.system(size: 14))
                .foregroundStyle(VirtueBrand.textMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    /// "Core initialization failed: …" and "Failed to start background
    /// service: …" are Stopped too, so show the actual cause (CLIENT-024).
    private var stopMessage: String? {
        coordinator.unexpectedStopMessage?.replacingOccurrences(of: "\n\n", with: " ")
    }

    /// Recent errors are kept until logout, so one from weeks ago shouldn't
    /// sit under "Everything is working." Advanced still lists them all.
    private func isRecent(_ error: CoreStatusError) -> Bool {
        let cutoffMs = Int64((Date().timeIntervalSince1970 - 24 * 60 * 60) * 1000)
        return error.atMs >= cutoffMs
    }

    private var summarySentence: String {
        switch state {
        case .needsScreenRecording: return VText.t("apple.mac.summary_allow_screen_recording")
        case .signedOut: return VText.t("apple.mac.summary_log_in")
        case .stopped: return stopMessage ?? VText.t("apple.mac.summary_not_running")
        case .needsAttention: return VText.t("apple.mac.sentence_captures_failed")
        case .paused:
            return VText.t("apple.mac.summary_paused")
        case .active: return VText.t("apple.mac.summary_working")
        case .waiting:
            return coordinator.daemonStatus == .running
                ? VText.t("apple.mac.summary_waiting_first")
                : VText.t("apple.mac.summary_waiting_daemon")
        }
    }

    private var thisMac: some View {
        DetailSection(VText.t("apple.mac.this_mac")) {
            if coordinator.needsScreenRecording {
                StatusRow(
                    kind: .bad, label: VText.t("apple.mac.screen_recording"),
                    value: VText.t("apple.mac.off"),
                    hint: VText.t("apple.mac.screen_recording_hint"))
            } else {
                StatusRow(
                    kind: .good, label: VText.t("apple.mac.screen_recording"),
                    value: VText.t("apple.mac.on"))
            }
            RowDivider()
            if let stopMessage {
                StatusRow(
                    kind: .bad, label: VText.t("apple.mac.background_service"),
                    value: VText.t("apple.mac.stopped"), hint: stopMessage)
            } else if coordinator.daemonStatus == .running {
                StatusRow(
                    kind: .good, label: VText.t("apple.mac.background_service"),
                    value: VText.t("apple.mac.running"))
            } else {
                StatusRow(
                    kind: .warn, label: VText.t("apple.mac.background_service"),
                    value: VText.t("apple.mac.starting"))
            }
        }
    }

    private var screenshots: some View {
        DetailSection(VText.t("apple.mac.screenshots")) {
            if let last = status?.lastScreenshotAtMs {
                StatusRow(
                    kind: .good, label: VText.t("apple.mac.last_screenshot"),
                    value: StatusTimestamp.short(last))
            } else if coordinator.loggedIn {
                StatusRow(
                    kind: .warn, label: VText.t("apple.mac.last_screenshot"),
                    value: VText.t("apple.mac.none_yet"),
                    hint: VText.t("apple.mac.first_one_soon"))
            } else {
                StatusRow(
                    kind: .neutral, label: VText.t("apple.mac.last_screenshot"),
                    value: VText.t("apple.mac.none"))
            }
            RowDivider()
            if let status {
                let waiting = status.pendingBatchCount ?? 0
                StatusRow(
                    kind: coordinator.loggedIn ? .good : .neutral,
                    label: VText.t("apple.mac.waiting_to_upload"),
                    value: "\(waiting)")
            } else {
                StatusRow(
                    kind: .neutral, label: VText.t("apple.mac.waiting_to_upload"),
                    value: VText.t("apple.mac.unknown"))
            }
        }
    }

    private var account: some View {
        DetailSection(VText.t("apple.mac.account")) {
            if coordinator.loggedIn {
                StatusRow(
                    kind: .good, label: VText.t("apple.mac.logged_in"),
                    value: status?.accountEmail ?? coordinator.accountEmail
                        ?? VText.t("apple.mac.yes"))
                RowDivider()
                if let count = status?.partnerCount {
                    StatusRow(
                        kind: count > 0 ? .good : .warn,
                        label: VText.t("apple.mac.partners"),
                        value: "\(count)",
                        hint: count == 0
                            ? VText.t("apple.mac.add_partner_hint")
                            : nil
                    )
                } else {
                    StatusRow(
                        kind: .neutral, label: VText.t("apple.mac.partners"),
                        value: VText.t("apple.mac.unknown"))
                }
            } else {
                StatusRow(
                    kind: .neutral, label: VText.t("apple.mac.logged_in"),
                    value: VText.t("apple.mac.no"))
            }
        }
    }

    private var problems: some View {
        DetailSection(VText.t("apple.mac.problems")) {
            if status == nil {
                StatusRow(
                    kind: .neutral, label: VText.t("apple.mac.recent_problems"),
                    value: VText.t("apple.mac.unknown"))
            } else if let error = status?.recentErrors?.first(where: isRecent) {
                StatusRow(
                    kind: .warn,
                    label: VText.t("apple.mac.recent_problems"),
                    value: error.message,
                    hint: "\(coordinator.formatStatusTimestamp(error.atMs)) · \(error.context)"
                )
            } else {
                StatusRow(
                    kind: .good, label: VText.t("apple.mac.recent_problems"),
                    value: VText.t("apple.mac.none"))
            }
        }
    }

    private var advanced: some View {
        DisclosureGroup(isExpanded: $showAdvanced) {
            RowGroup {
                ForEach(Array(advancedRows.enumerated()), id: \.offset) { index, row in
                    if index > 0 { RowDivider() }
                    StatusRow(kind: nil, label: row.label, value: row.value)
                }
                RowDivider()
                HStack {
                    Button(VText.t("apple.mac.reveal_logs")) {
                        NSWorkspace.shared.activateFileViewerSelecting([
                            coordinator.logDirectory
                        ])
                    }
                    .buttonStyle(VirtueButtonStyle())
                    Spacer()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .padding(.top, 8)
        } label: {
            Text(VText.t("apple.mac.advanced"))
                .font(.system(size: 14, weight: .medium))
        }
        .disclosureGroupStyle(AccordionStyle())
    }

    private var advancedRows: [(label: String, value: String)] {
        var rows: [(label: String, value: String)] = [
            (
                VText.t("apple.mac.device_name"),
                status?.deviceName ?? VText.t("apple.kit.value_none")
            ),
            (
                VText.t("apple.mac.opens_at_login"),
                coordinator.opensAtLogin ? VText.t("apple.mac.on") : VText.t("apple.mac.off")
            ),
            (
                VText.t("apple.mac.last_upload"),
                coordinator.formatStatusTimestamp(status?.lastBatchAtMs)
            ),
            (VText.t("apple.mac.device_id"), coordinator.deviceId),
            (
                VText.t("apple.mac.api_url"),
                status?.apiBaseUrl ?? VText.t("apple.kit.value_unknown")
            ),
            (
                VText.t("apple.mac.capture_interval"),
                status?.captureIntervalSeconds.map { "\($0)s" }
                    ?? VText.t("apple.kit.value_unknown")
            ),
            (
                VText.t("apple.mac.batch_window"),
                status?.batchWindowSeconds.map { "\($0)s" } ?? VText.t("apple.kit.value_unknown")
            ),
            (VText.t("apple.mac.build_row"), coordinator.buildLabel),
            (VText.t("apple.mac.background_service_state"), daemonStatusLabel),
            (VText.t("apple.mac.waiting_in_batch"), String(status?.pendingBatchCount ?? 0)),
            (VText.t("apple.mac.pending_requests"), String(coordinator.pendingRequestCount)),
            (
                VText.t("apple.mac.last_loop"),
                coordinator.formatStatusTimestamp(status?.lastLoopAtMs)
            ),
            (
                VText.t("apple.mac.last_attempt"),
                coordinator.formatStatusTimestamp(status?.lastScreenshotAttemptAtMs)
            ),
            (
                VText.t("apple.mac.last_screenshot"),
                coordinator.formatStatusTimestamp(status?.lastScreenshotAtMs)
            ),
            (
                VText.t("apple.mac.last_skip_reason"),
                status?.lastSkipMessage ?? VText.t("apple.kit.value_none")
            ),
        ]
        let errors = status?.recentErrors ?? []
        if errors.isEmpty {
            rows.append((VText.t("apple.mac.recent_errors"), VText.t("apple.kit.value_none")))
        } else {
            for error in errors {
                rows.append(
                    (
                        "\(coordinator.formatStatusTimestamp(error.atMs)) · \(error.context)",
                        error.message
                    ))
            }
        }
        if let message = coordinator.unexpectedStopMessage {
            rows.append(
                (
                    VText.t("apple.mac.service_message"),
                    message.replacingOccurrences(of: "\n\n", with: " ")
                ))
        }
        rows.append((VText.t("apple.mac.logs"), coordinator.logDirectory.path))
        return rows
    }

    private var daemonStatusLabel: String {
        switch coordinator.daemonStatus {
        case .running: return VText.t("apple.mac.running")
        case .stopped: return VText.t("apple.mac.stopped")
        case .unreachable: return VText.t("apple.mac.unreachable")
        }
    }
}

/// A bold title over a rounded group of rows.
private struct DetailSection<Rows: View>: View {
    let title: String
    let rows: Rows

    init(_ title: String, @ViewBuilder rows: () -> Rows) {
        self.title = title
        self.rows = rows()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(VirtueBrand.text)
                .accessibilityAddTraits(.isHeader)
            RowGroup {
                rows
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct RowGroup<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(VirtueBrand.surface)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(VirtueBrand.border, lineWidth: 1)
            )
    }
}

private struct RowDivider: View {
    var body: some View {
        Rectangle()
            .fill(VirtueBrand.border)
            .frame(height: 1)
            .padding(.leading, 16)
    }
}

/// Dot, muted label, right-aligned value, and a hint underneath only when the
/// user must act. Warn values use the link color, bad values red.
private struct StatusRow: View {
    let kind: StatusKind?
    let label: String
    let value: String
    var hint: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            // Value beside the label when it fits on one line, otherwise
            // underneath, so long emails, URLs and errors wrap at word
            // boundaries instead of being squeezed into a narrow column.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    labelView
                    Spacer(minLength: 12)
                    valueView.fixedSize()
                }
                VStack(alignment: .leading, spacing: 4) {
                    labelView
                    valueView
                        .padding(.leading, indent)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let hint {
                Text(hint)
                    .font(.system(size: 12))
                    .foregroundStyle(VirtueBrand.textMuted)
                    .padding(.leading, indent)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.system(size: 13.5))
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var indent: CGFloat { kind == nil ? 0 : 19 }

    private var labelView: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let kind {
                StatusDot(kind: kind)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
            }
            Text(label)
                .foregroundStyle(VirtueBrand.textMuted)
        }
    }

    private var valueView: some View {
        Text(value)
            .fontWeight(.medium)
            .foregroundStyle(valueColor)
            .textSelection(.enabled)
    }

    private var valueColor: Color {
        switch kind {
        case .warn: return VirtueBrand.link
        case .bad: return VirtueBrand.bad
        default: return VirtueBrand.text
        }
    }
}
