import SwiftUI
import VirtueKit

/// "Report an Issue" screen, pushed from the menu. Ported from the Mac/Windows clients' report-issue
/// dialogs: a message box, an optional contact email (pre-filled when signed
/// in), and an opt-out "include logs" toggle with the same disclosure text.
struct ReportBugSheet: View {
    @ObservedObject var coordinator: MonitoringCoordinator
    let onSent: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var message: String = ""
    @State private var contactEmail: String = ""
    @State private var includeLogs = true
    @State private var isSending = false
    @State private var errorText: String?
    @State private var showNoEmailWarning = false
    @FocusState private var emailFocused: Bool

    var body: some View {
        Form {
            Section {
                TextEditor(text: $message)
                    .frame(height: 120)
                    .overlay(alignment: .topLeading) {
                        if message.isEmpty {
                            Text(VText.t("common.describe_issue"))
                                .foregroundStyle(VirtueBrand.textMuted)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                        }
                    }
            } header: {
                Text(VText.t("common.what_happened"))
            }

            Section {
                TextField(VText.t("common.email"), text: $contactEmail)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .focused($emailFocused)
            } header: {
                Text(VText.t("common.contact_email_optional"))
            }

            Section {
                Toggle(VText.t("common.attach_logs"), isOn: $includeLogs)
            } footer: {
                Text(
                    VText.t("common.logs_explainer")
                )
            }

            if let errorText {
                Section {
                    Text(errorText)
                        .foregroundStyle(VirtueBrand.bad)
                }
            }

            Section {
                Button(isSending ? VText.t("common.sending") : VText.t("apple.kit.send_report"))
                {
                    send()
                }
                .buttonStyle(IOSButtonStyle(prominent: true, fullWidth: true, capsule: true))
                .disabled(
                    isSending || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                )
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
        }
        .scrollContentBackground(.hidden)
        .background(VirtueBrand.bg)
        .navigationTitle(VText.t("apple.kit.report_an_issue"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(isSending)
        .alert(
            VText.t("common.report_no_email"),
            isPresented: $showNoEmailWarning
        ) {
            Button(VText.t("apple.kit.add_email"), role: .cancel) {
                // Focus does not take while the alert is still up.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { emailFocused = true }
            }
            Button(VText.t("apple.kit.send_anyway")) { submit() }
        }
        .onAppear {
            if contactEmail.isEmpty {
                contactEmail = coordinator.coreStatus?.accountEmail ?? ""
            }
        }
    }

    private func send() {
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorText = VText.t("common.describe_issue_required")
            return
        }
        // Signed out with no email, there is no one to reply to (CLIENT-016).
        if contactEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !coordinator.loggedIn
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
            dismiss()
            onSent()
        }
    }
}
