package com.showmanager.photoframe;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.HashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.Set;

/** JSON decoding stays at the WebView boundary; validation is JVM-testable. */
final class BrightnessRequest {
    static final long MAX_ID = 9007199254740991L;
    final long id;
    final Integer percent;

    private BrightnessRequest(long id, Integer percent) {
        this.id = id;
        this.percent = percent;
    }

    // This protocol has only a flat object of string/number fields. Reject other
    // JSON values rather than using Android's deliberately lenient JSONObject.
    static Map<String, Object> decodeFields(String json) {
        if (json == null || json.length() > 512) throw new IllegalArgumentException("Invalid message size");
        return new Decoder(json).object();
    }

    private static final class Decoder {
        private static final Pattern NUMBER = Pattern.compile("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?");
        private final String json;
        private int cursor;
        Decoder(String json) { this.json = json; }

        private void whitespace() {
            while (cursor < json.length() && " \t\r\n".indexOf(json.charAt(cursor)) >= 0) cursor++;
        }
        private char peek() {
            if (cursor == json.length()) throw new IllegalArgumentException("Incomplete JSON");
            return json.charAt(cursor);
        }
        private void expect(char character) {
            whitespace();
            if (peek() != character) throw new IllegalArgumentException("Invalid JSON");
            cursor++;
        }
        Map<String, Object> object() {
            Map<String, Object> fields = new HashMap<>();
            expect('{');
            whitespace();
            if (peek() != '}') {
                while (true) {
                    whitespace();
                    String key = string();
                    expect(':');
                    whitespace();
                    Object value;
                    if (peek() == '"') value = string();
                    else {
                        Matcher number = NUMBER.matcher(json).region(cursor, json.length());
                        if (!number.lookingAt()) throw new IllegalArgumentException("Expected JSON string or number");
                        value = Double.valueOf(number.group());
                        cursor = number.end();
                    }
                    if (fields.containsKey(key)) throw new IllegalArgumentException("Duplicate JSON key");
                    fields.put(key, value);
                    whitespace();
                    if (peek() == '}') break;
                    expect(',');
                }
            }
            expect('}');
            whitespace();
            if (cursor != json.length()) throw new IllegalArgumentException("Trailing JSON data");
            return fields;
        }
        private String string() {
            expect('"');
            StringBuilder value = new StringBuilder();
            while (cursor < json.length()) {
                char character = json.charAt(cursor++);
                if (character == '"') return value.toString();
                if (character < 0x20) throw new IllegalArgumentException("Control character in JSON string");
                if (character != '\\') { value.append(character); continue; }
                if (cursor == json.length()) throw new IllegalArgumentException("Incomplete JSON escape");
                char escape = json.charAt(cursor++);
                switch (escape) {
                    case '"': case '\\': case '/': value.append(escape); break;
                    case 'b': value.append('\b'); break;
                    case 'f': value.append('\f'); break;
                    case 'n': value.append('\n'); break;
                    case 'r': value.append('\r'); break;
                    case 't': value.append('\t'); break;
                    case 'u':
                        if (cursor + 4 > json.length()) throw new IllegalArgumentException("Incomplete Unicode escape");
                        String hex = json.substring(cursor, cursor + 4);
                        if (!hex.matches("[0-9a-fA-F]{4}")) throw new IllegalArgumentException("Invalid Unicode escape");
                        value.append((char) Integer.parseInt(hex, 16));
                        cursor += 4;
                        break;
                    default: throw new IllegalArgumentException("Invalid JSON escape");
                }
            }
            throw new IllegalArgumentException("Unterminated JSON string");
        }
    }

    static BrightnessRequest from(Map<String, Object> fields) {
        long id = requestId(fields.get("id"));
        if (integer(fields.get("version")) != 1) throw new IllegalArgumentException("Invalid version");
        Object type = fields.get("type");
        if ("getBrightness".equals(type) && fields.keySet().equals(keys("version", "id", "type"))) {
            return new BrightnessRequest(id, null);
        }
        if ("setBrightness".equals(type) && fields.keySet().equals(keys("version", "id", "type", "percent"))) {
            long percent = integer(fields.get("percent"));
            if (!validPercent(percent)) throw new IllegalArgumentException("Invalid percent");
            return new BrightnessRequest(id, (int) percent);
        }
        throw new IllegalArgumentException("Invalid request shape");
    }

    static long requestId(Object value) {
        long id = integer(value);
        if (id < 1 || id > MAX_ID) throw new IllegalArgumentException("Invalid request ID");
        return id;
    }

    static boolean validPercent(long value) {
        return value >= 10 && value <= 100;
    }

    private static long integer(Object value) {
        if (!(value instanceof Number)) throw new IllegalArgumentException("Expected number");
        double number = ((Number) value).doubleValue();
        if (Double.isNaN(number) || Double.isInfinite(number) || number != Math.rint(number) ||
                Math.abs(number) > MAX_ID) throw new IllegalArgumentException("Expected safe integer");
        return (long) number;
    }

    private static Set<String> keys(String... names) {
        return new HashSet<>(Arrays.asList(names));
    }

    static String reply(long id, int percent) {
        return "{\"version\":1,\"id\":" + id + ",\"type\":\"brightness\",\"percent\":" + percent + "}";
    }

    static String error(long id) {
        return "{\"version\":1,\"id\":" + id + ",\"type\":\"error\"}";
    }
}
