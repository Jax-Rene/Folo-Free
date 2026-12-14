"""Exercise an installed QA APK on a disposable, English-language CI emulator."""

import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

APP = "dev.jaxrene.folo.selfhost.qa"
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
    # Stream the hierarchy into memory. Never save or log an input field.
    xml = adb("-tt", "uiautomator", "dump", "/dev/tty")
    start, end = xml.find("<hierarchy"), xml.find("</hierarchy>")
    if start < 0 or end < 0:
        return []
    return list(ET.fromstring(xml[start:end + len("</hierarchy>")]).iter("node"))


def bounds(node):
    return tuple(map(int, re.findall(r"-?\d+", node.get("bounds", ""))))


def label(node):
    return (node.get("text") or node.get("content-desc") or "").strip().casefold()


def select(nodes, resource):
    return next((n for n in nodes if n.get("resource-id", "").split("/")[-1] == resource), None)


def tap(node):
    x1, y1, x2, y2 = bounds(node)
    if x1 >= x2 or y1 >= y2:
        raise RuntimeError("Empty tap target")
    adb("input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))


def diagnostics():
    # No raw logs, window text, input values, screenshots or URLs leave the runner.
    logs = adb("logcat", "-d", "-t", "2000", "-v", "brief")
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
    known = sorted(x for x in ids if re.fullmatch(r"(?:qa|login|settings|tab|timeline)-[a-zA-Z-]+", x))
    classes = sorted({n.get("class", "") for n in nodes if n.get("package") == APP})
    print("Last screen", known, classes, flush=True)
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
    adb("am", "start", "-W", "-n", APP + "/.MainActivity", timeout=60)


def article(nodes):
    item = select(nodes, "timeline-entry-first")
    if item is not None and any("isolated article" in label(n) for n in nodes):
        return item
    return None


def paragraph(nodes):
    # The fixture uses a different list excerpt. Check positive on-screen bounds.
    if select(nodes, "timeline-entry-first") is not None:
        return None
    for node in nodes:
        if "rendered fixture paragraph" in label(node):
            x1, y1, x2, y2 = bounds(node)
            if x2 > x1 and y2 > y1:
                return node
    return None


def confirm(nodes):
    if not any("confirm sign out" in label(n) for n in nodes):
        return None
    # The confirmation overlay is above the identically labeled settings row.
    return min((n for n in nodes if label(n) == "sign out"),
               key=lambda n: bounds(n)[1], default=None)


def main():
    if os.getenv("GITHUB_ACTIONS") != "true" or not re.fullmatch(r"emulator-\d+", SERIAL):
        raise RuntimeError("Requires a disposable CI emulator")
    if adb("getprop", "ro.kernel.qemu") != "1":
        raise RuntimeError("Expected an Android emulator")
    fixture = json.loads(sys.stdin.readline())
    if not (re.fullmatch(r"https://(?:127\.0\.0\.1|localhost):\d+", fixture["origin"])
            and re.fullmatch(r"[\w.-]+@[\w.-]+", fixture["email"], re.ASCII)
            and re.fullmatch(r"[A-Za-z0-9-]{12,128}", fixture["password"])):
        raise RuntimeError("Invalid disposable fixture")

    adb("logcat", "-c")
    launch()
    fill("qa-origin", fixture["origin"])
    tap(element("qa-continue"))
    fill("login-email-input", fixture["email"])
    fill("login-password-input", fixture["password"])
    tap(element("login-submit"))
    wait("first timeline", article, timeout=75)
    print("PASS Android login and timeline", flush=True)

    launch()
    item = wait("restored timeline", article, timeout=75)
    print("PASS Android session restored", flush=True)
    tap(item)
    # EntryDetailScreen invokes useAutoMarkAsRead. The web test checks persistence.
    wait("article renderer", paragraph)
    print("PASS Android article rendered", flush=True)
    adb("input", "keyevent", "BACK")
    tap(element("tab-SettingsTabScreen"))
    element("settings-general-link")
    tap(element("settings-sign-out", scroll=True))
    tap(wait("sign-out dialog", confirm))
    element("login-email-input")
    launch()
    element("login-email-input")
    print("PASS Android signed out after force-stop", flush=True)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as exc:
        sys.exit(str(exc))
    except Exception as exc:
        sys.exit("Android interaction failed: " + type(exc).__name__)
