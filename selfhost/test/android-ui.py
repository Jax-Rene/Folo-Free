"""Exercise an installed QA APK on a disposable, English-language CI emulator."""

import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

APP = "dev.jaxrene.folo.selfhost.reader"
SERIAL = os.environ.get("ANDROID_SERIAL", "emulator-5554")


def adb(*args, stdin="", timeout=20):
    result = subprocess.run(
        ["adb", "-s", SERIAL, "shell", *args],
        input=stdin, capture_output=True, text=True, errors="replace", timeout=timeout,
    )
    if result.returncode:
        raise RuntimeError("ADB command failed")
    return result.stdout.strip()


def screen():
    # A WebView update can detach a node while Android's hierarchy dumper
    # walks its children. Retry only this read, never a tap or form submission.
    for attempt in range(3):
        try:
            return visible_nodes()
        except (RuntimeError, subprocess.TimeoutExpired, ET.ParseError):
            if attempt == 2:
                raise RuntimeError("Could not read Android screen after 3 attempts") from None
            print("Retrying Android screen read", flush=True)
            time.sleep(0.5)


def visible_nodes():
    # Stream the hierarchy into memory. Never save or log an input field.
    xml = adb("-tt", "uiautomator", "dump", "/dev/tty")
    start, end = xml.find("<hierarchy"), xml.find("</hierarchy>")
    if start < 0 or end < start:
        raise RuntimeError("Incomplete Android hierarchy")
    hierarchy = ET.fromstring(xml[start:end + len("</hierarchy>")])
    # Android may expose the prior screen or a clipped settings row with
    # zero-size bounds during a transition. Wait for actual controls instead.
    return [node for node in hierarchy.iter("node") if visible(node)]


def bounds(node):
    return tuple(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))


def visible(node):
    rect = bounds(node)
    return (len(rect) == 4 and rect[2] > max(0, rect[0]) and rect[3] > max(0, rect[1])
            and node.get("visible-to-user") != "false")


def label(node):
    return (node.get("text") or node.get("content-desc") or "").strip().casefold()


def select(nodes, resource):
    return next((n for n in nodes if n.get("resource-id", "").split("/")[-1] == resource), None)


