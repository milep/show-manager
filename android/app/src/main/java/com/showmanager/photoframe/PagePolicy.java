package com.showmanager.photoframe;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;
import java.util.regex.Pattern;

/** The configured page is the entire navigation and native-capability boundary. */
final class PagePolicy {
    private static final Pattern ASSET = Pattern.compile("/assets/[A-Za-z0-9_-]+\\.(js|css|woff2|svg|png|ico)");
    final String pageUrl;
    final String origin;
    private final String scheme;
    private final String host;
    private final int port;

    PagePolicy(String value) {
        URI uri = parse(value == null ? null : value.trim());
        if (!isWebUri(uri) || uri.getRawQuery() != null || uri.getRawFragment() != null ||
                !("/photoframe/".equals(uri.getRawPath()) || "/photoframe".equals(uri.getRawPath()))) {
            throw new IllegalArgumentException("Use an http(s) URL ending in /photoframe/ without login, query or fragment.");
        }
        scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        host = uri.getHost().toLowerCase(Locale.ROOT);
        port = effectivePort(uri);
        origin = scheme + "://" + host + (port == defaultPort(scheme) ? "" : ":" + port);
        pageUrl = origin + "/photoframe/";
    }

    boolean sameOrigin(String value) {
        URI uri = parse(value);
        return isWebUri(uri) && scheme.equalsIgnoreCase(uri.getScheme()) &&
                host.equalsIgnoreCase(uri.getHost()) && port == effectivePort(uri);
    }

    boolean isPage(String value) {
        URI uri = parse(value);
        return sameOrigin(value) && uri.getRawQuery() == null && uri.getRawFragment() == null &&
                ("/photoframe/".equals(uri.getRawPath()) || "/photoframe".equals(uri.getRawPath()));
    }

    boolean allowsResource(String value) {
        URI uri = parse(value);
        if (!sameOrigin(value) || uri.getRawQuery() != null || uri.getRawFragment() != null) return false;
        String path = uri.getRawPath();
        return isPage(value) || "/api/photoframe/time".equals(path) ||
                (path != null && ASSET.matcher(path).matches());
    }

    private static URI parse(String value) {
        if (value == null) return null;
        try {
            return new URI(value);
        } catch (URISyntaxException error) {
            return null;
        }
    }

    private static boolean isWebUri(URI uri) {
        if (uri == null || uri.isOpaque() || uri.getHost() == null || uri.getRawUserInfo() != null) return false;
        String scheme = uri.getScheme();
        return ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) &&
                (uri.getPort() == -1 || (uri.getPort() > 0 && uri.getPort() <= 65535));
    }

    private static int defaultPort(String scheme) {
        return "https".equalsIgnoreCase(scheme) ? 443 : 80;
    }

    private static int effectivePort(URI uri) {
        return uri.getPort() == -1 ? defaultPort(uri.getScheme()) : uri.getPort();
    }
}
