package fun.zkfun.app;

import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;







final class SiteConfigCheck {
    private SiteConfigCheck() { }


    private static final Set<String> HEADER_NAMES = new HashSet<String>(Arrays.asList(
        "Content-Security-Policy", "X-Frame-Options", "Referrer-Policy", "X-Content-Type-Options", "Permissions-Policy", "Cross-Origin-Opener-Policy", "Strict-Transport-Security"));
    private static final Pattern HASH = Pattern.compile("^'sha256-[A-Za-z0-9+/]{43}='$");
    private static final String[] MUST_BE_NONE = { "default-src", "object-src", "base-uri", "form-action", "frame-ancestors" };


    static String problem(String json, String bundledJson) {
        try {
            Map<String, Object> c = Json.object(json);
            Map<String, Object> bundled = Json.object(bundledJson);
            if (!"index.html".equals(c.get("index"))) return "index is not index.html";
            if (!(c.get("origin") instanceof String)) return "no origin";
            if (!(c.get("sequence") instanceof Long) || ((Long) c.get("sequence")) < 0) return "no sequence";
            Object headers = c.get("headers"), mime = c.get("mime");
            if (!(headers instanceof Map) || !(mime instanceof Map)) return "headers or mime missing";
            if (!mime.equals(bundled.get("mime"))) return "mime table differs from the bundled one";
            for (Map.Entry<?, ?> e : ((Map<?, ?>) headers).entrySet()) {
                if (!(e.getKey() instanceof String) || !(e.getValue() instanceof String)) return "a header is not text";
                String name = (String) e.getKey(), value = (String) e.getValue();
                if (!HEADER_NAMES.contains(name)) return "header not in the site's list: " + name;
                if (hasControl(name) || hasControl(value)) return "control character in a header";
            }
            Object csp = ((Map<?, ?>) headers).get("Content-Security-Policy");
            if (!(csp instanceof String)) return "no Content-Security-Policy";

            Object bundledHeaders = bundled.get("headers");
            if (!(bundledHeaders instanceof Map)) return "bundled config has no headers";
            Map<?, ?> bh = (Map<?, ?>) bundledHeaders, h = (Map<?, ?>) headers;
            if (!bh.keySet().equals(h.keySet())) return "header names differ from the bundled ones";
            for (Map.Entry<?, ?> e : bh.entrySet()) {
                if (e.getKey().equals("Content-Security-Policy")) continue;
                if (!e.getValue().equals(h.get(e.getKey()))) return "header differs from the bundled one: " + e.getKey();
            }
            if (!(bh.get("Content-Security-Policy") instanceof String)) return "bundled config has no CSP";
            String same = sameCspApartFromHashes((String) csp, (String) bh.get("Content-Security-Policy"));
            if (same != null) return same;
            String p = cspProblem((String) csp);
            if (p != null) return p;
            if (!"nosniff".equals(((Map<?, ?>) headers).get("X-Content-Type-Options"))) return "no nosniff";
            return null;
        } catch (Json.JsonException e) {
            return "not JSON";
        }
    }

    static long sequenceOf(String json) throws Json.JsonException {
        return (Long) Json.object(json).get("sequence");
    }

    static String originOf(String json) throws Json.JsonException {
        return (String) Json.object(json).get("origin");
    }

    private static boolean hasControl(String s) {
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch < 0x20 || ch == 0x7f) return true;
        }
        return false;
    }

    private static Map<String, String[]> directives(String csp) {
        Map<String, String[]> d = new HashMap<String, String[]>();
        for (String part : csp.split(";", -1)) {
            String t = part.trim();
            if (t.isEmpty()) continue;
            String[] words = t.split(" +");
            d.put(words[0].toLowerCase(java.util.Locale.ROOT), Arrays.copyOfRange(words, 1, words.length));
        }
        return d;
    }

    private static java.util.List<String> withoutHashes(String[] tokens) {
        java.util.List<String> out = new java.util.ArrayList<String>();
        for (String t : tokens) if (!HASH.matcher(t).matches()) out.add(t);
        return out;
    }


    private static String sameCspApartFromHashes(String csp, String bundled) {
        Map<String, String[]> a = directives(csp), b = directives(bundled);
        if (!a.keySet().equals(b.keySet())) return "CSP directives differ from the bundled ones";
        for (Map.Entry<String, String[]> e : b.entrySet()) {
            String[] mine = a.get(e.getKey());
            if (e.getKey().equals("script-src")) {
                if (!withoutHashes(mine).equals(withoutHashes(e.getValue()))) return "CSP script-src differs from the bundled one";
            } else if (!Arrays.equals(mine, e.getValue())) {
                return "CSP " + e.getKey() + " differs from the bundled one";
            }
        }
        return null;
    }

    private static String cspProblem(String csp) {
        Map<String, String[]> d = new HashMap<String, String[]>();
        for (String part : csp.split(";", -1)) {
            String t = part.trim();
            if (t.isEmpty()) continue;
            String[] words = t.split(" +");
            String name = words[0].toLowerCase(java.util.Locale.ROOT);
            if (d.containsKey(name)) return "CSP directive repeated: " + name;
            d.put(name, Arrays.copyOfRange(words, 1, words.length));
        }
        for (String name : MUST_BE_NONE) {
            String[] v = d.get(name);
            if (v == null || v.length != 1 || !"'none'".equals(v[0])) return "CSP " + name + " must be 'none'";
        }
        if (d.containsKey("script-src-elem") || d.containsKey("script-src-attr")) return "CSP has script-src-elem / script-src-attr";
        String[] script = d.get("script-src");
        if (script == null || script.length == 0) return "CSP has no script-src";
        boolean self = false;
        for (String tok : script) {
            if ("'self'".equals(tok)) self = true;
            else if (!HASH.matcher(tok).matches()) return "script-src allows more than 'self' and sha256 hashes";
        }
        if (!self) return "script-src lacks 'self'";
        for (Map.Entry<String, String[]> e : d.entrySet()) {
            for (String tok : e.getValue()) {
                if ("'unsafe-eval'".equals(tok) || "'unsafe-inline'".equals(tok) || "'strict-dynamic'".equals(tok) || "'wasm-unsafe-eval'".equals(tok)) return "CSP allows " + tok;
            }
        }
        return null;
    }
}
