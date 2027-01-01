package fun.zkfun.app;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;





final class UpdateConfig {
    private UpdateConfig() { }

    static final List<String> RPC_URLS = Collections.unmodifiableList(Arrays.asList(
        "https://api.mainnet-beta.solana.com/",
        "https://solana-rpc.publicnode.com/",
        "https://solana.rpc.sentio.xyz/",
        "https://solana.api.pocket.network/",
        "https://public.rpc.solanavibestation.com/"));


    static final List<String> GATEWAYS = Collections.unmodifiableList(Arrays.asList(
        "https://perma.online/",
        "https://turbo-gateway.com/",
        "https://ariospeedwagon.com/",
        "https://vilenarios.com/"));

    static Set<String> hosts() {
        Set<String> s = new HashSet<String>();
        for (String u : RPC_URLS) s.add(hostOf(u));
        for (String u : GATEWAYS) s.add(hostOf(u));
        return s;
    }

    private static String hostOf(String url) {
        return url.substring("https://".length(), url.length() - 1);
    }





    static SiteUpdater create(File storeRoot, String host, String bundleKey, String bundledRecord, String publisherBase58, String bundledConfigJson, long bundledSequence) {
        byte[] publisher = publisherBase58 == null ? null : Codec.address(publisherBase58);
        if (publisher == null || !Ed25519Verify.isUsablePublicKey(publisher)) return null;
        Http http = new HttpsFetcher(hosts(), 8000, 20000);
        return new SiteUpdater(new SnsResolver(http, new ArrayList<String>(RPC_URLS), 25), new ArweaveFetcher(http, new ArrayList<String>(GATEWAYS), publisher, 30),
            new VerifiedSiteStore(storeRoot), host, bundleKey, bundledRecord, bundledConfigJson, bundledSequence, 180);
    }
}
