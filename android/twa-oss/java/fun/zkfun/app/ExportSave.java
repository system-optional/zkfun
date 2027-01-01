package fun.zkfun.app;






final class ExportSave {
    static final String PREFIX = "data:application/json;base64,";

    static final int MAX_BYTES = 64 * 1024 * 1024;
    static final String DEFAULT_NAME = "zkfun-local-data.json";

    private ExportSave() {}


    static String base64Of(String url) {
        if (url == null || !url.startsWith(PREFIX)) return null;
        int n = url.length() - PREFIX.length();
        if (n <= 0 || n / 4L * 3 > MAX_BYTES) return null;
        return url.substring(PREFIX.length());
    }


    static boolean isPlainName(String name) {
        if (name == null) return false;
        if (name.equals(DEFAULT_NAME)) return true;
        return name.matches("zkfun-local-data-[0-9]{4}-[0-9]{2}-[0-9]{2}\\.json");
    }





    static String safeName(String guessed, String today) {
        if (isPlainName(guessed)) return guessed;
        if (today != null && today.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) return "zkfun-local-data-" + today + ".json";
        return DEFAULT_NAME;
    }


    static String savedScript(boolean saved) {
        return "window.dispatchEvent(new CustomEvent('zkfun:export-saved',{detail:{saved:" + saved + "}}))";
    }
}
