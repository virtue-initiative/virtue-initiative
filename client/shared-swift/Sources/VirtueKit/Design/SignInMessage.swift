import SwiftUI

#if canImport(UIKit)
    import UIKit
#elseif canImport(AppKit)
    import AppKit
#endif

/// A failed sign-in, below the Sign in and Create account buttons: plain red
/// text, no banner and no icon. A screen reader announces it when it appears
/// or changes (CLIENT-004). A waiting sign-in shows what a check found the same
/// way, in a quieter color when it is not an error.
public struct SignInMessage: View {
    private let text: String
    private let color: Color

    public init(_ text: String, color: Color = VirtueBrand.bad) {
        self.text = text
        self.color = color
    }

    public var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onAppear { announce() }
            .onChange(of: text) { _ in announce() }
    }

    private func announce() {
        #if canImport(UIKit)
            UIAccessibility.post(notification: .announcement, argument: text)
        #elseif canImport(AppKit)
            NSAccessibility.post(
                element: NSApp as Any, notification: .announcementRequested,
                userInfo: [
                    .announcement: text,
                    .priority: NSAccessibilityPriorityLevel.high.rawValue,
                ])
        #endif
    }
}
