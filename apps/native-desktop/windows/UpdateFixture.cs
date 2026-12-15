#if UPDATE_FIXTURE
using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

// Only compiled into the old app in the disposable Windows replacement test.
sealed class UpdateFixture(string directory) : HttpMessageHandler
{
    static readonly Session Demo = new("https://fixture.invalid", "ff_session=" + new string('a', 64));
    int calls;
    bool damaged;

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        var file = request.RequestUri ?? throw new InvalidDataException();
        if (file.GetLeftPart(UriPartial.Authority) != Demo.Origin ||
            !file.AbsolutePath.StartsWith("/local/desktop-updates/windows-x64/", StringComparison.Ordinal) ||
            request.Headers.GetValues("Cookie").Single() != Demo.Cookie) throw new InvalidDataException();
        calls++;
        var bytes = File.ReadAllBytes(Path.Combine(directory, Path.GetFileName(file.AbsolutePath)));
        if (damaged && file.AbsolutePath.EndsWith(".exe", StringComparison.Ordinal)) bytes[^1] ^= 1;
        return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });
    }

    public static async Task Run(string root)
    {
        var transport = new UpdateFixture(root);
        var updates = new DesktopUpdates(transport);
        if (!updates.Available || DesktopRelease.Current.Revision != 1) throw new InvalidDataException();
        var data = File.ReadAllBytes(Path.Combine(root, "latest.json"));
        var release = DesktopRelease.Parse(data, DesktopRelease.PublicKey!);
        if (release.NewerThan(new Version(0,1,1,2)) || release.NewerThan(new Version(0,1,2,3)))
            throw new InvalidDataException();
        var changed = System.Text.Encoding.UTF8.GetString(data).Replace("0.1.1", "0.1.2");
        bool rejected = false;
        try { DesktopRelease.Parse(System.Text.Encoding.UTF8.GetBytes(changed), DesktopRelease.PublicKey!); }
        catch (InvalidDataException) { rejected = true; }
        if (!rejected) throw new InvalidDataException();

        await updates.Check(() => null, false);
        if (transport.calls != 0) throw new InvalidDataException();
        updates.Enable(false);
        await updates.Check(() => Demo, false);
        if (transport.calls != 0) throw new InvalidDataException();
        updates.Enable(true);
        transport.damaged = true;
        await updates.Check(() => Demo, false);
        if (transport.calls != 2 || updates.HasUpdate) throw new InvalidDataException();
        transport.damaged = false;
        await updates.Check(() => Demo, false);
        if (transport.calls != 4 || !updates.HasUpdate) throw new InvalidDataException();
        File.WriteAllText(Path.Combine(root, "downloaded"), "verified");
        updates.OnExit();
    }
}
#endif
