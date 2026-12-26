package dev.jaxrene.folofree;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.net.URLConnection;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

/**
 * Pure-Java parser, validator, and login probe for canonical HTTPS root server origins.
 */
public final class ServerOrigin {
    public enum ErrorCode {
        EMPTY,
        SCHEME_NOT_HTTPS,
        CREDENTIALS_NOT_ALLOWED,
        PATH_QUERY_FRAGMENT_NOT_ALLOWED,
        INVALID_PORT,
        INVALID_HOST
    }

    public enum ProbeStatus {
        OK,
        INCOMPATIBLE_REDIRECT,
        INCOMPATIBLE_HTTP,
        INCOMPATIBLE_CONTENT,
        SERVER_ERROR,
        TLS_ERROR,
        TIMEOUT,
        DNS_ERROR,
        NETWORK_ERROR
    }

    public static final class ProbeResult {
        public final ProbeStatus status;
        public final int httpCode;

        ProbeResult(ProbeStatus status, int httpCode) {
            this.status = status;
            this.httpCode = httpCode;
        }

        public boolean isOk() {
            return status == ProbeStatus.OK;
        }

        public boolean isDefinitivelyIncompatible() {
            return status == ProbeStatus.INCOMPATIBLE_REDIRECT
                    || status == ProbeStatus.INCOMPATIBLE_HTTP
                    || status == ProbeStatus.INCOMPATIBLE_CONTENT;
        }
    }

    public static final class ParseResult {
        public final String origin;
        public final ErrorCode error;

        private ParseResult(String origin, ErrorCode error) {
            this.origin = origin;
            this.error = error;
        }

        public boolean isValid() {
            return origin != null;
        }

        static ParseResult ok(String origin) {
            return new ParseResult(origin, null);
        }

        static ParseResult fail(ErrorCode error) {
            return new ParseResult(null, error);
        }
    }

    private static final String HTTPS_PREFIX = "https://";
    private static final int DEFAULT_HTTPS_PORT = 443;
    static final int PROBE_CONNECT_TIMEOUT_MS = 8000;
    static final int PROBE_READ_TIMEOUT_MS = 8000;
    static final long PROBE_TOTAL_DEADLINE_MS = 12000L;
    static final int PROBE_MAX_BODY_BYTES = 64 * 1024;

    private ServerOrigin() {}

