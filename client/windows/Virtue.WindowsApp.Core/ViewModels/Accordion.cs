namespace Virtue.WindowsApp.Core.ViewModels;

/// <summary>What every expandable section shows (CLIENT-039).</summary>
public static class Accordion
{
    /// <summary>Segoe Fluent Icons ChevronRight when collapsed, ChevronDown when expanded.</summary>
    public static string Glyph(bool expanded) => expanded ? "\uE70D" : "\uE76C";
}
