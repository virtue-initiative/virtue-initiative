import SwiftUI

#if canImport(UIKit)
    import UIKit
#elseif canImport(AppKit)
    import AppKit
#endif

/// A failed sign-in, below the Sign in and Create account buttons: plain red
/// text, no banner and no icon. A screen reader announces it when it appears
/// or changes (CLIENT-004).
public struct SignInMessage: View {
    private let text: String

    public init(_ text: String) {
        self.text = text
    }

    public var body: some View {
        Text(text)
            .font(.subheadline)
            .foregroundStyle(VirtueBrand.bad)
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