    /**
     * Parses and normalizes an HTTPS root origin.
     * Normalizes scheme/host case, strips default :443 and a single trailing slash.
     */
    public static ParseResult parse(String raw) {
        if (raw == null) return ParseResult.fail(ErrorCode.EMPTY);
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return ParseResult.fail(ErrorCode.EMPTY);

        if (trimmed.length() < HTTPS_PREFIX.length()
                || !trimmed.regionMatches(true, 0, HTTPS_PREFIX, 0, HTTPS_PREFIX.length())) {
            return ParseResult.fail(ErrorCode.SCHEME_NOT_HTTPS);
        }

        String rest = trimmed.substring(HTTPS_PREFIX.length());
        if (rest.isEmpty()) return ParseResult.fail(ErrorCode.INVALID_HOST);

        // Allow at most a single trailing root slash.
        if (rest.endsWith("/")) {
            rest = rest.substring(0, rest.length() - 1);
            if (rest.isEmpty()) return ParseResult.fail(ErrorCode.INVALID_HOST);
        }

        int delimiter = firstDelimiter(rest);
        String authority = delimiter == -1 ? rest : rest.substring(0, delimiter);
        if (authority.indexOf('@') != -1) {
            return ParseResult.fail(ErrorCode.CREDENTIALS_NOT_ALLOWED);
        }
        if (delimiter != -1) {
            return ParseResult.fail(ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        }

        return parseAuthority(authority);
    }

    /** Returns the canonical origin string, or null if invalid. */
    public static String normalize(String raw) {
        return parse(raw).origin;
    }

    /**
     * Checks whether candidateUrl uses HTTPS with the exact same canonical origin
     * (normalized host case and default port 443) and no credentials or backslash tricks.
     */
    public static boolean isSameOrigin(String canonicalOrigin, String candidateUrl) {
        if (canonicalOrigin == null || candidateUrl == null) return false;
        String candidateOrigin = extractOrigin(candidateUrl);
        return canonicalOrigin.equals(candidateOrigin);
    }

    /**
     * Checks whether candidateUrl matches canonicalOrigin plus an exact path
     * (no query, fragment, credentials, or extra path segments).
     */
    public static boolean isExactEndpoint(String canonicalOrigin, String candidateUrl,
                                          String expectedPath) {
        if (canonicalOrigin == null || candidateUrl == null || expectedPath == null) return false;
        if (!candidateUrl.regionMatches(true, 0, HTTPS_PREFIX, 0, HTTPS_PREFIX.length())) {
            return false;
        }
        String rest = candidateUrl.substring(HTTPS_PREFIX.length());
        int slash = rest.indexOf('/');
        if (slash <= 0) return false;
        String authority = rest.substring(0, slash);
        if (firstDelimiter(authority) != -1 || authority.indexOf('@') != -1) return false;
        ParseResult parsed = parseAuthority(authority);
        if (!parsed.isValid() || !canonicalOrigin.equals(parsed.origin)) return false;
        return expectedPath.equals(rest.substring(slash));
    }

    /**
     * Checks whether candidateUrl matches canonicalOrigin and the exact path
     * (ignoring optional query string or fragment).
     */
    public static boolean hasPath(String canonicalOrigin, String candidateUrl,
                                  String expectedPath) {
        if (canonicalOrigin == null || candidateUrl == null || expectedPath == null) return false;
        if (!candidateUrl.regionMatches(true, 0, HTTPS_PREFIX, 0, HTTPS_PREFIX.length())) {
            return false;
        }
        String rest = candidateUrl.substring(HTTPS_PREFIX.length());
        int slash = rest.indexOf('/');
        if (slash <= 0) return false;
        String authority = rest.substring(0, slash);
        if (firstDelimiter(authority) != -1 || authority.indexOf('@') != -1) return false;
        ParseResult parsed = parseAuthority(authority);
        if (!parsed.isValid() || !canonicalOrigin.equals(parsed.origin)) return false;
        String pathPart = rest.substring(slash);
        int end = pathPart.length();
        for (int i = 0; i < pathPart.length(); i++) {
            char c = pathPart.charAt(i);
            if (c == '?' || c == '#') {
                end = i;
                break;
            }
        }
        return expectedPath.equals(pathPart.substring(0, end));
    }

    /**
     * Verifies the Folo Free /login HTML markers present in v1.0.3+ and current builds
     * even when the optional nativeReader flag is disabled.
     */
    public static boolean isCompatibleLoginHtml(String html) {
        if (html == null || html.isEmpty()) return false;
        return html.contains("Folo Free")
                && html.contains("/local/app.js")
                && html.contains("id=\"login\"");
    }

    /**
     * Returns true for HTTP status codes representing transient unavailability
     * (rate limiting or server errors) rather than an incompatible server.
     */
    public static boolean isTransientHttpError(int statusCode) {
        return statusCode == 429 || statusCode >= 500;
    }

    /**
     * Performs a bounded off-main HTTPS GET /login check without credentials or redirects.
     */
    public static ProbeResult probeLogin(String canonicalOrigin) {
        String normalized = normalize(canonicalOrigin);
        if (normalized == null) {
            return new ProbeResult(ProbeStatus.INCOMPATIBLE_CONTENT, 0);
        }
        HttpsURLConnection conn = null;
        try {
            URL url = new URL(normalized + "/login");
            URLConnection raw = url.openConnection();
            if (!(raw instanceof HttpsURLConnection)) {
                return new ProbeResult(ProbeStatus.INCOMPATIBLE_CONTENT, 0);
            }
            conn = (HttpsURLConnection) raw;
            return inspectLoginConnection(conn, PROBE_CONNECT_TIMEOUT_MS,
                    PROBE_READ_TIMEOUT_MS, PROBE_TOTAL_DEADLINE_MS, PROBE_MAX_BODY_BYTES);
        } catch (SocketTimeoutException e) {
            return new ProbeResult(ProbeStatus.TIMEOUT, 0);
        } catch (SSLException e) {
            return new ProbeResult(ProbeStatus.TLS_ERROR, 0);
        } catch (UnknownHostException e) {
            return new ProbeResult(ProbeStatus.DNS_ERROR, 0);
        } catch (IOException e) {
            return new ProbeResult(ProbeStatus.NETWORK_ERROR, 0);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static ProbeResult inspectLoginConnection(HttpURLConnection conn,
                                              int connectTimeoutMs,
                                              int readTimeoutMs,
                                              long totalDeadlineMs,
                                              int maxBytes) throws IOException {
        conn.setRequestMethod("GET");
        conn.setInstanceFollowRedirects(false);
        conn.setUseCaches(false);
        conn.setDoInput(true);
        conn.setConnectTimeout(connectTimeoutMs);
        conn.setReadTimeout(readTimeoutMs);
        conn.setRequestProperty("Accept", "text/html");
        conn.setRequestProperty("Cache-Control", "no-cache");

        long deadlineNanos = System.nanoTime() + totalDeadlineMs * 1_000_000L;
        int code = conn.getResponseCode();
        if (code >= 300 && code < 400) {
            return new ProbeResult(ProbeStatus.INCOMPATIBLE_REDIRECT, code);
        }
        if (isTransientHttpError(code)) {
            return new ProbeResult(ProbeStatus.SERVER_ERROR, code);
        }
        if (code >= 400 && code < 500) {
            return new ProbeResult(ProbeStatus.INCOMPATIBLE_HTTP, code);
        }
        if (code != HttpURLConnection.HTTP_OK) {
            return new ProbeResult(ProbeStatus.INCOMPATIBLE_HTTP, code);
        }

        String contentType = conn.getContentType();
        if (contentType != null && !isHtmlContentType(contentType)) {
            return new ProbeResult(ProbeStatus.INCOMPATIBLE_CONTENT, code);
        }

        try (InputStream in = conn.getInputStream()) {
            String body = readBoundedUtf8(in, maxBytes, deadlineNanos);
            if (!isCompatibleLoginHtml(body)) {
                return new ProbeResult(ProbeStatus.INCOMPATIBLE_CONTENT, code);
            }
            return new ProbeResult(ProbeStatus.OK, code);
        }
    }

    static boolean isHtmlContentType(String contentType) {
        if (contentType == null) return false;
        int semi = contentType.indexOf(';');
        String mime = (semi == -1 ? contentType : contentType.substring(0, semi))
                .trim().toLowerCase(Locale.ROOT);
        return "text/html".equals(mime) || "application/xhtml+xml".equals(mime);
    }

    static String readBoundedUtf8(InputStream in, int maxBytes, long deadlineNanos)
            throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(maxBytes, 4096));
        byte[] buf = new byte[4096];
        int remaining = maxBytes;
        while (remaining > 0) {
            if (System.nanoTime() > deadlineNanos) {
                throw new SocketTimeoutException("Probe deadline exceeded");
            }
            int toRead = Math.min(buf.length, remaining);
            int n = in.read(buf, 0, toRead);
            if (n == -1) break;
            out.write(buf, 0, n);
            remaining -= n;
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String extractOrigin(String url) {
        if (!url.regionMatches(true, 0, HTTPS_PREFIX, 0, HTTPS_PREFIX.length())) {
            return null;
        }
        String rest = url.substring(HTTPS_PREFIX.length());
        int end = rest.length();
        for (int i = 0; i < rest.length(); i++) {
            char c = rest.charAt(i);
            if (c == '\\') return null;
            if (c == '/' || c == '?' || c == '#') {
                end = i;
                break;
            }
        }
        if (end == 0) return null;
        String authority = rest.substring(0, end);
        if (authority.indexOf('@') != -1) return null;
        return parseAuthority(authority).origin;
    }

    private static ParseResult parseAuthority(String authority) {
        if (authority.isEmpty()) return ParseResult.fail(ErrorCode.INVALID_HOST);
        for (int i = 0; i < authority.length(); i++) {
            char c = authority.charAt(i);
            if (c <= 0x20 || c >= 0x7f) {
                return ParseResult.fail(ErrorCode.INVALID_HOST);
            }
        }
        if (authority.indexOf('[') != -1 || authority.indexOf(']') != -1) {
            return ParseResult.fail(ErrorCode.INVALID_HOST);
        }

        String hostPart;
        int port = DEFAULT_HTTPS_PORT;
        int colon = authority.indexOf(':');
        if (colon != -1) {
            if (authority.indexOf(':', colon + 1) != -1) {
                return ParseResult.fail(ErrorCode.INVALID_PORT);
            }
            hostPart = authority.substring(0, colon);
            if (hostPart.isEmpty()) {
                return ParseResult.fail(ErrorCode.INVALID_HOST);
            }
            port = parsePort(authority.substring(colon + 1));
            if (port == -1) {
                return ParseResult.fail(ErrorCode.INVALID_PORT);
            }
        } else {
            hostPart = authority;
        }

        String host = hostPart.toLowerCase(Locale.ROOT);
        if (!isValidHost(host)) {
            return ParseResult.fail(ErrorCode.INVALID_HOST);
        }

        String canonical = port == DEFAULT_HTTPS_PORT
                ? HTTPS_PREFIX + host
                : HTTPS_PREFIX + host + ":" + port;

        try {
            URI uri = new URI(canonical);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null
                    || uri.getRawUserInfo() != null) {
                return ParseResult.fail(ErrorCode.INVALID_HOST);
            }
        } catch (URISyntaxException e) {
            return ParseResult.fail(ErrorCode.INVALID_HOST);
        }
        return ParseResult.ok(canonical);
    }

    private static int firstDelimiter(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '/' || c == '\\' || c == '?' || c == '#') {
                return i;
            }
        }
        return -1;
    }

