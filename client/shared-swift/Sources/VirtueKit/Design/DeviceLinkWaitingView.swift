import SwiftUI

/// What the app shows while a device link waits for approval (CLIENT-004):
/// the instruction, the code and where else it can be entered. The app adds
/// its own buttons (Open browser again, Check if approved, Cancel) in its own
/// style. `note` says what the last check found, in red if it `isError`.
public struct DeviceLinkWaitingView<Buttons: View>: View {
    private let link: DeviceLink
    private let note: String?
    private let isError: Bool
    private let buttons: Buttons

    public init(
        _ link: DeviceLink, note: String?, isError: Bool, @ViewBuilder buttons: () -> Buttons
    ) {
        self.link = link
        self.note = note
        self.isError = isError
        self.buttons = buttons()
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: VirtueSpacing.s4) {
            Text("Finish signing in in your browser.")
                .font(.title2.weight(.semibold))
                .foregroundStyle(VirtueBrand.text)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)

            // Selectable so it can be copied. The label makes a screen reader
            // say it one character at a time, not as a word.
            Text(link.userCode)
                .font(.system(size: 40, weight: .semibold, design: .monospaced))
                .foregroundStyle(VirtueBrand.text)
                .minimumScaleFactor(0.5)
                .lineLimit(1)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity)
                .padding(.vertical, VirtueSpacing.s4)
                .background(VirtueBrand.surface)
                .clipShape(RoundedRectangle(cornerRadius: VirtueRadius.card, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: VirtueRadius.card, style: .continuous)
                        .stroke(VirtueBrand.border, lineWidth: 1)
                )
                .accessibilityLabel(link.spokenCode)

            Text(link.enterInstruction)
                .foregroundStyle(VirtueBrand.textMuted)
                .fixedSize(horizontal: false, vertical: true)

            buttons

            if let note {
                SignInMessage(note, color: isError ? VirtueBrand.bad : VirtueBrand.textMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
