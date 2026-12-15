using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

record Entry(string Id, string Title, string? Content);
record Feed(string Title);
record Row(Entry Entries, Feed Feeds, bool Read)
{
    public override string ToString() => $"{(Read ? "  " : "● ")}{Feeds.Title}  ·  {Entries.Title}";
}
record Envelope<T>(T Data);
record Session(string Origin, string Cookie);

sealed class Reader
{
    readonly HttpClient http;
    readonly string file;
    string cookie = "";
    public string Origin { get; private set; } = "";
    public Session? UpdateSession => cookie == "" ? null : new Session(Origin, cookie);

    public Reader(string file, HttpClientHandler handler)
    {
        this.file = file;
        handler.UseCookies = false;
        handler.AllowAutoRedirect = false;
        http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(20) };
    }

    void Configure(string address)
    {
        var uri = new Uri(address, UriKind.Absolute);
        if (uri.Scheme != "https" || uri.UserInfo != "" || uri.PathAndQuery != "/" ||
            uri.Fragment != "" || address.Contains('\\')) throw new UriFormatException();
        Origin = uri.GetLeftPart(UriPartial.Authority);
    }

    void Clear()
    {
        cookie = "";
        File.Delete(file);
    }

    async Task<HttpResponseMessage> Request(string path, object? body = null)
    {
        using var req = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, Origin + path);
        req.Headers.Add("Origin", Origin);
        if (cookie != "") req.Headers.Add("Cookie", cookie);
        if (body != null) req.Content = JsonContent.Create(body);
        var res = await http.SendAsync(req);
        if (res.StatusCode == HttpStatusCode.OK) return res;
        res.Dispose();
        if (res.StatusCode == HttpStatusCode.Unauthorized)
        {
            Clear();
            throw new HttpRequestException("Unauthorized", null, HttpStatusCode.Unauthorized);
        }
        throw new HttpRequestException();
    }

    public async Task Login(string address, string password)
    {
        Configure(address);
        cookie = "";
        using var res = await Request("/better-auth/sign-in/email", new { password });
        var token = res.Headers.GetValues("Set-Cookie").First().Split(';')[0];
        if (!Regex.IsMatch(token, "^ff_session=[a-f0-9]{64}$")) throw new InvalidDataException();
        var data = JsonSerializer.SerializeToUtf8Bytes(new Session(Origin, token));
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllBytes(file, ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser));
        cookie = token;
    }

    public async Task<bool> Restore()
    {
        if (!File.Exists(file)) return false;
        var bytes = ProtectedData.Unprotect(File.ReadAllBytes(file), null, DataProtectionScope.CurrentUser);
        var saved = JsonSerializer.Deserialize<Session>(bytes)!;
        Configure(saved.Origin);
        cookie = saved.Cookie;
        using var res = await Request("/better-auth/get-session");
        return true;
    }

    public async Task<Row[]> List()
    {
        using var res = await Request("/entries", new { limit = 100 });
        return (await res.Content.ReadFromJsonAsync<Envelope<Row[]>>())!.Data;
    }

    public async Task<string> Open(string id)
    {
        if (!ulong.TryParse(id, out _)) throw new InvalidDataException();
        using var res = await Request("/entries?id=" + id);
        var row = (await res.Content.ReadFromJsonAsync<Envelope<Row>>())!.Data;
        if (row.Entries.Id != id || row.Entries.Content == null) throw new InvalidDataException();
        var text = WebUtility.HtmlDecode(Regex.Replace(row.Entries.Content, "<[^>]*>", " ",
            RegexOptions.NonBacktracking));
        using var marked = await Request("/reads", new { entryIds = new[] { id } });
        return text;
    }

    public async Task Logout()
    {
        try { using var res = await Request("/better-auth/sign-out", new { }); }
        finally { Clear(); }
    }
}
