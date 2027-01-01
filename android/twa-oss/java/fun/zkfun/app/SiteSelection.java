package fun.zkfun.app;





final class SiteSelection {
    final SiteFiles files;
    final String configJson;
    final boolean verifiedDownload;

    private SiteSelection(SiteFiles files, String configJson, boolean verifiedDownload) {
        this.files = files;
        this.configJson = configJson;
        this.verifiedDownload = verifiedDownload;
    }

    static SiteSelection choose(VerifiedSiteStore store, String bundleKey, SiteFiles bundled, String bundledConfigJson) {
        VerifiedSiteStore.Loaded l;
        try {
            l = store.load(bundleKey, bundledConfigJson);
        } catch (Throwable e) {
            l = null;
        }
        if (l == null) return new SiteSelection(bundled, bundledConfigJson, false);
        return new SiteSelection(l.files, l.configJson, true);
    }
}
