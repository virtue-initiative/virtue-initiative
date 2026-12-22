namespace Virtue.WindowsApp.Core.Interop;

public interface IRustInteropClient
{
    void Initialize();
    void StartMonitoring();
    void StopMonitoring();
    void StopMonitoringFromTrayExit();
    /// <summary>Resumes monitoring the user paused (CLIENT-011).</summary>
    void ResumeMonitoring();
    /// <summary>Whether the monitoring loop is running; when not, nothing is monitoring (CLIENT-011).</summary>
    bool IsMonitoringLoopRunning();
    SessionStatusPayload GetSessionStatus();
    MonitorStatusPayload GetMonitorStatus();
    /// <param name="server">A self-hosted server address, or null for the default server (CLIENT-034).</param>
    DeviceLinkPayload StartLink(string deviceName, string? server = null);
    /// <summary>
    /// Signs in with a link the user approved. Until they have, throws a
    /// <see cref="CoreErrorException"/> with the code <c>link_pending</c> (CORE-036).
    /// </summary>
    void FinishLink(string deviceCode, string deviceName, string? server = null);
    void Logout();
    ForceCapturePayload ForceScreenshotAndUpload();
    void ReportIssue(string message, string? contactEmail, bool includeLogs);
}
