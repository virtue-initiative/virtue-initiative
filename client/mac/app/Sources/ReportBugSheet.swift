import SwiftUI
import VirtueKit

/// "Report an Issue" (CLIENT-016): a message, an optional contact email
/// (prefilled when signed in), and an opt-out checkbox to attach logs.
struct ReportIssueView: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    let onSent: () -> Void

    @State private var message: String = ""
    @State private var contactEmail: String = ""
    @State private var includeLogs = true
    @State private var isSending = false
    @State private var errorText: String?
    @State private var showNoEmailWarning = false
    @State private var escapeMonitor: Any?
    @FocusState private var emailFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                TextEditor(text: $message)
                    .font(.system(size: 14))
                    .scrollContentBackground(.hidden)
                    .padding(6)
                    .frame(height: 160)
                    .background(
                        VirtueBrand.surface,
                        in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                    )
                    .overlay(alignment: .topLeading) {
                        if message.isEmpty {
                            Text(VText.t("apple.mac.describe_what_happened_prompt"))
                                .font(.system(size: 14))
                                .foregroundStyle(VirtueBrand.textMuted)
                                .padding(.top, 6)
                                .padding(.leading, 11)
                                .allowsHitTesting(false)
                        }
                    }
                    .overlay(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .stroke(VirtueBrand.border)
                    )
                    .accessibilityLabel(VText.t("apple.mac.describe_what_happened_label"))

                TextField(VText.t("apple.mac.contact_email"), text: $contactEmail)
                    .textFieldStyle(.plain)
                    .focused($emailFocused)
                    .font(.system(size: 14))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(
                        VirtueBrand.surface,
                        in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .stroke(VirtueBrand.border)
                    )

                VStack(alignment: .leading, spacing: 4) {
                    Toggle(VText.t("apple.mac.attach_logs"), isOn: $includeLogs)
                        .toggleStyle(AccentCheckboxStyle())
                    Text(
                        VText.t("apple.mac.logs_explainer")
                    )
                    .font(.system(size: 12))
                    .foregroundStyle(VirtueBrand.textMuted)
                    .padding(.leading, 20)
                    .fixedSize(horizontal: false, vertical: true)
                }

                if let errorText {
                    Text(errorText)
                        .font(.system(size: 13))
                        .foregroundStyle(VirtueBrand.bad)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Button(isSending ? VText.t("apple.mac.sending") : VText.t("apple.mac.send_report"))
                {
                    send()
                }
                .buttonStyle(VirtueButtonStyle(prominent: true, large: true))
                .disabled(isSending)
            }
            .frame(maxWidth: 400)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .alert(
            VText.t("apple.mac.no_email_warning"),
            isPresented: $showNoEmailWarning
        ) {
            Button(VText.t("apple.mac.add_email"), role: .cancel) { addEmail() }
                // Return must not send a report nobody can reply to.
                .keyboardShortcut(.defaultAction)
            Button(VText.t("apple.mac.send_anyway")) { submit() }
        }
        // The default shortcut takes Esc away from the cancel button, so handle it here.
        .onChange(of: showNoEmailWarning) { shown in
            if let escapeMonitor {
                NSEvent.removeMonitor(escapeMonitor)
            }
            escapeMonitor = nil
            guard shown else { return }
            escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard event.keyCode == 53 else { return event }
                showNoEmailWarning = false
                addEmail()
                return nil
            }
        }
        .onAppear {
            if contactEmail.isEmpty {
                contactEmail = coordinator.accountEmail ?? ""
            }
        }
    }

    private func addEmail() {
        // Focus does not take while the alert is still up.
        DispatchQueue.main.async { emailFocused = true }
    }

    /// The system checkbox ignores `.tint` and stays system blue, so draw one
    /// in the accent color.
    private struct AccentCheckboxStyle: ToggleStyle {
        func makeBody(configuration: Configuration) -> some View {
            Button {
                configuration.isOn.toggle()
            } label: {
                HStack(spacing: 6) {
                    RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                        .fill(configuration.isOn ? VirtueBrand.accent : VirtueBrand.surface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                                .stroke(
                                    configuration.isOn ? Color.clear : VirtueBrand.border,
                                    lineWidth: 1)
                        )
                        .overlay {
                            if configuration.isOn {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 9, weight: .bold))
                                    .foregroundStyle(.white)
                            }
                        }
                        .frame(width: 14, height: 14)
                    configuration.label
                        .foregroundStyle(VirtueBrand.text)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(
                configuration.isOn ? VText.t("apple.mac.on") : VText.t("apple.mac.off"))
        }
    }

    private func send() {
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorText = VText.t("apple.mac.describe_the_issue")
            return
        }
        // Signed out with no email, there is no one to reply to (CLIENT-016).
        // Read from disk: the coordinator's flag is stale while the daemon is down.
        if contactEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !NativeBridge.isLoggedIn()
        {
            showNoEmailWarning = true
            return
        }
        submit()
    }

    private func submit() {
        let trimmedMessage = message.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedEmail = contactEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        errorText = nil
        isSending = true
        coordinator.submitBugReport(
            message: trimmedMessage,
            contactEmail: trimmedEmail.isEmpty ? nil : trimmedEmail,
            includeLogs: includeLogs
        ) { error in
            isSending = false
            if let error {
                errorText = error
                return
            }
            onSent()
        }
    }
}
