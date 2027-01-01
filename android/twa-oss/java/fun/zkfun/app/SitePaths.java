package fun.zkfun.app;


final class SitePaths {
    private SitePaths() { }





    static String fileFor(String urlPath, String indexFile) {
        if (urlPath == null || urlPath.isEmpty() || urlPath.charAt(0) != '/') return null;
        if (urlPath.equals("/")) return indexFile;
        String rest = urlPath.substring(1);
        boolean directory = rest.endsWith("/");
        if (directory) rest = rest.substring(0, rest.length() - 1);
        for (int i = 0; i < rest.length(); i++) {
            char c = rest.charAt(i);
            if (c == '\\' || c < 0x20 || c == 0x7f) return null;
        }
        String[] segments = rest.split("/", -1);
        for (String s : segments) {
            if (s.isEmpty() || s.equals(".") || s.equals("..")) return null;
        }
        return directory ? indexFile : rest;
    }


    static boolean isAppRoute(String relativePath) {
        int slash = relativePath.lastIndexOf('/');
        return relativePath.indexOf('.', slash + 1) < 0;
    }


    static String extensionOf(String relativePath) {
        int slash = relativePath.lastIndexOf('/');
        int dot = relativePath.lastIndexOf('.');
        return dot > slash ? relativePath.substring(dot).toLowerCase(java.util.Locale.ROOT) : "";
    }


    static boolean isSiteUrl(String scheme, String host, int port, String userInfo, String siteHost) {
        return "https".equals(scheme) && siteHost.equals(host) && port == -1 && userInfo == null;
    }
}