    private static int parsePort(String portPart) {
        int len = portPart.length();
        if (len == 0 || len > 5 || portPart.charAt(0) == '0') return -1;
        int value = 0;
        for (int i = 0; i < len; i++) {
            char c = portPart.charAt(i);
            if (c < '0' || c > '9') return -1;
            value = value * 10 + (c - '0');
        }
        return value >= 1 && value <= 65535 ? value : -1;
    }

    private static boolean isValidHost(String host) {
        int len = host.length();
        if (len == 0 || len > 253) return false;
        if (host.charAt(0) == '.' || host.charAt(len - 1) == '.') return false;

        int labelCount = 0;
        boolean allLabelsDigits = true;
        boolean lastLabelAllDigits = false;
        int start = 0;

        while (start < len) {
            int dot = host.indexOf('.', start);
            int end = dot == -1 ? len : dot;
            int labelLen = end - start;
            if (labelLen == 0 || labelLen > 63) return false;
            if (host.charAt(start) == '-' || host.charAt(end - 1) == '-') return false;

            boolean labelDigits = true;
            for (int i = start; i < end; i++) {
                char c = host.charAt(i);
                boolean digit = c >= '0' && c <= '9';
                boolean lower = c >= 'a' && c <= 'z';
                if (!digit && !lower && c != '-') return false;
                if (!digit) labelDigits = false;
            }
            if (!labelDigits) allLabelsDigits = false;
            lastLabelAllDigits = labelDigits;
            labelCount++;
            start = dot == -1 ? len : dot + 1;
        }

        if (allLabelsDigits) {
            return labelCount == 4 && isValidIpv4(host);
        }
        return !lastLabelAllDigits;
    }

    private static boolean isValidIpv4(String host) {
        int parts = 0;
        int start = 0;
        int len = host.length();
        while (start < len) {
            int dot = host.indexOf('.', start);
            int end = dot == -1 ? len : dot;
            int partLen = end - start;
            if (partLen == 0 || partLen > 3) return false;
            if (partLen > 1 && host.charAt(start) == '0') return false;
            int value = 0;
            for (int i = start; i < end; i++) {
                char c = host.charAt(i);
                if (c < '0' || c > '9') return false;
                value = value * 10 + (c - '0');
            }
            if (value > 255) return false;
            parts++;
            start = dot == -1 ? len : dot + 1;
        }
        return parts == 4;
    }
}
