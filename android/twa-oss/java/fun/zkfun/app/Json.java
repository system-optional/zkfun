package fun.zkfun.app;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;






final class Json {
    static final Object NULL = new Object();
    private static final int MAX_DEPTH = 32;

    static final class JsonException extends Exception {
        JsonException(String m) { super(m); }
    }

    private final String s;
    private int i;

    private Json(String s) { this.s = s; }

    static Object parse(String text) throws JsonException {
        Json p = new Json(text);
        p.ws();
        Object v = p.value(0);
        p.ws();
        if (p.i != text.length()) throw new JsonException("trailing characters");
        return v;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> object(String text) throws JsonException {
        Object v = parse(text);
        if (!(v instanceof Map)) throw new JsonException("not an object");
        return (Map<String, Object>) v;
    }

    private void ws() {
        while (i < s.length()) {
            char c = s.charAt(i);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') i++; else break;
        }
    }

    private Object value(int depth) throws JsonException {
        if (depth > MAX_DEPTH) throw new JsonException("too deep");
        if (i >= s.length()) throw new JsonException("unexpected end");
        char c = s.charAt(i);
        if (c == '{') return obj(depth);
        if (c == '[') return arr(depth);
        if (c == '"') return str();
        if (s.startsWith("true", i)) { i += 4; return Boolean.TRUE; }
        if (s.startsWith("false", i)) { i += 5; return Boolean.FALSE; }
        if (s.startsWith("null", i)) { i += 4; return NULL; }
        return num();
    }

    private Object obj(int depth) throws JsonException {
        i++;
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        ws();
        if (i < s.length() && s.charAt(i) == '}') { i++; return m; }
        while (true) {
            ws();
            if (i >= s.length() || s.charAt(i) != '"') throw new JsonException("expected key");
            String k = str();
            ws();
            if (i >= s.length() || s.charAt(i) != ':') throw new JsonException("expected colon");
            i++;
            ws();
            if (m.containsKey(k)) throw new JsonException("repeated key");
            m.put(k, value(depth + 1));
            ws();
            if (i >= s.length()) throw new JsonException("unexpected end");
            char c = s.charAt(i++);
            if (c == '}') return m;
            if (c != ',') throw new JsonException("expected , or }");
        }
    }

    private Object arr(int depth) throws JsonException {
        i++;
        List<Object> l = new ArrayList<Object>();
        ws();
        if (i < s.length() && s.charAt(i) == ']') { i++; return l; }
        while (true) {
            ws();
            l.add(value(depth + 1));
            ws();
            if (i >= s.length()) throw new JsonException("unexpected end");
            char c = s.charAt(i++);
            if (c == ']') return l;
            if (c != ',') throw new JsonException("expected , or ]");
        }
    }

    private String str() throws JsonException {
        i++;
        StringBuilder sb = new StringBuilder();
        while (true) {
            if (i >= s.length()) throw new JsonException("unterminated string");
            char c = s.charAt(i++);
            if (c == '"') return sb.toString();
            if (c < 0x20) throw new JsonException("control character in string");
            if (c != '\\') { sb.append(c); continue; }
            if (i >= s.length()) throw new JsonException("unterminated escape");
            char e = s.charAt(i++);
            switch (e) {
                case '"': sb.append('"'); break;
                case '\\': sb.append('\\'); break;
                case '/': sb.append('/'); break;
                case 'b': sb.append('\b'); break;
                case 'f': sb.append('\f'); break;
                case 'n': sb.append('\n'); break;
                case 'r': sb.append('\r'); break;
                case 't': sb.append('\t'); break;
                case 'u': {
                    if (i + 4 > s.length()) throw new JsonException("bad \\u escape");
                    int v = 0;
                    for (int k = 0; k < 4; k++) {
                        int d = Character.digit(s.charAt(i + k), 16);
                        if (d < 0) throw new JsonException("bad \\u escape");
                        v = v * 16 + d;
                    }
                    i += 4;
                    sb.append((char) v);
                    break;
                }
                default: throw new JsonException("bad escape");
            }
        }
    }

    private Object num() throws JsonException {
        int start = i;
        if (i < s.length() && s.charAt(i) == '-') i++;
        int digits = i;
        while (i < s.length() && Character.isDigit(s.charAt(i)) && s.charAt(i) < 128) i++;
        if (i == digits) throw new JsonException("bad value");
        if (s.charAt(digits) == '0' && i - digits > 1) throw new JsonException("leading zero");
        boolean integer = true;
        if (i < s.length() && s.charAt(i) == '.') {
            integer = false;
            i++;
            int f = i;
            while (i < s.length() && s.charAt(i) >= '0' && s.charAt(i) <= '9') i++;
            if (i == f) throw new JsonException("bad fraction");
        }
        if (i < s.length() && (s.charAt(i) == 'e' || s.charAt(i) == 'E')) {
            integer = false;
            i++;
            if (i < s.length() && (s.charAt(i) == '+' || s.charAt(i) == '-')) i++;
            int f = i;
            while (i < s.length() && s.charAt(i) >= '0' && s.charAt(i) <= '9') i++;
            if (i == f) throw new JsonException("bad exponent");
        }
        String t = s.substring(start, i);
        try {
            if (integer && t.length() <= 18) return Long.valueOf(t);
            return Double.valueOf(t);
        } catch (NumberFormatException e) {
            throw new JsonException("bad number");
        }
    }
}
