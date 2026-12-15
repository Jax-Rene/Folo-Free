package expo.modules.follownative.updates

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal const val READER_PACKAGE = "dev.jaxrene.folo.selfhost.reader"
private val operation = Mutex()

internal fun Context.canInstallReader(): Boolean =
  packageName == READER_PACKAGE &&
    (Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls())

class ReaderUpdateModule : Module() {
  private val context: Context get() = requireNotNull(appContext.reactContext).applicationContext.also {
    check(it.packageName == READER_PACKAGE)
  }

  override fun definition() = ModuleDefinition {
    Name("ReaderUpdates")

    Function("canInstall") { context.canInstallReader() }

    AsyncFunction("openSettings") {
      val activity = requireNotNull(appContext.currentActivity)
      val uri = Uri.parse("package:" + context.packageName)
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, uri))
    }

    AsyncFunction("check") Coroutine { origin: String, cookie: String, mode: String ->
      withContext(Dispatchers.IO) {
        operation.withLock { ReaderRelease(context).checkVersion(origin, cookie, mode) }
      }
    }

    AsyncFunction("install") Coroutine { versionCode: Int, automatic: Boolean ->
      withContext(Dispatchers.IO) {
        operation.withLock { ReaderRelease(context).install(versionCode, automatic) }
      }
    }
  }
}
