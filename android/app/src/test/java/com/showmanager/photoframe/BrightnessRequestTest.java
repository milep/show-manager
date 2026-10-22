package com.showmanager.photoframe;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;
import static org.junit.Assert.*;

public class BrightnessRequestTest {
    private Map<String, Object> request(String type) {
        Map<String, Object> fields = new HashMap<>();
        fields.put("version", 1);
        fields.put("id", 42);
        fields.put("type", type);
        return fields;
    }

    @Test public void acceptsHandshakeAndIntegerBoundariesAndProducesMatchingReplies() {
        BrightnessRequest get = BrightnessRequest.from(request("getBrightness"));
        assertEquals(42, get.id);
        assertNull(get.percent);
        for (int percent : new int[] {10, 70, 100}) {
            Map<String, Object> fields = request("setBrightness");
            fields.put("percent", percent);
            assertEquals(Integer.valueOf(percent), BrightnessRequest.from(fields).percent);
        }
        assertEquals("{\"version\":1,\"id\":42,\"type\":\"brightness\",\"percent\":70}", BrightnessRequest.reply(42, 70));
        assertEquals("{\"version\":1,\"id\":42,\"type\":\"error\"}", BrightnessRequest.error(42));
    }

    @Test public void rejectsInvalidValuesAndUnknownFieldsWithoutCoercion() {
        for (Object invalid : new Object[] {null, "70", 9, 101, -1, 70.5, Double.NaN, Double.POSITIVE_INFINITY, Map.of()}) {
            Map<String, Object> fields = request("setBrightness");
            fields.put("percent", invalid);
            assertThrows(IllegalArgumentException.class, () -> BrightnessRequest.from(fields));
        }
        Map<String, Object> fields = request("getBrightness");
        fields.put("extra", true);
        assertThrows(IllegalArgumentException.class, () -> BrightnessRequest.from(fields));
        fields.remove("extra");
        fields.put("version", 2);
        assertThrows(IllegalArgumentException.class, () -> BrightnessRequest.from(fields));
        fields.put("version", 1);
        fields.put("type", "runCommand");
        assertThrows(IllegalArgumentException.class, () -> BrightnessRequest.from(fields));
    }

    @Test public void decodesWholeStrictJsonBeforeValidatingFields() {
        String json = " \t{\"type\":\"getBright\\u006eess\",\"id\":1e0,\"\\u0076ersion\":1.0}\r\n";
        BrightnessRequest decoded = BrightnessRequest.from(BrightnessRequest.decodeFields(json));
        assertEquals(1, decoded.id);
        assertNull(decoded.percent);
        decoded = BrightnessRequest.from(BrightnessRequest.decodeFields("{\"version\":1,\"id\":2,\"type\":\"setBrightness\",\"percent\":70}"));
        assertEquals(Integer.valueOf(70), decoded.percent);
    }

    @Test public void rejectsLenientSyntaxTrailingDataDuplicatesAndNonProtocolValues() {
        for (String json : new String[] {
            "{version:1,id:1,type:\"getBrightness\"}",
            "{'version':1,'id':1,'type':'getBrightness'}",
            "{\"version\":1,\"id\":1,\"type\":\"getBrightness\"} garbage",
            "{\"version\":1,\"id\":1,\"type\":\"getBrightness\"}{}",
            "{\"version\":1,\"id\":01,\"type\":\"getBrightness\"}",
            "{\"version\":1,\"id\":1,\"type\":\"getBrightness\",}",
            "{\"version\":1,\"id\":1,\"id\":2,\"type\":\"getBrightness\"}",
            "{\"version\":1,\"id\":1,\"type\":\"getBrightness\\q\"}",
            "{\"version\":1,\"id\":true,\"type\":\"getBrightness\"}",
            "{\"version\":1,\"id\":null,\"type\":\"getBrightness\"}",
            "{\"version\":1,\"id\":[],\"type\":\"getBrightness\"}",
            "\u000b{\"version\":1,\"id\":1,\"type\":\"getBrightness\"}",
            "{\"version\":1,\"id\":1,\"type\":\"get\nBrightness\"}", "{", "", "[]",
        }) assertThrows(json, IllegalArgumentException.class,
                () -> BrightnessRequest.from(BrightnessRequest.decodeFields(json)));
    }

    @Test public void rejectsUnsafeIdsAndAcceptsLargestJavascriptSafeId() {
        for (Object invalid : new Object[] {null, "42", 0, -1, 1.5, Double.NaN, 9007199254740992L}) {
            assertThrows(IllegalArgumentException.class, () -> BrightnessRequest.requestId(invalid));
        }
        assertEquals(BrightnessRequest.MAX_ID, BrightnessRequest.requestId(BrightnessRequest.MAX_ID));
    }
}
