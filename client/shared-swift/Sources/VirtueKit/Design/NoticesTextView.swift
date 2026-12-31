import SwiftUI

#if canImport(AppKit)
    import AppKit

    /// Scrollable, selectable monospaced text. NSTextView lays out a file as
    /// large as the license notices (about 1 MB) lazily, which `Text` can't.
    public struct NoticesTextView: NSViewRepresentable {
        let text: String

        public init(text: String) {
            self.text = text
        }

        public func makeNSView(context: Context) -> NSScrollView {
            let scroll = NSTextView.scrollableTextView()
            scroll.drawsBackground = false
            scroll.hasVerticalScroller = true
            guard let view = scroll.documentView as? NSTextView else { return scroll }
            view.isEditable = false
            view.isSelectable = true
            view.drawsBackground = false
            view.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
            view.textColor = NSColor(VirtueBrand.text)
            view.textContainerInset = NSSize(width: 16, height: 16)
            view.setAccessibilityLabel(VText.t("apple.kit.license_notices"))
            view.string = text
            return scroll
        }

        public func updateNSView(_ scroll: NSScrollView, context: Context) {
            guard let view = scroll.documentView as? NSTextView, view.string != text else {
                return
            }
            view.string = text
        }
    }
#elseif canImport(UIKit)
    import UIKit

    /// Scrollable, selectable monospaced text. UITextView lays out a file as
    /// large as the license notices (about 1 MB) lazily, which `Text` can't.
    public struct NoticesTextView: UIViewRepresentable {
        let text: String

        public init(text: String) {
            self.text = text
        }

        public func makeUIView(context: Context) -> UITextView {
            let view = UITextView()
            view.isEditable = false
            view.isSelectable = true
            view.backgroundColor = .clear
            view.font = UIFont.monospacedSystemFont(ofSize: 12, weight: .regular)
            view.adjustsFontForContentSizeCategory = true
            view.textColor = UIColor(VirtueBrand.text)
            view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 16, right: 12)
            view.accessibilityLabel = VText.t("apple.kit.license_notices")
            view.text = text
            return view
        }

        public func updateUIView(_ view: UITextView, context: Context) {
            if view.text != text { view.text = text }
        }
    }
#endif
