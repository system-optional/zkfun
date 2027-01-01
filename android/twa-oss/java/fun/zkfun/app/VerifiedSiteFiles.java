package fun.zkfun.app;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.Set;


final class VerifiedSiteFiles implements SiteFiles {
    static final String CONFIG_NAME = "zkfun-site.json";

    private final File dir;
    private final Set<String> names;

    VerifiedSiteFiles(File dir, Set<String> names) {
        this.dir = dir;
        this.names = names;
    }

    @Override
    public SiteFile open(String relativePath) throws IOException {
        if (!names.contains(relativePath) || CONFIG_NAME.equals(relativePath)) return null;
        return new SiteFile(new FileInputStream(new File(dir, relativePath)));
    }
}
