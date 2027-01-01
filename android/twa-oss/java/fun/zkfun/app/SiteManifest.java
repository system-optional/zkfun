package fun.zkfun.app;

import java.util.LinkedHashMap;
import java.util.Map;







final class SiteManifest {
    private SiteManifest() { }

    static final int MAX_BYTES = 4 * 1024 * 1024;
    static final int MAX_PATHS = 500;


    static Map<String, String> files(byte[] manifest, String prefix) {
        if (manifest == null || manifest.length > MAX_BYTES) return null;
        try {
            Map<String, Object> root = Json.object(new String(manifest, java.nio.charset.Charset.forName("UTF-8")));
            Object kind = root.get("manifest"), version = root.get("version"), paths = root.get("paths");
            if (!"arweave/paths".equals(kind) || !("0.1.0".equals(version) || "0.2.0".equals(version)) || !(paths instanceof Map)) return null;
            Map<?, ?> p = (Map<?, ?>) paths;
            if (p.isEmpty() || p.size() > MAX_PATHS) return null;
            String strip = prefix == null || prefix.isEmpty() ? "" : prefix + "/";
            Map<String, String> out = new LinkedHashMap<String, String>();
            for (Map.Entry<?, ?> e : p.entrySet()) {
                String key = (String) e.getKey();
                if (!(e.getValue() instanceof Map)) return null;
                Object id = ((Map<?, ?>) e.getValue()).get("id");
                if (!(id instanceof String) || !SnsRecords.isArweaveId((String) id)) return null;
                if (!key.startsWith(strip)) continue;
                String rel = key.substring(strip.length());
                if (rel.isEmpty() || rel.endsWith("/") || SitePaths.fileFor("/" + rel, "index.html") == null) return null;
                if (rel.equals(".index")) return null;
                if (out.put(rel, (String) id) != null) return null;
            }
            return out.isEmpty() ? null : out;
        } catch (Json.JsonException e) {
            return null;
        }
    }
}
