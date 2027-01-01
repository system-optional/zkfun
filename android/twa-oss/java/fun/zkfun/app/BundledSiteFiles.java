package fun.zkfun.app;

import android.content.res.AssetManager;

import java.io.FileNotFoundException;
import java.io.IOException;


final class BundledSiteFiles implements SiteFiles {
    private final AssetManager assets;

    BundledSiteFiles(AssetManager assets) {
        this.assets = assets;
    }

    @Override
    public SiteFile open(String relativePath) throws IOException {
        try {
            return new SiteFile(assets.open("site/" + relativePath, AssetManager.ACCESS_STREAMING));
        } catch (FileNotFoundException e) {
            return null;
        }
    }
}
