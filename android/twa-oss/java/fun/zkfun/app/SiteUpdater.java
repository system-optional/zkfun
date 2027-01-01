package fun.zkfun.app;

import java.nio.charset.Charset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;









final class SiteUpdater {
    enum Outcome { SAME_AS_BUNDLED, ALREADY_CACHED, UPDATED, RESOLVE_FAILED, DOWNLOAD_FAILED, WRONG_ORIGIN, NOT_NEWER, STORE_FAILED }

    static final int MAX_FILE_BYTES = 16 * 1024 * 1024;
    static final int MAX_TOTAL_BYTES = 48 * 1024 * 1024;

    private final SnsResolver resolver;
    private final ArweaveFetcher fetcher;
    private final VerifiedSiteStore store;
    private final String host;
    private final String bundleKey;
    private final String bundledRecord;
    private final String bundledConfigJson;
    private final long bundledSequence;
    private final long budgetNanos;

    volatile String detail = "";

    SiteUpdater(SnsResolver resolver, ArweaveFetcher fetcher, VerifiedSiteStore store, String host, String bundleKey, String bundledRecord,
                String bundledConfigJson, long bundledSequence, long budgetSeconds) {
        this.resolver = resolver;
        this.fetcher = fetcher;
        this.store = store;
        this.host = host;
        this.bundleKey = bundleKey;
        this.bundledRecord = bundledRecord;
        this.bundledConfigJson = bundledConfigJson;
        this.bundledSequence = bundledSequence;
        this.budgetNanos = budgetSeconds * 1000000000L;
    }

    Outcome run() {
        SnsResolver.Resolution r = resolver.resolve(host);
        detail = r.status + " valid=" + r.valid + "/" + r.asked + " agreeing=" + r.agreeing;
        if (r.status != SnsResolver.Status.OK) return Outcome.RESOLVE_FAILED;
        String record = r.arweave;
        if (record.equals(bundledRecord)) {
            if (store.highestSequence() > bundledSequence) return Outcome.NOT_NEWER;
            store.clearPointer();
            return Outcome.SAME_AS_BUNDLED;
        }
        if (record.equals(store.currentRecord(bundleKey, bundledConfigJson))) return Outcome.ALREADY_CACHED;
        int slash = record.indexOf('/');
        String id = slash < 0 ? record : record.substring(0, slash);
        String prefix = slash < 0 ? "" : record.substring(slash + 1);
        long deadline = System.nanoTime() + budgetNanos;

        byte[] manifest = fetcher.fetchManifest(id, SiteManifest.MAX_BYTES, deadline);
        Map<String, String> listed = SiteManifest.files(manifest, prefix);
        if (listed == null || !listed.containsKey("index.html") || !listed.containsKey(VerifiedSiteFiles.CONFIG_NAME)) return Outcome.DOWNLOAD_FAILED;

        byte[] configBytes = fetcher.fetchFile(listed.get(VerifiedSiteFiles.CONFIG_NAME), MAX_FILE_BYTES, deadline);
        if (configBytes == null) return Outcome.DOWNLOAD_FAILED;
        String config = new String(configBytes, Charset.forName("UTF-8"));
        if (SiteConfigCheck.problem(config, bundledConfigJson) != null) return Outcome.DOWNLOAD_FAILED;
        long sequence;
        try {
            if (!("https://" + host).equals(SiteConfigCheck.originOf(config))) return Outcome.WRONG_ORIGIN;
            sequence = SiteConfigCheck.sequenceOf(config);
        } catch (Json.JsonException e) {
            return Outcome.DOWNLOAD_FAILED;
        }
        if (sequence <= Math.max(bundledSequence, store.highestSequence())) return Outcome.NOT_NEWER;

        Map<String, byte[]> files = new LinkedHashMap<String, byte[]>();
        files.put(VerifiedSiteFiles.CONFIG_NAME, configBytes);
        long total = configBytes.length;
        for (Map.Entry<String, String> e : listed.entrySet()) {
            if (e.getKey().equals(VerifiedSiteFiles.CONFIG_NAME)) continue;
            if (System.nanoTime() - deadline > 0) return Outcome.DOWNLOAD_FAILED;
            byte[] data = fetcher.fetchFile(e.getValue(), MAX_FILE_BYTES, deadline);
            if (data == null) return Outcome.DOWNLOAD_FAILED;
            total += data.length;
            if (total > MAX_TOTAL_BYTES) return Outcome.DOWNLOAD_FAILED;
            files.put(e.getKey(), data);
        }
        return store.commit(record, bundleKey, files, sequence) ? Outcome.UPDATED : Outcome.STORE_FAILED;
    }
}