def tap(node):
    x1, y1, x2, y2 = bounds(node)
    if x1 >= x2 or y1 >= y2:
        raise RuntimeError("Empty tap target")
    adb("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def boot_diagnostics():
    # Called only on first launch before typing any fixture data into the app.
    pid = adb("pidof", APP, "||", "true")
    if not pid.isdigit():
        print("No live QA process", flush=True)
        return
    logs = adb("logcat", "-d", "--pid", pid, "-v", "brief")
    tags = re.findall(r"^[A-Z]/([a-zA-Z0-9._-]+)", logs, re.M)
    print("Startup tags", sorted(set(tags))[:90], flush=True)
    seen = set()
    for line in logs.splitlines():
        if not re.search(r"^[EFW]/|ReactNative|^./Expo|^./SoLoader", line):
            continue
        if re.search(r"key|token|auth|password|cookie|address=|credential|secret|://|@[^0-9]", line, re.I):
            continue
        # Only short words, identifiers and numeric locations, no literals or paths.
        words = re.findall(r"(?<![\w/-])[a-zA-Z_.]{2,30}(?![\w/-])|\b\d{1,8}:\d{1,8}\b", line)
        summary = " ".join(words[:24])
        if summary and summary not in seen and len(seen) < 65:
            print("Startup event", summary, flush=True)
            seen.add(summary)
    views = adb("dumpsys", "activity", "top")
    print("Native surface", re.findall(r"ReactSurfaceView\{[^\n}]*?([0-9]+,[0-9]+-[0-9]+,[0-9]+)", views), flush=True)
    threads = adb("ps", "-T", "-p", pid, "-o", "NAME,STAT", "||", "true")
    print("Threads", re.findall(r"(?:mqt_\w+|create_react\w*|js_thread\w*|ReactNative\w*)\s+\w+", threads)[:12], flush=True)


def reader_diagnostics(pid):
    # Collect only crash categories, method names and bytecode offsets, never
    # application log messages or UI text. The process may already have exited.
    history = adb("dumpsys", "activity", "exit-info", APP)
    print("Exit categories", re.findall(r"reason=\d+ \([A-Z_ ]+\)", history)[:8], flush=True)
    for record in history.split("ApplicationExitInfo #")[1:10]:
        if ("process=" + APP + " ") not in record.replace("\n", " "):
            continue
        print("App exit", re.findall(r"(?:pid|reason|status|subreason|pss|rss)=\d+(?: \([A-Z_ ]+\))?", record), flush=True)
    events = adb("logcat", "-b", "events", "-d", "-v", "brief")
    print("Lifecycle", re.findall(
        r"\b(am_[a-z_]+).*?" + re.escape(APP) + r"\b", events)[-26:], flush=True)
    reasons = ("dependency", "lmkd", "background restricted", "low memory", "renderer",
               "stop ", "force-stop", "webview", "updated", "crash", "empty", "binder")
    for line in events.splitlines():
        if APP in line and ("am_kill" in line or "am_crash" in line):
            providers = re.findall(r"\b(?:com\.android|com\.google|android|org\.chromium)\.[a-zA-Z.]+", line)
            print("Activity event", [k for k in reasons if k in line.lower()], providers, flush=True)
    logs = adb("logcat", "-b", "all", "-d", "-v", "brief")
    if pid.isdigit():
        logs = "\n".join(line for line in logs.splitlines() if "(" + pid + ")" in line.replace(" ", ""))
    crash = adb("logcat", "-b", "crash", "-d", "-v", "brief")
    markers = ("SIGABRT", "SIGSEGV", "SIGILL", "SIGTRAP", "SIGBUS", "SIGKILL",
               "FATAL", "Abort message", "chromium", "libwebview", "WebView",
               "onRenderProcessGone", "renderer process", "aw_browser_terminator",
               "OutOfMemoryError", "lowmemorykiller", "EGL_BAD", "GPU process",
               "Invalid URL", "Network request failed", "is not a function",
               "Cannot read property", "mounting", "libhermes", "libreactnative",
               "Reanimated", "Fabric", "JNI DETECTED", "libc++", "libhwui")
    print("Crash markers", [m for m in markers if m in logs or m in crash], flush=True)
    methods = re.findall(r"\bat ((?:android|java|com|org|expo)\.[a-zA-Z0-9_.$]+)\(", crash)
    print("Crash frames", methods[:12], flush=True)
    print("Native frames", re.findall(r"#\d+ pc [a-f0-9]+\s+\S*?/(lib[\w.]+\.so)", crash)[:16], flush=True)
    print("JS offsets", re.findall(r"(?:bundle:|@|address at )\d+:\d+", logs + crash)[:12], flush=True)
    print("Crash types", sorted(set(re.findall(
        r"\b[\w.]+(?:Error|Exception)\b", logs + crash)))[:20], flush=True)


def diagnostics():
    # No raw logs, window text, input values, screenshots or URLs leave the runner.
    logs = adb("logcat", "-d", "-v", "brief", "ReactNativeJS:V", "AndroidRuntime:E", "ReactNative:E", "'*:S'")
    print("Process present", bool(adb("pidof", APP, "||", "true")), flush=True)
    faults = re.findall(r"\b(?:[a-zA-Z0-9_.]+(?:Exception|Error)|SIG[A-Z]{3,7})\b", logs)
    frames = re.findall(r"(?:index\.android\.bundle:|@|address at )\d+:\d+", logs)
    identifiers = re.findall(
        r"(?:Cannot find native module |Property |Cannot read property |Unable to resolve module )"
        r"['\"]([A-Za-z_.-]{1,35})['\"]", logs)
    events = ("ReactNativeJS", "FATAL EXCEPTION", "Unable to load script", "has not been registered",
              "Unable to start activity", "is not a function", "Running \"main\"", "ANR in " + APP,
              "Failed to load", "Unable to create", "ViewManager", "SoLoader", "SplashScreen")
    print("Runtime", sorted(set(faults))[-24:], frames[:10], identifiers[:8], flush=True)
    print("Events", [event for event in events if event in logs], flush=True)
    views = adb("dumpsys", "activity", "top")
    print("View classes", sorted(set(re.findall(
        r"\b((?:com\.facebook|android\.widget|expo\.modules)[.A-Za-z0-9_$]+)\{", views)))[:45], flush=True)


def wait(step, match, timeout=45, scroll=False):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        nodes = screen()
        for node in nodes:
            if node.get("package") != APP and (
                node.get("resource-id", "").endswith("/permission_deny_button")
                or label(node) in ("wait", "got it", "not now")
            ):
                tap(node)
                break
        else:
            app = [n for n in nodes if n.get("package") == APP]
            target = match(app)
            if target is not None:
                return target
            if scroll and app:
                x, y = (max(bounds(n)[i] for n in app) for i in (2, 3))
                adb("input", "swipe", str(x // 2), str(y * 3 // 4),
                    str(x // 2), str(y // 4), "400")
        time.sleep(0.4)
    # Only known test IDs and class names, never view text, XML or screenshots.
    ids = {n.get("resource-id", "").split("/")[-1] for n in nodes}
    known = sorted(x for x in ids if re.fullmatch(r"(?:qa|login|settings|tab|timeline|reader)-[a-zA-Z-]+", x))
    classes = sorted({n.get("class", "") for n in nodes if n.get("package") == APP})
    print("Last screen", known, classes, flush=True)
    for node in nodes:
        if (label(node) in ("sign out", "cancel", "confirm sign out")
                or node.get("resource-id", "").endswith("settings-sign-out")):
            print("Dialog controls", bounds(node), node.get("clickable"), flush=True)
    diagnostics()
    raise RuntimeError("Timeout at " + step)


def element(resource, **options):
    return wait(resource, lambda nodes: select(nodes, resource), **options)


def fill(resource, value):
    tap(element(resource))
    time.sleep(0.5)
    # Keep fixture credentials out of process arguments and error messages.
    adb("-T", stdin=f"input text '{value}'\n")
    if "mInputShown=true" in adb("dumpsys", "input_method"):
        adb("input", "keyevent", "BACK")
        time.sleep(0.4)


def launch():
    adb("am", "force-stop", APP)
    # Let the old renderer and system services detach before the cold start.
    time.sleep(3)
    if adb("pidof", "-s", APP, "||", "true"):
        raise RuntimeError("QA process did not stop")
    adb("am", "start", "-W", "-n", APP + "/.MainActivity", timeout=60)
    time.sleep(3)


def article(nodes):
    item = select(nodes, "timeline-entry-first")
    if item is not None and any("isolated article" in label(n) for n in nodes):
        return item
    return None


def article_text(nodes, text):
    # The fixture uses a different list excerpt. Check positive on-screen bounds.
    if select(nodes, "timeline-entry-first") is not None:
        return None
    for node in nodes:
        if text in label(node):
            x1, y1, x2, y2 = bounds(node)
            if x2 > x1 and y2 > y1:
                return node
    return None


def choose_language(action, option):
    def trigger(nodes):
        button = select(nodes, "reader-" + action)
        if button is None:
            return None
        # Android's picker exposes the selected language next to each button.
        _, top, right, bottom = bounds(button)
        return min((n for n in nodes if label(n) == "english"
                    and bounds(n)[0] >= right and top <= bounds(n)[1] < bottom),
                   key=lambda n: bounds(n)[0], default=None)

    def find_option(nodes):
        target = next((n for n in nodes if label(n) == option), None)
        if target is not None:
            return target
        # With three-button navigation the bottom sheet fits only four rows.
        # Swipe inside the list, not on the reader behind it.
        if any(label(n) == "select an option" for n in nodes):
            menu = next((n for n in nodes if n.get("class") == "android.widget.ScrollView"), None)
            if menu is not None:
                left, top, right, bottom = bounds(menu)
                x = str((left + right) // 2)
                inset = (bottom - top) // 4
                adb("input", "swipe", x, str(bottom - inset), x, str(top + inset), "500")
        return None

    tap(wait(action + " language", trigger))
    tap(wait(action + " language option", find_option))
    wait(action + " selected", lambda nodes: article_text(nodes, option)
         if select(nodes, "reader-" + action) is not None else None)


def fixture_body(nodes, translated=True):
    # WebView accessibility can lag behind the pixels when the article changes
    # in place. Read only the synthetic article and never store or log the frame.
    if (select(nodes, "reader-translation") is None
            or article_text(nodes, "isolated article") is None
            or any(n.get("class") == "android.widget.EditText" for n in nodes)):
        return None
    if (article_text(nodes, "translated heading zh-cn") is not None) != translated:
        return None
    frame = subprocess.run(["adb", "-s", SERIAL, "exec-out", "screencap", "-p"],
                           capture_output=True, check=True, timeout=15)
    result = subprocess.run(["tesseract", "stdin", "stdout", "-l", "eng", "--psm", "6"],
                            input=frame.stdout, capture_output=True, check=True, timeout=15)
    text = re.sub(rb"[^a-z]", b"", result.stdout.lower())
    original = b"renderedfixtureparagraph" in text
    translation = b"translatedbodyzhcn" in text
    print("Fixture body visible", original, "translation visible", translation, flush=True)
    if original and (translation if translated else b"translatedbody" not in text):
        return True
    return None


def bilingual_reading():
    # Set both preferences before inserting a second title shifts the controls.
    choose_language("summary", "日本語")
    summary = "isolated fixture summary ja"
    wait("Japanese summary", lambda nodes: article_text(nodes, summary))
    print("PASS Android summary language changed", flush=True)
    choose_language("translation", "简体中文")
    tap(element("reader-translation"))
    wait("translated title", lambda nodes: article_text(nodes, "translated heading zh-cn"))
    wait("independent languages", lambda nodes: fixture_body(nodes)
         if article_text(nodes, summary) is not None else None)
    print("PASS Android language selection and bilingual title and paragraph", flush=True)
    tap(element("reader-translation"))
    wait("original text", lambda nodes: fixture_body(nodes, translated=False))
    wait("independent summary", lambda nodes: article_text(nodes, summary))
    print("PASS Android original restored with summary intact", flush=True)
    tap(element("reader-translation"))
    wait("cached translation", fixture_body)
    print("PASS Android bilingual text restored from cache", flush=True)


def confirm(nodes):
    if not any("confirm sign out" in label(n) or "sure you want to sign out" in label(n) for n in nodes):
        return None
    # The confirmation overlay is above the identically labeled settings row.
    return min((n for n in nodes if label(n) == "sign out"),
               key=lambda n: bounds(n)[1], default=None)


def password_form():
    element("login-password-input")
    nodes = screen()
    fields = [n for n in nodes if n.get("class") == "android.widget.EditText" and n.get("package") == APP]
    if len(fields) != 1 or fields[0].get("password") != "true" or select(nodes, "login-email-input") is not None:
        raise RuntimeError("Expected only one masked password field")


def main():
    if os.getenv("GITHUB_ACTIONS") != "true" or not re.fullmatch(r"emulator-\d+", SERIAL):
        raise RuntimeError("Requires a disposable CI emulator")
    if adb("getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("Expected an Android emulator")
    fixture = json.loads(sys.stdin.readline())
    if not (re.fullmatch(r"https://(?:127\.0\.0\.1|localhost):\d+", fixture["origin"])
            and re.fullmatch(r"[A-Za-z0-9-]{12,128}", fixture["password"])):
        raise RuntimeError("Invalid disposable fixture")

    adb("logcat", "-G", "8M", "||", "true")
    adb("logcat", "-c")
    launch()
    try:
        element("qa-origin", timeout=65)
    except RuntimeError:
        boot_diagnostics()
        raise
    fill("qa-origin", fixture["origin"])
    tap(element("qa-continue"))
    password_form()
    fill("login-password-input", fixture["password"])
    tap(element("login-submit"))
    wait("first timeline", article, timeout=75)
    print("PASS Android login and timeline", flush=True)

    launch()
    wait("restored timeline", article, timeout=75)
    time.sleep(3)
    pid = adb("pidof", "-s", APP, "||", "true")
    print("Reader process before tap", pid.isdigit(), flush=True)
    # EntryDetailScreen invokes useAutoMarkAsRead. Check sign-out independently
    # even if this stage fails, and propagate the failure to CI afterwards.
    render_failed = False
    try:
        if not pid.isdigit():
            raise RuntimeError("No restored reader process")
        restored = wait("stable timeline", article)
        print("PASS Android session restored", flush=True)
        tap(restored)
        wait("AI summary", lambda nodes: article_text(nodes, "isolated fixture summary"))
        print("PASS Android AI summary rendered", flush=True)
        wait("article renderer", lambda nodes: article_text(nodes, "rendered fixture paragraph"))
        print("PASS Android article rendered", flush=True)
        bilingual_reading()
        adb("input", "keyevent", "BACK")
    except RuntimeError as error:
        render_failed = True
        print("Reader check failed", str(error), flush=True)
        reader_diagnostics(pid)
        launch()
    time.sleep(1)
    tap(element("tab-SettingsTabScreen"))
    element("settings-general-link")
    # A partly visible row can still be behind the floating tab bar.
    row = element("settings-sign-out", scroll=True)
    x, y = (max(bounds(n)[i] for n in screen() if n.get("package") == APP) for i in (2, 3))
    if bounds(row)[3] > y * 0.78:
        adb("input", "swipe", str(x // 2), str(y * 2 // 3), str(x // 2), str(y // 3), "500")
        time.sleep(1)
    tap(element("settings-sign-out", scroll=True))
    time.sleep(1)
    tap(wait("sign-out dialog", confirm))
    password_form()
    launch()
    password_form()
    print("PASS Android signed out after force-stop", flush=True)
    if render_failed:
        raise RuntimeError("Android article renderer check failed")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.exit(str(exc))
    except Exception as exc:
        sys.exit("Android interaction failed: " + type(exc).__name__)
