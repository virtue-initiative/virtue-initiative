using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Virtue.WindowsApp.Core.Interop;

public sealed class RustInteropClient : IRustInteropClient
{
    private const string NativeLibraryName = "virtue_windows";
    private static readonly object ResolverLock = new();
    private static bool _resolverInstalled;

    public RustInteropClient()
    {
        EnsureResolverInstalled();
    }

    public void Initialize()
    {
        var error = NativeMethods.virtue_windows_init();
        ThrowIfError(error);
    }

    public void StartMonitoring()
    {
        var error = NativeMethods.virtue_windows_start_monitoring();
        ThrowIfError(error);
    }

    public void StopMonitoring()
    {
        var error = NativeMethods.virtue_windows_stop_monitoring();
        ThrowIfError(error);
    }

    public void StopMonitoringFromTrayExit()
    {
        var error = NativeMethods.virtue_windows_stop_monitoring_from_tray_exit();
        ThrowIfError(error);
    }

    public void ResumeMonitoring() => Request(CoreRequest.NoteUserStart).ThrowIfError();

    /// <summary>The monitor's own state says whether its loop runs (CLIENT-015).</summary>
    public bool IsMonitoringLoopRunning() => GetMonitorInfo().State is not ("stopped" or "error");

    public void StopMonitoringForOsSessionEnd()
    {
        var error = NativeMethods.virtue_windows_stop_monitoring_for_os_session_end();
        ThrowIfError(error);
    }

    public SessionStatusPayload GetSessionStatus() =>
        StatusPayloads.Session(GetCoreStatus(), GetMonitorInfo());

    public MonitorStatusPayload GetMonitorStatus() =>
        StatusPayloads.Monitor(GetCoreStatus(), GetMonitorInfo());

    public DeviceLinkPayload StartLink(string deviceName, string? server = null) =>
        Request(CoreRequest.StartLink(deviceName, server)).ThrowIfError().Link
        ?? throw new InvalidOperationException(CoreReply.FailedMessage);

    public void FinishLink(string deviceCode, string deviceName, string? server = null) =>
        Request(CoreRequest.FinishLink(deviceCode, deviceName, server)).ThrowIfError();

    public void Logout() => Request(CoreRequest.Logout).ThrowIfError();

    public ForceCapturePayload ForceScreenshotAndUpload()
    {
        var reply = Request(CoreRequest.ForceCapture).ThrowIfError();
        return new ForceCapturePayload(reply.Field("outcome") ?? string.Empty, reply.Field("message") ?? string.Empty);
    }

    public void ReportIssue(string message, string? contactEmail, bool includeLogs) =>
        Request(CoreRequest.ReportIssue(message, contactEmail, includeLogs)).ThrowIfError();

    /// <summary>Sends one CORE-030 request to the core and returns its reply (CLIENT-015).</summary>
    public static CoreReply Request(string requestJson) =>
        CoreReply.Parse(TakeOwnedUtf8(NativeMethods.virtue_windows_request(requestJson)), LogUnreadableReply);

    /// <summary>Appends to <c>ui-startup.log</c>, the app's own log, a reply it could not read (CLIENT-015).</summary>
    private static void LogUnreadableReply(string details)
    {
        try
        {
            Directory.CreateDirectory(AppDataDirectory.Current);
            File.AppendAllText(
                Path.Combine(AppDataDirectory.Current, "ui-startup.log"),
                $"[{DateTimeOffset.Now:O}] Could not read the core's reply: {details}{Environment.NewLine}");
        }
        catch
        {
            // A log that cannot be written must not hide the error it describes.
        }
    }

    private static CoreServiceStatus GetCoreStatus() =>
        Request(CoreRequest.Status).ThrowIfError().Status
        ?? throw new InvalidOperationException("The core replied to a status request without a status.");

    private static MonitorInfo GetMonitorInfo() =>
        ReadJsonPayload<MonitorInfo>(NativeMethods.virtue_windows_get_monitor_json());

    private static T ReadJsonPayload<T>(IntPtr pointer)
    {
        var raw = TakeOwnedUtf8(pointer);
        return RustInteropJson.DeserializePayload<T>(raw);
    }

    private static void ThrowIfError(IntPtr pointer)
    {
        if (pointer == IntPtr.Zero)
        {
            return;
        }

        var error = TakeOwnedUtf8(pointer);
        throw new InvalidOperationException(error);
    }

    private static string TakeOwnedUtf8(IntPtr pointer)
    {
        if (pointer == IntPtr.Zero)
        {
            return string.Empty;
        }

        try
        {
            return Marshal.PtrToStringUTF8(pointer) ?? string.Empty;
        }
        finally
        {
            NativeMethods.virtue_windows_free_string(pointer);
        }
    }

    private static void EnsureResolverInstalled()
    {
        lock (ResolverLock)
        {
            if (_resolverInstalled)
            {
                return;
            }

            NativeLibrary.SetDllImportResolver(typeof(RustInteropClient).Assembly, ResolveNativeLibrary);
            _resolverInstalled = true;
        }
    }

    private static IntPtr ResolveNativeLibrary(string libraryName, Assembly assembly, DllImportSearchPath? searchPath)
    {
        if (!string.Equals(libraryName, NativeLibraryName, StringComparison.Ordinal))
        {
            return IntPtr.Zero;
        }

        if (!OperatingSystem.IsWindows())
        {
            throw new PlatformNotSupportedException("The Windows interop library can only be loaded on Windows.");
        }

        var candidates = new[]
        {
            Environment.GetEnvironmentVariable("VIRTUE_WINDOWS_DLL_PATH"),
            Path.Combine(AppContext.BaseDirectory, "Payload", "virtue_windows.dll"),
            Path.Combine(AppContext.BaseDirectory, "virtue_windows.dll"),
        };

        foreach (var candidate in candidates.Where(static path => !string.IsNullOrWhiteSpace(path)))
        {
            if (File.Exists(candidate) && NativeLibrary.TryLoad(candidate!, out var handle))
            {
                return handle;
            }
        }

        return NativeLibrary.Load(NativeLibraryName, assembly, searchPath);
    }

    private static class NativeMethods
    {
        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_init();


        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_start_monitoring();

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_stop_monitoring();

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_stop_monitoring_from_tray_exit();

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_stop_monitoring_for_os_session_end();

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_get_monitor_json();

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern IntPtr virtue_windows_request(
            [MarshalAs(UnmanagedType.LPUTF8Str)] string requestJson);

        [DllImport(NativeLibraryName, CallingConvention = CallingConvention.Cdecl)]
        internal static extern void virtue_windows_free_string(IntPtr value);
    }
}
