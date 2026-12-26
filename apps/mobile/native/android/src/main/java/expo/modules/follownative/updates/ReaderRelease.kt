package expo.modules.follownative.updates

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.ResponseBody
import okio.HashingSource
import okio.buffer
import okio.sink
import okio.source
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

// Use an isolated client. No shared cookies, redirects, HTTP cache or logging interceptors.
private val client by lazy {
  OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(12, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .callTimeout(45, TimeUnit.SECONDS)
    .build()
}

private class Release(val json: JSONObject) {
  val code = json.getInt("versionCode")
  val name = json.getString("versionName")
  val size = json.getLong("size")
  val digest = json.getString("sha256")

  init {
    require(json.getString("packageName") == READER_PACKAGE)
    require(code in 1..2_100_000_000 && name.matches(Regex("""\d{1,8}\.\d{1,8}\.\d{1,8}""")))
    require(size in 1..256L * 1024 * 1024 && digest.matches(Regex("[0-9a-f]{64}")))
  }

  fun result(status: String) = mapOf("status" to status, "code" to code, "name" to name, "size" to size)
}

@Suppress("DEPRECATION")
internal class ReaderRelease(private val context: Context) {
  private val pm = context.packageManager
  private val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  private val installed = pm.getPackageInfo(READER_PACKAGE, flags)
  private val network = context.getSystemService(ConnectivityManager::class.java)
  private val prefs = context.getSharedPreferences("reader-updates", Context.MODE_PRIVATE)
  private val apk = File(context.cacheDir, "reader-update.apk")

  private fun wifi(): Boolean {
    val caps = network.getNetworkCapabilities(network.activeNetwork) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) &&
      caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
  }

  private fun PackageInfo.signers() =
    if (Build.VERSION.SDK_INT >= 28) requireNotNull(signingInfo).apkContentsSigners.toSet()
    else requireNotNull(signatures).toSet()

  private fun verify(file: File, release: Release) {
    check(file.length() == release.size && release.code > installed.versionCode)
    val hash = HashingSource.sha256(file.source()).use { source ->
      source.buffer().use { it.skip(release.size) }
      source.hash.hex()
    }
    check(hash == release.digest)
    // AOSP Android 9-10 only call collectCertificates in getPackageArchiveInfo when GET_SIGNATURES is set,
    // while GET_SIGNING_CERTIFICATES is still required to populate signingInfo on API 28+.
    val archiveFlags = flags or PackageManager.GET_SIGNATURES
    val candidate = requireNotNull(pm.getPackageArchiveInfo(file.path, archiveFlags))
    check(candidate.packageName == READER_PACKAGE && candidate.versionName == release.name)
    val code = if (Build.VERSION.SDK_INT >= 28) candidate.longVersionCode else candidate.versionCode.toLong()
    check(code == release.code.toLong() && candidate.applicationInfo!!.minSdkVersion <= Build.VERSION.SDK_INT)
    val currentSigners = installed.signers()
    check(currentSigners.isNotEmpty() && candidate.signers() == currentSigners)
  }

  fun checkVersion(origin: String, cookie: String, mode: String): Map<String, Any> {
    val base = origin.toHttpUrl()
    require(base.isHttps && base.username.isEmpty() && base.password.isEmpty() && base.toString() == origin + "/")
    require(cookie.matches(Regex("""folo-selfhost\.session_token=[a-f0-9]{64}""")))
    require(mode == "auto" || mode == "manual" || mode == "metered")
    val now = System.currentTimeMillis()
    if (mode == "auto" && now - prefs.getLong("checked", 0L) in 0 until TimeUnit.MINUTES.toMillis(30)) {
      return mapOf("status" to "current")
    }

    fun <T> get(path: String, download: Boolean = false, read: (ResponseBody) -> T): T {
      val request = Request.Builder()
        .url(requireNotNull(base.resolve(path)))
        .header("x-folo-native", "android-reader-v1")
        .header("expo-origin", "folo-selfhost-qa://")
        .header("Cookie", cookie)
        .build()
      val call = client.newCall(request)
      // A full APK can take several minutes over Wi-Fi. Keep the 30s idle read timeout.
      if (download) call.timeout().timeout(45, TimeUnit.MINUTES)
      return call.execute().use { response ->
        check(response.code == 200 && response.header("x-folo-native") == "android-reader-v1")
        read(requireNotNull(response.body))
      }
    }

    val release = get("/local/android-update") { body ->
      val source = body.source()
      check(!source.request(8193))
      val manifest = JSONObject(source.readUtf8())
      if (manifest.has("release") && manifest.isNull("release")) null else Release(manifest.getJSONObject("release"))
    }
    if (release == null || release.code <= installed.versionCode) {
      apk.delete()
      prefs.edit().remove("staged").putLong("checked", now).apply()
      return mapOf("status" to "current")
    }
    prefs.edit().remove("checked").apply()
    val cached = apk.exists() && prefs.getString("staged", null) == release.json.toString()
    if (!cached) {
      if (mode != "metered" && !wifi()) return release.result("wifi")
      val partial = File(context.cacheDir, "reader-update-part.apk")
      try {
        get("/local/android-update.apk?sha256=" + release.digest, download = true) { body ->
          check(body.contentLength() == release.size)
          val input = body.source()
          partial.sink().buffer().use { output ->
            var remaining = release.size
            while (remaining > 0) {
              check(mode == "metered" || wifi())
              val count = minOf(remaining, 256L * 1024)
              output.write(input, count)
              remaining -= count
            }
            check(input.exhausted())
          }
        }
        verify(partial, release)
        check(partial.renameTo(apk))
        prefs.edit().putString("staged", release.json.toString()).apply()
      } finally {
        partial.delete()
      }
    } else {
      try {
        verify(apk, release)
      } catch (e: Exception) {
        apk.delete()
        throw e
      }
    }
    return release.result(ReaderInstaller(context).status(release.code))
  }

  fun install(code: Int, automatic: Boolean) {
    val release = Release(JSONObject(requireNotNull(prefs.getString("staged", null))))
    check(release.code == code && context.canInstallReader())
    verify(apk, release)
    ReaderInstaller(context).commit(apk, code, automatic)
  }
}
