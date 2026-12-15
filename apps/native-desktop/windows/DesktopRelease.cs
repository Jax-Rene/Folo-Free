using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

sealed record DesktopRelease(string Channel, string Version, int Build, long Size, string Sha256, string Signature)
{
    public const string Platform = "windows-x64";
    const int MaxSize = 256 * 1024 * 1024;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    internal static readonly string? PublicKey = Assembly.GetExecutingAssembly()
        .GetCustomAttributes<AssemblyMetadataAttribute>().SingleOrDefault(a => a.Key == "FoloUpdatePublicKey")?.Value;
    internal static readonly Version Current = Assembly.GetExecutingAssembly().GetName().Version!;

    internal static void VerifySignature(string key, string signature, params string[] parts)
    {
        using var signer = ECDsa.Create();
        byte[] bytes = Convert.FromBase64String(key);
        signer.ImportSubjectPublicKeyInfo(bytes, out int used);
        if (used != bytes.Length || signer.KeySize != 256 ||
            !signer.VerifyData(Encoding.UTF8.GetBytes(string.Join("\n", parts) + "\n"),
                Convert.FromBase64String(signature), HashAlgorithmName.SHA256,
                DSASignatureFormat.Rfc3279DerSequence)) throw new InvalidDataException();
    }

    internal static DesktopRelease Parse(byte[] data, string key)
    {
        if (data.Length > 4096) throw new InvalidDataException();
        var release = JsonSerializer.Deserialize<DesktopRelease>(data, Json) ?? throw new InvalidDataException();
        if (release.Channel != Platform || release.Size is <= 0 or > MaxSize ||
            release.Build is <= 0 or >= 1_000_000_000 ||
            !Regex.IsMatch(release.Version, @"\A[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z") ||
            !Regex.IsMatch(release.Sha256, @"\A[0-9a-f]{64}\z")) throw new InvalidDataException();
        VerifySignature(key, release.Signature, "FoloFree/update/1", release.Channel, release.Version,
            release.Build.ToString(CultureInfo.InvariantCulture), release.Size.ToString(CultureInfo.InvariantCulture), release.Sha256);
        return release;
    }

    internal bool NewerThan(Version current) =>
        Build > current.Revision && new Version(Version) >= new Version(current.Major, current.Minor, current.Build);

    internal void VerifyPackage(string file)
    {
        using var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length != Size || !CryptographicOperations.FixedTimeEquals(
            SHA256.HashData(stream), Convert.FromHexString(Sha256))) throw new InvalidDataException();
    }

    sealed record Profile(string Channel, string Origin, string Helper, string Signature);

    internal static string? Site(string path)
    {
        if (PublicKey == null || !File.Exists(path)) return null;
        try
        {
            if (new FileInfo(path).Length > 4096) return null;
            var profile = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(path), Json);
            if (profile == null || profile.Channel != Platform || profile.Helper != "-") return null;
            var url = new Uri(profile.Origin);
            if (url.Scheme != "https" || url.UserInfo.Length != 0 ||
                profile.Origin != url.GetLeftPart(UriPartial.Authority)) return null;
            VerifySignature(PublicKey, profile.Signature, "FoloFree/site/1", Platform, profile.Origin, profile.Helper);
            return profile.Origin;
        }
        catch { return null; }
    }
}
