namespace Virtue.WindowsApp.Core.ViewModels;

/// <summary>
/// Keeps one input box and one view model value in step without overwriting
/// typing (CLIENT-027). The box can be ahead of the view model, since its
/// change event comes after the edit, so <see cref="Sync"/> writes the box only
/// when the view model's value changed since the two last agreed.
/// </summary>
public sealed class SyncedInput
{
    private readonly Func<string> _readValue;
    private readonly Action<string> _writeValue;
    private readonly Func<string> _readBox;
    private readonly Action<string> _writeBox;
    private string? _agreed;

    public SyncedInput(
        Func<string> readValue,
        Action<string> writeValue,
        Func<string> readBox,
        Action<string> writeBox)
    {
        _readValue = readValue;
        _writeValue = writeValue;
        _readBox = readBox;
        _writeBox = writeBox;
    }

    /// <summary>Call from the box's change event.</summary>
    public void BoxChanged()
    {
        // Recorded first: writing the value could run a sync right away.
        _agreed = _readBox();
        _writeValue(_agreed);
    }

    /// <summary>Shows the view model's value if it has changed.</summary>
    public void Sync()
    {
        var value = _readValue();
        if (value == _agreed)
        {
            return;
        }

        _agreed = value;
        if (_readBox() != value)
        {
            _writeBox(value);
        }
    }
}
