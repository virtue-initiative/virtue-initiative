using Virtue.WindowsApp.Core.ViewModels;
using Xunit;

namespace Virtue.WindowsApp.Tests;

// CLIENT-027: a refresh never overwrites typing in the sign-in form, and a
// value the app changes still reaches its field.
public sealed class SyncedInputTests
{
    private sealed class Field
    {
        private readonly SyncedInput _input;
        public string Value = string.Empty;
        public string Box = string.Empty;

        public Field()
        {
            _input = new SyncedInput(() => Value, v => Value = v, () => Box, v => Box = v);
            _input.Sync();
        }

        /// <summary>A keypress whose change event has not been raised yet.</summary>
        public void Press(char key) => Box += key;
        public void RaiseChanged() => _input.BoxChanged();
        public void Sync() => _input.Sync();
    }

    [Fact]
    public void SyncBeforeTheChangeEvent_KeepsTheNewestKey()
    {
        var field = new Field();
        field.Press('a');
        field.RaiseChanged();

        field.Press('b');
        field.Sync();

        Assert.Equal("ab", field.Box);
        field.RaiseChanged();
        field.Sync();
        Assert.Equal("ab", field.Box);
        Assert.Equal("ab", field.Value);
    }

    [Fact]
    public void SyncBeforeTheFirstChangeEvent_KeepsTheFirstKey()
    {
        var field = new Field();

        field.Press('a');
        field.Sync();

        Assert.Equal("a", field.Box);
    }

    [Fact]
    public void ValueTheAppChanges_ReachesTheBox()
    {
        var field = new Field();

        field.Value = "sam@example.com";
        field.Sync();
        Assert.Equal("sam@example.com", field.Box);

        field.Value = string.Empty;
        field.Sync();
        Assert.Equal(string.Empty, field.Box);
    }

    [Fact]
    public void TypedValueTheAppThenClears_ReachesTheBox()
    {
        var field = new Field();
        field.Press('p');
        field.RaiseChanged();

        field.Value = string.Empty;
        field.Sync();

        Assert.Equal(string.Empty, field.Box);
    }
}
