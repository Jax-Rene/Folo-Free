package dev.jaxrene.folofree;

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

    public static void main(String[] args) {
        testValidOrigins();
        testRejectedOrigins();
        testOriginPinning();
        testExactEndpoint();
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
