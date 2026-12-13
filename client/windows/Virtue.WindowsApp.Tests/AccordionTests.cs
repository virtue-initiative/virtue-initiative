using Virtue.WindowsApp.Core.ViewModels;
using Xunit;

namespace Virtue.WindowsApp.Tests;

public sealed class AccordionTests
{
    // CLIENT-039: a collapsed section shows a right arrow and an expanded one a
    // down arrow (Segoe Fluent Icons ChevronRight and ChevronDown).
    [Fact]
    public void Glyph_PointsRightWhenCollapsedAndDownWhenExpanded()
    {
        Assert.Equal("\uE76C", Accordion.Glyph(false));
        Assert.Equal("\uE70D", Accordion.Glyph(true));
    }
}
