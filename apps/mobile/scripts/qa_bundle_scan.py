"""Scan QA release inputs and payloads without logging their contents."""
import json
import re
from pathlib import Path


# jose includes the PEM opening label as a literal for parsing. Private keys
# have a base64 payload following the label, including in escaped JS strings.
PEM = rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"
RULES = {
    "reserved origin": re.compile(rb"https?://[a-z0-9.-]+[.]invalid\b", re.I),
    "private key": re.compile(PEM + rb"(?:\s|\\[rn])+[A-Za-z0-9+/]{16,}"),
    "analytics": re.compile(rb"phc_[A-Za-z0-9]{25,}"),
    "cloud API": re.compile(rb"AIza[A-Za-z0-9_-]{35}"),
    # The binary string pool can concatenate unrelated words, including the
    # end of 'mask-' or 'task-'. Also check each original Metro source below.
    "service API": re.compile(rb"(?<![a-zA-Z0-9])sk-[a-zA-Z0-9_-]{32,}"),
}


def check(data, kind):
    for rule, pattern in RULES.items():
        if pattern.search(data):
            raise SystemExit(f"Unexpected {rule} pattern in {kind}")


def regression():
    # Synthetic strings are assembled at runtime and never written to disk.
    body = b"A" * 40
    label = PEM.split(b"(")[0] + b"PRIVATE KEY-----"
    check(label + b" " + b"mask-" + body, "parser literals")
    for payload in (label + b"\n" + body, label + b"\\n" + body, b"sk-" + body,
                    b"sk-proj-" + body, b"phc_" + body, b"AIza" + body,
                    b"https://" + b"example.invalid"):
        try:
            check(payload, "scanner test")
        except SystemExit:
            continue
        raise SystemExit("QA scanner missed a synthetic test case")


if __name__ == "__main__":
    regression()
    root = Path("android/app/build")
    check((root / "generated/assets/react/release/index.android.bundle").read_bytes(), "Android bundle")
    sm = json.loads((root / "intermediates/sourcemaps/react/release/index.android.bundle.packager.map").read_bytes())
    sources = sm.get("sourcesContent") or []
    if not any(sources):
        raise SystemExit("Missing Metro source content")
    for i, content in enumerate(sources):
        if content:
            check(content.encode(), f"Metro source #{i}")
    print("Verified QA scanner regressions, Android bundle and Metro sources")
