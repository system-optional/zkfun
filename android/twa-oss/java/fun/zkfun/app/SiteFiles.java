package fun.zkfun.app;

import java.io.IOException;






interface SiteFiles {

    SiteFile open(String relativePath) throws IOException;
}
