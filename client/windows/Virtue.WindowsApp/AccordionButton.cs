using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Automation.Peers;
using Microsoft.UI.Xaml.Automation.Provider;
using Microsoft.UI.Xaml.Controls;

namespace Virtue.WindowsApp;

/// <summary>
/// The header of an expandable section (CLIENT-039). It tells UI Automation
/// whether the section is expanded and lets a screen reader expand or collapse
/// it, through the ExpandCollapse pattern.
/// </summary>
public sealed class AccordionButton : Button
{
    private bool _expanded;

    public bool Expanded
    {
        get => _expanded;
        set
        {
            if (_expanded == value)
            {
                return;
            }

            _expanded = value;
            (FrameworkElementAutomationPeer.FromElement(this) as AccordionButtonPeer)?.Raise(!value, value);
        }
    }

    protected override AutomationPeer OnCreateAutomationPeer() => new AccordionButtonPeer(this);

    private sealed class AccordionButtonPeer(AccordionButton owner) : ButtonAutomationPeer(owner), IExpandCollapseProvider
    {
        public ExpandCollapseState ExpandCollapseState =>
            owner.Expanded ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed;

        public void Expand()
        {
            if (!owner.Expanded)
            {
                Toggle();
            }
        }

        public void Collapse()
        {
            if (owner.Expanded)
            {
                Toggle();
            }
        }

        public void Raise(bool oldValue, bool newValue) =>
            RaisePropertyChangedEvent(
                ExpandCollapsePatternIdentifiers.ExpandCollapseStateProperty,
                oldValue ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed,
                newValue ? ExpandCollapseState.Expanded : ExpandCollapseState.Collapsed);

        protected override object GetPatternCore(PatternInterface patternInterface) =>
            patternInterface == PatternInterface.ExpandCollapse ? this : base.GetPatternCore(patternInterface);

        private void Toggle() => ((IInvokeProvider)this).Invoke();
    }
}
