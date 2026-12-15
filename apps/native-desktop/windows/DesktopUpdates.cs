using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

sealed class DesktopUpdates
{
    const string AppName = "FoloQA.exe";
    const string Helper = "InstallUpdate.exe";
    const string Pending = "update.exe";
    const string Manifest = "latest.json";
    const string Prefix = ".FoloFree-update-";
    static readonly string Folder = AppContext.BaseDirectory;
    static readonly string Store = Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.LocalApplicationData), "FoloFreeQA");
    static readonly string Disabled = Path.Combine(Store, "updates-off");
    static readonly string LastAttempt = Path.Combine(Store, "installing");
    readonly HttpClient http;

    public DesktopUpdates(HttpMessageHandler? handler = null)
    {
        http = new HttpClient(handler ?? new HttpClientHandler {
            AllowAutoRedirect = false, UseCookies = false, AutomaticDecompression = DecompressionMethods.None
        }) { Timeout = TimeSpan.FromSeconds(30) };
    }

    DateTime? checkedAt;
    CancellationTokenSource? active;
    string? ready;
    public bool Enabled { get; private set; } = !File.Exists(Disabled);
    public bool Available => DesktopRelease.PublicKey != null;
    public bool HasUpdate => ready != null;
    public string? Site => DesktopRelease.Site(Path.Combine(Folder, "Reader.json"));

    public void Enable(bool value)
    {
        Directory.CreateDirectory(Store);
        if (value) File.Delete(Disabled);
        else File.WriteAllText(Disabled, "");
        Enabled = value;
        checkedAt = null;
        if (!value) Cancel();
    }

    public void Cancel()
    {
        active?.Cancel();
        if (ready != null) Cleanup(ready);
        ready = null;
        checkedAt = null;
    }

    static void Cleanup(string stage)
    {
        try
        {
            if (!Directory.Exists(stage) || File.GetAttributes(stage).HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (string name in new[] { Manifest, Helper, Pending, "previous.bak" })
                File.Delete(Path.Combine(stage, name));
            Directory.Delete(stage);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    async Task Fetch(Session session, string file, long? expected, Stream output, CancellationToken token)
    {
        var origin = new Uri(session.Origin);
        if (origin.Scheme != "https" || origin.UserInfo != "" ||
            origin.GetLeftPart(UriPartial.Authority) != session.Origin ||
            !Regex.IsMatch(session.Cookie, @"\Aff_session=[a-f0-9]{64}\z")) throw new InvalidDataException();
        using var request = new HttpRequestMessage(HttpMethod.Get,
            session.Origin + "/local/desktop-updates/" + DesktopRelease.Platform + "/" + file);
        request.Headers.Add("Cookie", session.Cookie);
        request.Headers.Add("Accept-Encoding", "identity");
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token)
            .ConfigureAwait(false);
        long length = response.Content.Headers.ContentLength ?? 0;
        if (response.StatusCode != HttpStatusCode.OK || length <= 0 ||
            (expected.HasValue ? expected != length : length > 4096)) throw new InvalidDataException();
        await using var input = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        byte[] buffer = new byte[64 * 1024];
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(token);
        while (length > 0)
        {
            idle.CancelAfter(TimeSpan.FromSeconds(30));
            int n = await input.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, length)), idle.Token)
                .ConfigureAwait(false);
            if (n == 0) throw new EndOfStreamException();
            await output.WriteAsync(buffer.AsMemory(0, n), token).ConfigureAwait(false);
            length -= n;
        }
    }

    public async Task<string?> Check(Func<Session?> currentSession, bool manual)
    {
        if (!Available || (!manual && (!Enabled || HasUpdate))) return null;
        if (active != null) return manual ? "正在检查或下载更新…" : null;
        if (!manual && checkedAt is DateTime time && DateTime.UtcNow - time < TimeSpan.FromHours(6)
            && time <= DateTime.UtcNow) return null;
        if (currentSession() is not Session session) return manual ? "请先登录阅读器" : null;
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(45));
        active = timeout;
        string? stage = null;
        try
        {
            using var meta = new MemoryStream();
            await Fetch(session, Manifest, null, meta, timeout.Token);
            var release = DesktopRelease.Parse(meta.ToArray(), DesktopRelease.PublicKey!);
            if (currentSession() != session || timeout.IsCancellationRequested) return null;
            if (HasUpdate)
            {
                if (release.NewerThan(DesktopRelease.Current) && ReadRelease(ready!) == release)
                    return "已验证 " + release.Version + "，退出时将自动安装";
                Cleanup(ready!);
                ready = null;
            }
            if (!release.NewerThan(DesktopRelease.Current))
            {
                checkedAt = DateTime.UtcNow;
                return manual ? "已是最新版本 " + DesktopRelease.Current.ToString(3) : null;
            }
            stage = Path.Combine(Folder, Prefix + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(stage);
            await File.WriteAllBytesAsync(Path.Combine(stage, Manifest), meta.ToArray(), timeout.Token);
            string path = Path.Combine(stage, Pending);
            await using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write,
                FileShare.None, 65536, FileOptions.Asynchronous | FileOptions.SequentialScan))
                await Fetch(session, release.Sha256 + ".exe", release.Size, file, timeout.Token);
            await Task.Run(() => Validate(stage), timeout.Token);
            if (currentSession() != session || timeout.IsCancellationRequested) return null;
            ready = stage;
            stage = null;
            return "已验证 " + release.Version + "，退出时将自动安装";
        }
        catch (UnauthorizedAccessException) { return "无法写入安装目录，请将程序放在可写的文件夹后再试"; }
        catch { return manual ? "无法下载或验证更新，当前版本可继续使用" : null; }
        finally
        {
            if (stage != null) Cleanup(stage);
            active = null;
        }
    }

    static DesktopRelease ReadRelease(string stage)
    {
        string meta = Path.Combine(stage, Manifest);
        if (new FileInfo(meta).Length > 4096 || DesktopRelease.PublicKey == null) throw new InvalidDataException();
        return DesktopRelease.Parse(File.ReadAllBytes(meta), DesktopRelease.PublicKey);
    }

    static void Validate(string stage)
    {
        string next = Path.Combine(stage, Pending);
        if (File.GetAttributes(stage).HasFlag(FileAttributes.ReparsePoint)
            || File.GetAttributes(next).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        var release = ReadRelease(stage);
        if (!release.NewerThan(DesktopRelease.Current)) throw new InvalidDataException();
        release.VerifyPackage(next);
        var info = FileVersionInfo.GetVersionInfo(next);
        if (info.FileVersion != release.Version + "." + release.Build.ToString(CultureInfo.InvariantCulture)
            || info.OriginalFilename != "FoloQA.dll") throw new InvalidDataException();
    }

    // Windows locks the running executable. Only a copy of this installed reader
    // can finish a verified replacement next to itself after normal exit.
    public void OnExit()
    {
        active?.Cancel();
        if (ready == null) return;
        try
        {
            string target = Path.Combine(Folder, AppName);
            if (!string.Equals(Environment.ProcessPath, target, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException();
            Validate(ready);
            Directory.CreateDirectory(Store);
            string runner = Path.Combine(ready, Helper);
            File.Copy(target, runner, false);
            File.WriteAllText(LastAttempt, Path.GetFileName(ready));
            Process.Start(new ProcessStartInfo(runner) {
                UseShellExecute = false, WorkingDirectory = ready,
                ArgumentList = { "--finish-update", Environment.ProcessId.ToString(CultureInfo.InvariantCulture) }
            })?.Dispose();
        }
        catch { Cleanup(ready); }
    }

    static bool Recognized(string name) => Regex.IsMatch(name, @"\A\.FoloFree-update-[0-9a-f]{32}\z");

    public static int Finish(string pid)
    {
        try
        {
            string stage = Path.TrimEndingDirectorySeparator(Folder);
            if (!Recognized(Path.GetFileName(stage)) || Path.GetFileName(Environment.ProcessPath) != Helper ||
                !int.TryParse(pid, NumberStyles.None, CultureInfo.InvariantCulture, out int id) || id < 1)
                return 1;
            string target = Path.Combine(Path.GetDirectoryName(stage)!, AppName);
            try
            {
                using var parent = Process.GetProcessById(id);
                if (!parent.WaitForExit(30000)) return 1;
            }
            catch (ArgumentException) { } // Already exited.
            if (File.GetAttributes(target).HasFlag(FileAttributes.ReparsePoint)) return 1;
            using (var existing = File.OpenRead(target))
            using (var installer = File.OpenRead(Environment.ProcessPath!))
                if (!CryptographicOperations.FixedTimeEquals(SHA256.HashData(existing), SHA256.HashData(installer))) return 1;
            Validate(stage);
            File.Replace(Path.Combine(stage, Pending), target, Path.Combine(stage, "previous.bak"));
            return 0;
        }
        catch { return 1; }
    }

    public string? PreviousResult()
    {
        try
        {
            if (!Available || !File.Exists(LastAttempt)) return null;
            string name = File.ReadAllText(LastAttempt);
            if (!Recognized(name)) return null;
            string stage = Path.Combine(Folder, name);
            var release = ReadRelease(stage);
            if (File.Exists(Path.Combine(stage, Helper)))
            {
                using var closed = File.Open(Path.Combine(stage, Helper), FileMode.Open, FileAccess.Read, FileShare.None);
            }
            bool ok = release.Build == DesktopRelease.Current.Revision;
            Cleanup(stage);
            File.Delete(LastAttempt);
            return ok ? "已更新到 " + release.Version : "更新未完成，请重新检查更新";
        }
        catch { return null; }
    }
}
