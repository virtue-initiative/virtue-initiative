using Virtue.WindowsApp.Core.Interop;
using Xunit;

namespace Virtue.WindowsApp.Tests;

public sealed class ThirdPartyNoticesTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), $"virtue-notices-{Guid.NewGuid():N}");

    public ThirdPartyNoticesTests()
    {
        Directory.CreateDirectory(_dir);
    }

    public void Dispose()
    {
        Directory.Delete(_dir, recursive: true);
    }

    // CLIENT-038: the Licenses page shows the whole file, with every section the build wrote.
    [Fact]
    public void CLIENT_038_Load_returns_the_whole_file_with_its_rust_and_nuget_sections()
    {
        var written =
            "Third party notices for Virtue for Windows\n\n" +
            "Rust crates (2)\n- serde 1.0.0\n\n" +
            "NuGet packages (1)\n- System.Numerics.Tensors 9.0.0\n\n" +
            "“quoted” text\n";
        File.WriteAllText(Path.Combine(_dir, ThirdPartyNotices.FileName), written);

        var text = ThirdPartyNotices.Load(_dir);

        Assert.Equal(written, text);
        Assert.Contains("Rust crates (", text);
        Assert.Contains("NuGet packages (", text);
    }

    // CLIENT-038: a missing or empty file shows a message, not a crash or a blank page.
    [Fact]
    public void CLIENT_038_Load_says_so_when_the_file_is_missing_or_empty()
    {
        Assert.Equal(ThirdPartyNotices.MissingText, ThirdPartyNotices.Load(_dir));

        File.WriteAllText(Path.Combine(_dir, ThirdPartyNotices.FileName), "  \n");
        Assert.Equal(ThirdPartyNotices.MissingText, ThirdPartyNotices.Load(_dir));
    }

    // CLIENT-038: the blocks the Licenses page shows together hold the whole file.
    [Fact]
    public void CLIENT_038_Blocks_hold_every_line_of_the_text_in_order()
    {
        var lines = Enumerable.Range(1, 101).Select(i => $"line {i}").ToList();
        var text = string.Join("\n", lines);

        var blocks = ThirdPartyNotices.Blocks(text, 40);

        Assert.Equal(3, blocks.Count);
        Assert.Equal(text, string.Join("\n", blocks));
        Assert.All(blocks, block => Assert.True(block.Split('\n').Length <= 40));
    }
}
