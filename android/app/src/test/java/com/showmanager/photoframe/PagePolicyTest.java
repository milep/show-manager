package com.showmanager.photoframe;

import org.junit.Test;
import static org.junit.Assert.*;

public class PagePolicyTest {
    private final PagePolicy policy = new PagePolicy("http://192.168.68.126:8080/photoframe/");

    @Test public void admitsOnlyConfiguredPageAndReadOnlyResources() {
        assertEquals("http://192.168.68.126:8080", policy.origin);
        assertTrue(policy.isPage(policy.pageUrl));
        assertTrue(policy.isPage("http://192.168.68.126:8080/photoframe"));
        assertTrue(policy.allowsResource(policy.origin + "/api/photoframe/time"));
        assertTrue(policy.allowsResource(policy.origin + "/assets/photoframe-ABC_123.js"));
        assertTrue(policy.allowsResource(policy.origin + "/assets/photoframe-ABC.css"));
        assertFalse(policy.isPage(policy.origin + "/assets/photoframe-ABC.js"));
    }

    @Test public void rejectsForeignOriginsAndAmbiguousOrPrivilegedPaths() {
        for (String value : new String[] {
            "http://192.168.68.126:8081/photoframe/", "https://192.168.68.126:8080/photoframe/",
            "http://192.168.68.126.evil:8080/photoframe/", "http://evil@192.168.68.126:8080/photoframe/",
            policy.origin + "/", policy.origin + "/api/show", policy.origin + "/api/tv/power-toggle",
            policy.origin + "/playlist-manager", policy.origin + "/assets/../api/show",
            policy.origin + "/assets/%2e%2e/api/show", policy.origin + "/photoframe/?url=evil",
            policy.origin + "/photoframe/#evil", "javascript:alert(1)", "file:///photoframe/",
            "content://frame/photoframe/", "//192.168.68.126:8080/photoframe/", null,
        }) assertFalse(String.valueOf(value), policy.allowsResource(value));
    }

    @Test public void admitsOnlyExplicitDemoFragmentAndSelfHostedImages() {
        PagePolicy demo = new PagePolicy(policy.origin + "/photoframe#demo");
        assertEquals(policy.origin + "/photoframe/#demo", demo.pageUrl);
        assertTrue(demo.isPage(demo.pageUrl));
        assertTrue(demo.allowsResource(demo.pageUrl));
        assertTrue(policy.allowsResource(policy.origin + "/assets/photoframe-test-Ab12.svg"));
        assertTrue(policy.allowsResource(policy.origin + "/assets/replacement-Ab12.png"));
        for (String value : new String[] {
            policy.origin + "/photoframe/#other", policy.origin + "/photoframe/#%64emo",
            policy.origin + "/assets/photo.svg#demo", policy.origin + "/api/photoframe/time#demo",
            "https://elsewhere.invalid/assets/photo.svg", "data:image/svg+xml,test",
        }) assertFalse(value, policy.allowsResource(value));
        assertThrows(IllegalArgumentException.class, () -> new PagePolicy(policy.origin + "/photoframe/#other"));
        assertTrue(PagePolicy.CONTENT_SECURITY_POLICY.contains("img-src 'self';"));
        assertTrue(PagePolicy.CONTENT_SECURITY_POLICY.contains("script-src 'self';"));
        assertTrue(PagePolicy.CONTENT_SECURITY_POLICY.contains("frame-src 'none';"));
        assertFalse(PagePolicy.CONTENT_SECURITY_POLICY.contains("data:"));
        assertFalse(PagePolicy.CONTENT_SECURITY_POLICY.contains("*"));
    }

    @Test public void normalizesDefaultPortsButRejectsMalformedConfiguration() {
        PagePolicy secure = new PagePolicy("HTTPS://Frame.Example:443/photoframe");
        assertEquals("https://frame.example/photoframe/", secure.pageUrl);
        assertTrue(secure.sameOrigin("https://frame.example"));
        assertTrue(secure.sameOrigin("https://FRAME.example:443"));
        assertFalse(secure.sameOrigin("http://frame.example"));
        for (String value : new String[] {
            null, "", "bad URL", "ftp://frame.example/photoframe/", "https://user:pass@frame.example/photoframe/",
            "https://frame.example:0/photoframe/", "https://frame.example:65536/photoframe/",
            "https://frame.example/photoframe/?x=y", "https://frame.example/other/",
        }) assertThrows(IllegalArgumentException.class, () -> new PagePolicy(value));
    }
}
