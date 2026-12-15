package expo.modules.follownative.updates

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import java.io.File
import java.util.concurrent.TimeUnit

private const val RESULT = "expo.modules.follownative.READER_INSTALL_RESULT"
private fun Context.installState() = getSharedPreferences("reader-installer", Context.MODE_PRIVATE)

internal class ReaderInstaller(private val context: Context) {
  private val installer = context.packageManager.packageInstaller
  private val state = context.installState()

  fun status(code: Int): String {
    if (!context.canInstallReader()) return "permission"
    val sessionId = state.getInt("session", -1)
    if (sessionId >= 0) {
      val elapsed = System.currentTimeMillis() - state.getLong("started", 0L)
      if (elapsed in 0 until TimeUnit.MINUTES.toMillis(10) && installer.getSessionInfo(sessionId) != null) {
        return "installing"
      }
      runCatching { installer.abandonSession(sessionId) }
      state.edit().remove("session").apply()
    }
    return if (Build.VERSION.SDK_INT < 31 || state.getInt("confirm", -1) == code) "confirm" else "ready"
  }

  fun commit(apk: File, code: Int, automatic: Boolean) {
    val status = status(code)
    if (status == "installing") return
    check(status == "ready" || (!automatic && status == "confirm"))
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(READER_PACKAGE)
      setSize(apk.length())
      if (Build.VERSION.SDK_INT >= 31) {
        setRequireUserAction(
          if (automatic) PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED
          else PackageInstaller.SessionParams.USER_ACTION_REQUIRED
        )
      }
    }
    val sessionId = installer.createSession(params)
    try {
      installer.openSession(sessionId).use { session ->
        session.openWrite("base.apk", 0L, apk.length()).use { output ->
          apk.inputStream().use { input -> input.copyTo(output) }
          session.fsync(output)
        }
        // Android fills in the result extras. Bind this mutable callback to one private receiver.
        val intent = Intent(context, ReaderInstallReceiver::class.java).setAction(RESULT)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val result = PendingIntent.getBroadcast(context, sessionId, intent, flags)
        check(state.edit().putInt("session", sessionId).putInt("version", code)
          .putBoolean("automatic", automatic).putLong("started", System.currentTimeMillis()).commit())
        session.commit(result.intentSender)
      }
    } catch (e: Exception) {
      runCatching { installer.abandonSession(sessionId) }
      state.edit().remove("session").putInt("confirm", code).apply()
      throw e
    }
  }
}

class ReaderInstallReceiver : BroadcastReceiver() {
  @Suppress("DEPRECATION")
  override fun onReceive(context: Context, intent: Intent) {
    if (context.packageName != READER_PACKAGE || intent.action != RESULT) return
    val state = context.installState()
    val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
    if (id < 0 || state.getInt("session", -1) != id) return
    val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
    if (status == PackageInstaller.STATUS_SUCCESS) {
      state.edit().clear().apply()
      File(context.cacheDir, "reader-update.apk").delete()
      return
    }
    if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
      // Never open a confirmation window over another app. For a background attempt,
      // remember to offer the verified package when the reader is next in the foreground.
      val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
      if (!state.getBoolean("automatic", true) && confirm != null) {
        val launched = runCatching { context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        if (launched.isSuccess) return
      }
      runCatching { context.packageManager.packageInstaller.abandonSession(id) }
    }
    state.edit().remove("session").putInt("confirm", state.getInt("version", -1)).apply()
  }
}
