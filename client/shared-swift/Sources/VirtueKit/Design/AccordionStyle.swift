import SwiftUI

/// CLIENT-039: the look every expandable section shares. The label comes
/// first, then an arrow in the muted label color that points right when the
/// section is collapsed and down when it is open. A tap anywhere on the label
/// or arrow toggles it.
///
/// Use it with `DisclosureGroup(...)` and `.disclosureGroupStyle(AccordionStyle())`.
public struct AccordionStyle: DisclosureGroupStyle {
    public init() {}

    public func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.15)) {
                    configuration.isExpanded.toggle()
                }
            } label: {
                HStack(spacing: 6) {
                    configuration.label
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(VirtueBrand.textMuted)
                .padding(.vertical, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .pointingHandCursor()
            .accessibilityValue(
                configuration.isExpanded
                    ? VText.t("apple.kit.expanded") : VText.t("apple.kit.collapsed")
            )
            .accessibilityHint(
                configuration.isExpanded
                    ? VText.t("apple.kit.collapses_section") : VText.t("apple.kit.expands_section"))

            if configuration.isExpanded {
                configuration.content
            }
        }
    }
}
