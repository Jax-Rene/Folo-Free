package dev.jaxrene.folofree;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Standalone plain-Java regression test for ServerOrigin (no Android SDK or JUnit required).
 * Compile and run with:
 *   javac -encoding UTF-8 -source 8 -target 8 -Xlint:all,-options,-deprecation -Werror \
 *       -d /tmp/server-origin-test ServerOrigin.java ServerOriginTest.java && \
 *   java -cp /tmp/server-origin-test dev.jaxrene.folofree.ServerOriginTest
 */
public final class ServerOriginTest {
    private static int passed = 0;

    private ServerOriginTest() {}

    public static void main(String[] args) throws Exception {
        testValidOrigins();
        testRejectedOrigins();
        testOriginPinning();
        testExactEndpoint();
        testHasPath();
        testLoginHtmlCompatibility();
        testHtmlContentType();
        testTransientHttpError();
        testReadBoundedUtf8();
        testProbeLoginConnection();
        System.out.println("ServerOriginTest OK (" + passed + " checks)");
    }

    private static void testValidOrigins() {
        assertValid("https://reader.example.com", "https://reader.example.com");
        assertValid("  HTTPS://Reader.Example.COM/  ", "https://reader.example.com");
        assertValid("https://reader.example.com:443", "https://reader.example.com");
        assertValid("https://READER.EXAMPLE.COM:443/", "https://reader.example.com");
        assertValid("https://reader.example.com:8443", "https://reader.example.com:8443");
        assertValid("https://Reader.Example.Com:8443/", "https://reader.example.com:8443");
        assertValid("https://reader.example.com:1", "https://reader.example.com:1");
        assertValid("https://reader.example.com:65535", "https://reader.example.com:65535");
        assertValid("https://192.168.1.10:8443", "https://192.168.1.10:8443");
        assertValid("https://127.0.0.1:443/", "https://127.0.0.1");
        assertValid("https://0.0.0.0:4443", "https://0.0.0.0:4443");
        assertValid("https://localhost:8443", "https://localhost:8443");
        assertValid("https://a-1.b-2.example.com", "https://a-1.b-2.example.com");
        assertValid("https://123.example.com", "https://123.example.com");
        assertValid("https://xn--bcher-kva.example", "https://xn--bcher-kva.example");
    }

