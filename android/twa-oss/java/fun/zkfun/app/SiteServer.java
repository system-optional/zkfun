package fun.zkfun.app;

import android.net.Uri;
import android.webkit.WebResourceResponse;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;







final class SiteServer {
    private final SiteFiles files;
    private final Map<String, String> headers = new HashMap<String, String>();
    private final Map<String, String> mime = new HashMap<String, String>();
    private final String indexFile;

    SiteServer(SiteFiles files, String configJson) throws JSONException {
        this.files = files;
        JSONObject config = new JSONObject(configJson);
        copy(config.getJSONObject("headers"), headers);
        copy(config.getJSONObject("mime"), mime);
        indexFile = config.getString("index");
    }

    private static void copy(JSONObject from, Map<String, String> to) throws JSONException {
        Iterator<String> keys = from.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            to.put(k, from.getString(k));
        }
    }


    WebResourceResponse respond(String method, Uri url) {
        if (!"GET".equals(method) && !"HEAD".equals(method)) return status(405, "Method Not Allowed");
        String path = url.getPath();
        String relative = SitePaths.fileFor(path, indexFile);
        if (relative == null) return status(400, "Bad Request");
        try {
            SiteFile file = files.open(relative);
            if (file == null && SitePaths.isAppRoute(relative)) {
                relative = indexFile;
                file = files.open(relative);
            }
            if (file == null) return status(404, "Not Found");
            String type = mime.get(SitePaths.extensionOf(relative));
            if (type == null) {
                file.stream.close();
                return status(415, "Unsupported Media Type");
            }
            InputStream body = "HEAD".equals(method) ? new ByteArrayInputStream(new byte[0]) : file.stream;
            if (body != file.stream) file.stream.close();
            String charset = type.startsWith("text/") || type.indexOf("json") >= 0 || type.indexOf("javascript") >= 0 || type.indexOf("svg") >= 0 ? "utf-8" : null;
            return new WebResourceResponse(type, charset, 200, "OK", withHeaders(type), body);
        } catch (IOException e) {
            return status(500, "Internal Error");
        }
    }

    private Map<String, String> withHeaders(String type) {
        Map<String, String> h = new HashMap<String, String>(headers);
        h.put("Content-Type", type);
        h.put("Cache-Control", "no-store");
        return h;
    }

    private WebResourceResponse status(int code, String reason) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, withHeaders("text/plain"), new ByteArrayInputStream(new byte[0]));
    }
}
