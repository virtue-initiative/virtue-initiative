using System.Text;

namespace Virtue.WindowsApp.Core.Interop;

/// <summary>
/// The third party notices file the package carries next to the executable
/// (CLIENT-038), shown under "Licenses" in the window menu (CLIENT-027).
/// </summary>
public static class ThirdPartyNotices
{
    public const string FileName = "THIRD_PARTY_NOTICES.txt";

    public const string MissingText =
        "The license notices are missing from this install. Reinstall Virtue to get them back.";

    /// <summary>
    /// The text in blocks of at most <paramref name="linesPerBlock"/> lines. One
    /// text box can't draw all of the file: the end of it, past about 130,000
    /// pixels, stays blank. Blocks go in a virtualized list instead.
    /// </summary>
    public static IReadOnlyList<string> Blocks(string text, int linesPerBlock = 40)
    {
        var lines = text.Replace("\r\n", "\n").Split('\n');
        var blocks = new List<string>();
        for (var i = 0; i < lines.Length; i += linesPerBlock)
        {
            blocks.Add(string.Join("\n", lines.Skip(i).Take(linesPerBlock)));
        }

        return blocks;
    }

    /// <summary>The whole file in <paramref name="directory"/>, or <see cref="MissingText"/> when it can't be read.</summary>
    public static string Load(string directory)
    {
        try
        {
            var text = File.ReadAllText(Path.Combine(directory, FileName), new UTF8Encoding(false));
            return string.IsNullOrWhiteSpace(text) ? MissingText : text;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return MissingText;
        }
    }
}
