#if DEBUG
using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;

static class Fixture
{
    public static async Task Run()
    {
        var data = JsonSerializer.Deserialize<System.Collections.Generic.Dictionary<string,string>>(Console.In.ReadToEnd())!;
        var handler = new HttpClientHandler();
        handler.ServerCertificateCustomValidationCallback = (req, cert, _, _) =>
            req.RequestUri?.Host == "127.0.0.1" && cert != null &&
            Convert.ToBase64String(cert.RawData) == data["cert"];
        var client = new Reader(Path.Combine(Path.GetTempPath(), Guid.Parse(data["scope"]) + ".bin"), handler);
        string origin = data["origin"];
        switch (data["phase"])
        {
            case "login":
                try { await client.Login("http://127.0.0.1", ""); throw new InvalidDataException(); }
                catch (UriFormatException) { }
                try { await client.Login(origin, "redirect"); throw new InvalidDataException(); }
                catch (HttpRequestException) { }
                try { await client.Login(origin, "wrong"); throw new InvalidDataException(); }
                catch (HttpRequestException ex) when (ex.StatusCode == HttpStatusCode.Unauthorized) { }
                await client.Login(origin, data["password"]);
                break;
            case "resume":
                if (!await client.Restore() || client.Origin != origin) throw new InvalidDataException();
                var rows = await client.List();
                if (rows.Length != 1 || rows[0].Read || rows[0].Entries.Title != "Isolated article" ||
                    !(await client.Open(rows[0].Entries.Id)).Contains("Rendered fixture paragraph") ||
                    !(await client.List())[0].Read) throw new InvalidDataException();
                await client.Logout();
                break;
            default:
                if (await client.Restore()) throw new InvalidDataException();
                break;
        }
    }
}
#endif
