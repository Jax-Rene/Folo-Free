"""Scan QA release inputs and payloads without logging their contents."""
import json
import re
from pathlib import Path


# jose includes the PEM opening label as a literal for parsing. Private keys
# have a base64 payload following the label, including in escaped JS strings.
PEM = rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----"
# Better Auth uses this sentinel to *parse* root-relative URLs and removes it
# before returning. It is never a server setting. Ignore exactly one declaration
# in that dependency and its one pooled string in the compiled Hermes bundle.
PARSER_ORIGIN = b"https://better-auth.invalid"
PARSER_PATH = "/node_modules/@better-auth/core/dist/utils/url.mjs"
PARSER_DECL = b'const URL_REFERENCE_ORIGIN = "' + PARSER_ORIGIN + b'";'
RULES = {
    "reserved origin": re.compile(rb"https?://[a-z0-9.-]+[.]invalid", re.I),
    "private key": re.compile(PEM + rb"(?:\s|\\[rn])+[A-Za-z0-9+/]{16,}"),
    "analytics": re.compile(rb"phc_[A-Za-z0-9]{25,}"),
    "cloud API": re.compile(rb"AIza[A-Za-z0-9_-]{35}"),
    # The binary string pool can concatenate unrelated words, including the
    # end of 'mask-' or 'task-'. Also check each original Metro source below.
    "service API": re.compile(rb"(?<![a-zA-Z0-9])sk-[a-zA-Z0-9_-]{32,}"),
}


def check(data, kind):
    if kind == "assets/index.android.bundle":
        data = data.replace(PARSER_ORIGIN, b"", 1)
    elif kind.endswith(PARSER_PATH):
        data = data.replace(PARSER_DECL, b"", 1)
    for rule, pattern in RULES.items():
        if pattern.search(data):
            raise SystemExit(f"Unexpected {rule} pattern in {kind}")


def regression():
    # Synthetic strings are assembled at runtime and never written to disk.
    body = b"A" * 40
    label = PEM.split(b"(")[0] + b"PRIVATE KEY-----"
    check(label + b" " + b"mask-" + body, "parser literals")
    check(PARSER_DECL, PARSER_PATH)
    for data, location in ((PARSER_DECL, "client"), (PARSER_ORIGIN, PARSER_PATH),
                           (PARSER_ORIGIN * 2, "assets/index.android.bundle")):
        try:
            check(data, location)
        except SystemExit:
            continue
        raise SystemExit("The parser exception was too broad")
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
    check((root / "generated/assets/react/release/index.android.bundle").read_bytes(), "assets/index.android.bundle")
    sm = json.loads((root / "intermediates/sourcemaps/react/release/index.android.bundle.packager.map").read_bytes())
    sources = sm.get("sourcesContent") or []
    if not any(sources):
        raise SystemExit("Missing Metro source content")
    for i, content in enumerate(sources):
        if content:
            source = sm["sources"][i]
            kind = PARSER_PATH if source.endswith(PARSER_PATH) else f"Metro source #{i}"
            check(content.encode(), kind)
    print("Verified QA scanner regressions, Android bundle and Metro sources")