    private static void testRejectedOrigins() {
        assertInvalid(null, ServerOrigin.ErrorCode.EMPTY);
        assertInvalid("", ServerOrigin.ErrorCode.EMPTY);
        assertInvalid("   ", ServerOrigin.ErrorCode.EMPTY);

        assertInvalid("http://reader.example.com", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);
        assertInvalid("http://reader.example.com:443", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);
        assertInvalid("ftp://reader.example.com", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);
        assertInvalid("javascript:alert(1)", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);
        assertInvalid("reader.example.com", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);
        assertInvalid("https:reader.example.com", ServerOrigin.ErrorCode.SCHEME_NOT_HTTPS);

        assertInvalid("https://user@reader.example.com", ServerOrigin.ErrorCode.CREDENTIALS_NOT_ALLOWED);
        assertInvalid("https://user:pass@reader.example.com:8443", ServerOrigin.ErrorCode.CREDENTIALS_NOT_ALLOWED);
        assertInvalid("https://@reader.example.com", ServerOrigin.ErrorCode.CREDENTIALS_NOT_ALLOWED);
        assertInvalid("https://user@reader.example.com/mobile", ServerOrigin.ErrorCode.CREDENTIALS_NOT_ALLOWED);

        assertInvalid("https://reader.example.com/mobile", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com//", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com/@user", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com?a=1", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com/?a=1", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com?", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com#top", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com/#top", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);
        assertInvalid("https://reader.example.com\\path", ServerOrigin.ErrorCode.PATH_QUERY_FRAGMENT_NOT_ALLOWED);

        assertInvalid("https://reader.example.com:", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:0", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:0443", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:65536", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:99999999999999999999", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:-443", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:+443", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:abc", ServerOrigin.ErrorCode.INVALID_PORT);
        assertInvalid("https://reader.example.com:443:8443", ServerOrigin.ErrorCode.INVALID_PORT);

        assertInvalid("https://", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https:///", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://:443", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://.example.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://example.com.", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://a..b.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://-example.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://example-.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://a.-b.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://a.b-.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://exa_mple.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://bad host.com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://example.com /", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://example.com\nfoo", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://999.999.999.999", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://127.0.0.256", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://01.2.3.4", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://1.2.3", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://12345", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://foo.123", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://[::1]", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://[invalid", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://\u4f8b.jp", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://" + repeat('a', 64) + ".com", ServerOrigin.ErrorCode.INVALID_HOST);
        assertInvalid("https://" + repeatLabel(5, 50) + ".com", ServerOrigin.ErrorCode.INVALID_HOST);
    }

    private static void testOriginPinning() {
        String defaultOrigin = "https://reader.example.com";
        assertTrue(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com/mobile"));
        assertTrue(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com"));
        assertTrue(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com:443/mobile"));
        assertTrue(ServerOrigin.isSameOrigin(defaultOrigin, "HTTPS://READER.EXAMPLE.COM/manage"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com:8443/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "http://reader.example.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com.evil.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://user@reader.example.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com@evil.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com\\@evil.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "https://reader.example.com /mobile"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "javascript:alert(1)"));
        assertFalse(ServerOrigin.isSameOrigin(defaultOrigin, "file:///etc/passwd"));

        String customPortOrigin = "https://reader.example.com:8443";
        assertTrue(ServerOrigin.isSameOrigin(customPortOrigin, "https://reader.example.com:8443/mobile"));
        assertTrue(ServerOrigin.isSameOrigin(customPortOrigin, "https://READER.EXAMPLE.COM:8443/manage"));
        assertFalse(ServerOrigin.isSameOrigin(customPortOrigin, "https://reader.example.com/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(customPortOrigin, "https://reader.example.com:84430/mobile"));
        assertFalse(ServerOrigin.isSameOrigin(customPortOrigin, "http://reader.example.com:8443/mobile"));
    }

    private static void testExactEndpoint() {
        String defaultOrigin = "https://reader.example.com";
        assertTrue(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com/manage", "/manage"));
        assertTrue(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com:443/manage", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com/manage?x=1", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com/manage#top", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com/manage/sub", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "https://reader.example.com /manage", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "http://reader.example.com/manage", "/manage"));
        assertFalse(ServerOrigin.isExactEndpoint(defaultOrigin, "https://evil.com/manage", "/manage"));

        String customPortOrigin = "https://reader.example.com:8443";
        assertTrue(ServerOrigin.isExactEndpoint(
                customPortOrigin,
                "https://reader.example.com:8443/subscriptions/export",
                "/subscriptions/export"));
        assertFalse(ServerOrigin.isExactEndpoint(
                customPortOrigin,
                "https://reader.example.com/subscriptions/export",
                "/subscriptions/export"));
    }

    private static void testHasPath() {
        String defaultOrigin = "https://reader.example.com";
        assertTrue(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com/login", "/login"));
        assertTrue(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com:443/login", "/login"));
        assertTrue(ServerOrigin.hasPath(defaultOrigin, "HTTPS://READER.EXAMPLE.COM/login?next=%2Fmobile", "/login"));
        assertTrue(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com/login#top", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com/login/sub", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com/login2", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com:8443/login", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "http://reader.example.com/login", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://user@reader.example.com/login", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://reader.example.com\\@evil.com/login", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, "https://evil.com/login", "/login"));
        assertFalse(ServerOrigin.hasPath(defaultOrigin, null, "/login"));

        String customPortOrigin = "https://reader.example.com:8443";
        assertTrue(ServerOrigin.hasPath(customPortOrigin, "https://reader.example.com:8443/login?r=1", "/login"));
        assertFalse(ServerOrigin.hasPath(customPortOrigin, "https://reader.example.com/login", "/login"));
    }

    private static void testLoginHtmlCompatibility() {
        String currentLoginHtml = "<!doctype html><html lang=\"zh-CN\"><head>"
                + "<title>Folo Free \u00b7 \u767b\u5f55</title>"
                + "<script defer src=\"/local/app.js\"></script></head>"
                + "<body class=\"login\"><main><form id=\"login\">"
                + "<div class=\"brand\">Folo Free</div></form></main></body></html>";
        assertTrue(ServerOrigin.isCompatibleLoginHtml(currentLoginHtml));

        // v1.0.3+ minimal markers without any nativeReader flag or custom header.
        String minimalV103 = "<title>Folo Free</title><script src=\"/local/app.js\"></script><form id=\"login\"></form>";
        assertTrue(ServerOrigin.isCompatibleLoginHtml(minimalV103));

        assertFalse(ServerOrigin.isCompatibleLoginHtml(null));
        assertFalse(ServerOrigin.isCompatibleLoginHtml(""));
        assertFalse(ServerOrigin.isCompatibleLoginHtml("<html><title>Welcome to nginx!</title></html>"));
        assertFalse(ServerOrigin.isCompatibleLoginHtml("<title>Other</title><script src=\"/local/app.js\"></script><form id=\"login\"></form>"));
        assertFalse(ServerOrigin.isCompatibleLoginHtml("<title>Folo Free</title><script src=\"/app.js\"></script><form id=\"login\"></form>"));
        assertFalse(ServerOrigin.isCompatibleLoginHtml("<title>Folo Free</title><script src=\"/local/app.js\"></script><form id=\"signin\"></form>"));
    }

    private static void testHtmlContentType() {
        assertTrue(ServerOrigin.isHtmlContentType("text/html"));
        assertTrue(ServerOrigin.isHtmlContentType("text/html; charset=utf-8"));
        assertTrue(ServerOrigin.isHtmlContentType("  TEXT/HTML ; charset=UTF-8 "));
        assertTrue(ServerOrigin.isHtmlContentType("application/xhtml+xml; charset=utf-8"));
        assertFalse(ServerOrigin.isHtmlContentType(null));
        assertFalse(ServerOrigin.isHtmlContentType(""));
        assertFalse(ServerOrigin.isHtmlContentType("text/plain"));
        assertFalse(ServerOrigin.isHtmlContentType("application/json; charset=utf-8"));
        assertFalse(ServerOrigin.isHtmlContentType("image/png"));
        assertFalse(ServerOrigin.isHtmlContentType("text/html-custom"));
    }

    private static void testTransientHttpError() {
        assertTrue(ServerOrigin.isTransientHttpError(429));
        assertTrue(ServerOrigin.isTransientHttpError(500));
        assertTrue(ServerOrigin.isTransientHttpError(502));
        assertTrue(ServerOrigin.isTransientHttpError(503));
        assertTrue(ServerOrigin.isTransientHttpError(504));
        assertFalse(ServerOrigin.isTransientHttpError(200));
        assertFalse(ServerOrigin.isTransientHttpError(302));
        assertFalse(ServerOrigin.isTransientHttpError(400));
        assertFalse(ServerOrigin.isTransientHttpError(401));
        assertFalse(ServerOrigin.isTransientHttpError(403));
        assertFalse(ServerOrigin.isTransientHttpError(404));
        assertFalse(ServerOrigin.isTransientHttpError(428));
        assertFalse(ServerOrigin.isTransientHttpError(499));
    }

    private static void testReadBoundedUtf8() throws Exception {
        long future = System.nanoTime() + 10_000_000_000L;
        byte[] small = "Folo Free".getBytes(StandardCharsets.UTF_8);
        String smallOut = ServerOrigin.readBoundedUtf8(new ByteArrayInputStream(small), 64, future);
        assertTrue("Folo Free".equals(smallOut));

        byte[] large = repeat('x', 20000).getBytes(StandardCharsets.UTF_8);
        CountingInputStream counting = new CountingInputStream(new ByteArrayInputStream(large));
        String capped = ServerOrigin.readBoundedUtf8(counting, 1024, future);
        assertTrue(capped.length() == 1024);
        assertTrue(counting.bytesRead == 1024);

        boolean timedOut = false;
        try {
            ServerOrigin.readBoundedUtf8(
                    new ByteArrayInputStream(small), 64, System.nanoTime() - 1L);
        } catch (SocketTimeoutException expected) {
            timedOut = true;
        }
        assertTrue(timedOut);
    }

    private static void testProbeLoginConnection() throws Exception {
        String validHtml = "<!doctype html><title>Folo Free</title>"
                + "<script defer src=\"/local/app.js\"></script><form id=\"login\"></form>";

        StubHttpURLConnection okConn = new StubHttpURLConnection(
                200, "text/html; charset=utf-8", validHtml.getBytes(StandardCharsets.UTF_8));
        ServerOrigin.ProbeResult ok = ServerOrigin.inspectLoginConnection(
                okConn, 8000, 8000, 12000L, 65536);
        assertTrue(ok.isOk());
        assertFalse(ok.isDefinitivelyIncompatible());
        assertTrue(ok.httpCode == 200);
        assertTrue("GET".equals(okConn.getRequestMethod()));
        assertFalse(okConn.getInstanceFollowRedirects());
        assertFalse(okConn.getUseCaches());
        assertTrue(okConn.getConnectTimeout() == 8000);
        assertTrue(okConn.getReadTimeout() == 8000);
        assertFalse(okConn.headers.containsKey("cookie"));
        assertFalse(okConn.headers.containsKey("authorization"));
        assertTrue(okConn.headers.size() == 2);

        StubHttpURLConnection wrongHtml = new StubHttpURLConnection(
                200, "text/html", "<html><body>Hello world</body></html>".getBytes(StandardCharsets.UTF_8));
        ServerOrigin.ProbeResult wrongContent = ServerOrigin.inspectLoginConnection(
                wrongHtml, 8000, 8000, 12000L, 65536);
        assertTrue(wrongContent.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_CONTENT);
        assertTrue(wrongContent.isDefinitivelyIncompatible());

        // Non-HTML responses must fail before reading the body.
        StubHttpURLConnection jsonConn = new StubHttpURLConnection(
                200, "application/json", validHtml.getBytes(StandardCharsets.UTF_8));
        ServerOrigin.ProbeResult jsonRes = ServerOrigin.inspectLoginConnection(
                jsonConn, 8000, 8000, 12000L, 65536);
        assertTrue(jsonRes.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_CONTENT);
        assertTrue(jsonConn.stream.bytesRead == 0);

        // Redirects must never be followed and are classified as incompatible.
        for (int redirectCode : new int[]{301, 302, 303, 307, 308}) {
            StubHttpURLConnection redirConn = new StubHttpURLConnection(
                    redirectCode, "text/html", validHtml.getBytes(StandardCharsets.UTF_8));
            ServerOrigin.ProbeResult redirRes = ServerOrigin.inspectLoginConnection(
                    redirConn, 8000, 8000, 12000L, 65536);
            assertTrue(redirRes.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_REDIRECT);
            assertTrue(redirRes.httpCode == redirectCode);
            assertTrue(redirRes.isDefinitivelyIncompatible());
            assertTrue(redirConn.stream.bytesRead == 0);
        }

        // 4xx responses are classified as incompatible without reading body.
        for (int clientCode : new int[]{400, 401, 403, 404}) {
            StubHttpURLConnection clientConn = new StubHttpURLConnection(
                    clientCode, "text/html", validHtml.getBytes(StandardCharsets.UTF_8));
            ServerOrigin.ProbeResult clientRes = ServerOrigin.inspectLoginConnection(
                    clientConn, 8000, 8000, 12000L, 65536);
            assertTrue(clientRes.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_HTTP);
            assertTrue(clientRes.httpCode == clientCode);
            assertTrue(clientRes.isDefinitivelyIncompatible());
            assertTrue(clientConn.stream.bytesRead == 0);
        }

        // 429 and 5xx responses are transient unavailability, not definitive incompatibility.
        for (int transientCode : new int[]{429, 500, 502, 503}) {
            StubHttpURLConnection serverConn = new StubHttpURLConnection(
                    transientCode, "text/html", validHtml.getBytes(StandardCharsets.UTF_8));
            ServerOrigin.ProbeResult serverRes = ServerOrigin.inspectLoginConnection(
                    serverConn, 8000, 8000, 12000L, 65536);
            assertTrue(serverRes.status == ServerOrigin.ProbeStatus.SERVER_ERROR);
            assertTrue(serverRes.httpCode == transientCode);
            assertFalse(serverRes.isOk());
            assertFalse(serverRes.isDefinitivelyIncompatible());
            assertTrue(serverConn.stream.bytesRead == 0);
        }

        // Oversized responses must stop at maxBytes.
        byte[] oversized = (repeat('a', 10000) + validHtml).getBytes(StandardCharsets.UTF_8);
        StubHttpURLConnection bigConn = new StubHttpURLConnection(200, "text/html", oversized);
        ServerOrigin.ProbeResult bigRes = ServerOrigin.inspectLoginConnection(
                bigConn, 8000, 8000, 12000L, 4096);
        assertTrue(bigRes.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_CONTENT);
        assertTrue(bigConn.stream.bytesRead == 4096);

        // Invalid or non-HTTPS origin fails immediately without network I/O.
        assertTrue(ServerOrigin.probeLogin("http://reader.example.com").status
                == ServerOrigin.ProbeStatus.INCOMPATIBLE_CONTENT);
        assertTrue(ServerOrigin.probeLogin("not-an-origin").status
                == ServerOrigin.ProbeStatus.INCOMPATIBLE_CONTENT);
    }

    private static final class CountingInputStream extends InputStream {
        private final InputStream delegate;
        int bytesRead;

        CountingInputStream(InputStream delegate) {
            this.delegate = delegate;
        }

        @Override public int read() throws IOException {
            int b = delegate.read();
            if (b != -1) bytesRead++;
            return b;
        }

        @Override public int read(byte[] b, int off, int len) throws IOException {
            int n = delegate.read(b, off, len);
            if (n > 0) bytesRead += n;
            return n;
        }
    }

    private static final class StubHttpURLConnection extends HttpURLConnection {
        private final int status;
        private final String contentType;
        final CountingInputStream stream;
        final Map<String, String> headers = new HashMap<>();

        StubHttpURLConnection(int status, String contentType, byte[] body) throws IOException {
            super(new URL("https://reader.example.com/login"));
            this.status = status;
            this.contentType = contentType;
            this.stream = new CountingInputStream(new ByteArrayInputStream(body));
        }

        @Override public void setRequestProperty(String key, String value) {
            super.setRequestProperty(key, value);
            if (key != null) headers.put(key.toLowerCase(Locale.ROOT), value);
        }

        @Override public int getResponseCode() {
            return status;
        }

        @Override public String getContentType() {
            return contentType;
        }

        @Override public InputStream getInputStream() {
            return stream;
        }

        @Override public void disconnect() {}

        @Override public boolean usingProxy() {
            return false;
        }

        @Override public void connect() {}
    }

    private static void assertValid(String input, String expected) {
        ServerOrigin.ParseResult res = ServerOrigin.parse(input);
        if (!res.isValid() || !expected.equals(res.origin)) {
            throw new AssertionError("Expected valid [" + expected + "] for [" + input
                    + "], got origin=" + res.origin + " error=" + res.error);
        }
        passed++;
    }

    private static void assertInvalid(String input, ServerOrigin.ErrorCode expectedError) {
        ServerOrigin.ParseResult res = ServerOrigin.parse(input);
        if (res.isValid() || res.error != expectedError) {
            throw new AssertionError("Expected error [" + expectedError + "] for [" + input
                    + "], got origin=" + res.origin + " error=" + res.error);
        }
        passed++;
    }

    private static void assertTrue(boolean condition) {
        if (!condition) throw new AssertionError("Expected true");
        passed++;
    }

    private static void assertFalse(boolean condition) {
        if (condition) throw new AssertionError("Expected false");
        passed++;
    }

    private static String repeat(char c, int count) {
        StringBuilder sb = new StringBuilder(count);
        for (int i = 0; i < count; i++) sb.append(c);
        return sb.toString();
    }

    private static String repeatLabel(int labels, int labelLen) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < labels; i++) {
            if (i > 0) sb.append('.');
            sb.append(repeat('a', labelLen));
        }
        return sb.toString();
    }
}
