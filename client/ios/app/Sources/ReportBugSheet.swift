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
                            Text("Describe the issue")
                                .foregroundStyle(VirtueBrand.textMuted)
                                .padding(.top, 8)
                                .padding(.leading, 5)
                                .allowsHitTesting(false)
                        }
                    }
            } header: {
                Text("What happened?")
            }

            Section {
                TextField("Email", text: $contactEmail)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .focused($emailFocused)
            } header: {
                Text("Contact email (optional)")
            }

            Section {
                Toggle("Attach logs from the last two days", isOn: $includeLogs)
            } footer: {
                Text(
                    "Includes timestamps, monitoring status, and error messages. "
                        + "No screenshots or window titles are included. Known tokens are redacted automatically."
                )
            }

            if let errorText {
                Section {
                    Text(errorText)
                        .foregroundStyle(VirtueBrand.bad)
                }
            }

            Section {
                Button(isSending ? "Sending…" : "Send Report") {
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
        .navigationTitle("Report an Issue")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(isSending)
        .alert(
            "We can't reply to you without your email address.",
            isPresented: $showNoEmailWarning
        ) {
            Button("Add Email", role: .cancel) {
                // Focus does not take while the alert is still up.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { emailFocused = true }
            }
            Button("Send Anyway") { submit() }
        }
        .onAppear {
            if contactEmail.isEmpty {
                contactEmail = coordinator.coreStatus?.accountEmail ?? ""
            }
        }
    }

    private func send() {
        guard !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            errorText = "Please describe the issue."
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
