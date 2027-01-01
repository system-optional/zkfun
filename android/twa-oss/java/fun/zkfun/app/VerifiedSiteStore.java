package fun.zkfun.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;








final class VerifiedSiteStore {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final String POINTER = "current";
    private static final String INDEX = ".index";
    private static final String SEQUENCE = "sequence";

    private static final java.util.Set<String> LOADED = java.util.Collections.synchronizedSet(new HashSet<String>());
    private final File root;

    VerifiedSiteStore(File root) {
        this.root = root;
    }

    static final class Loaded {
        final String record;
        final VerifiedSiteFiles files;
        final String configJson;

        Loaded(String record, VerifiedSiteFiles files, String configJson) {
            this.record = record;
            this.files = files;
            this.configJson = configJson;
        }
    }

    static String dirName(String record) {
        try {
            return Codec.hexLower(MessageDigest.getInstance("SHA-256").digest(record.getBytes(UTF8)));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }


    Loaded load(String bundleKey, String bundledConfigJson) {
        try {
            File p = new File(root, POINTER);
            if (!p.isFile()) return null;
            String[] lines = new String(readAll(p, 4096), UTF8).split("\n", -1);
            if (lines.length < 2 || !lines[0].equals(bundleKey)) return null;
            return open(lines[1], bundledConfigJson);
        } catch (Exception e) {
            return null;
        }
    }


    String currentRecord(String bundleKey, String bundledConfigJson) {
        Loaded l = load(bundleKey, bundledConfigJson);
        return l == null ? null : l.record;
    }

    private Loaded open(String record, String bundledConfigJson) throws Exception {
        File dir = new File(root, dirName(record));
        File idx = new File(dir, INDEX);
        if (!idx.isFile()) return null;
        Set<String> names = new HashSet<String>();
        for (String line : new String(readAll(idx, 1 << 20), UTF8).split("\n")) {
            if (line.isEmpty()) continue;
            int tab = line.indexOf('\t');
            if (tab != 64) return null;
            String path = line.substring(65);
            if (SitePaths.fileFor("/" + path, "index.html") == null) return null;
            File f = new File(dir, path);
            if (!f.isFile() || !sha256(readAll(f, 64 << 20)).equals(line.substring(0, 64))) return null;
            names.add(path);
        }
        if (!names.contains("index.html") || !names.contains(VerifiedSiteFiles.CONFIG_NAME)) return null;
        String config = new String(readAll(new File(dir, VerifiedSiteFiles.CONFIG_NAME), 1 << 20), UTF8);
        if (SiteConfigCheck.problem(config, bundledConfigJson) != null) return null;
        LOADED.add(new File(root, dirName(record)).getAbsolutePath());
        return new Loaded(record, new VerifiedSiteFiles(dir, names), config);
    }





    boolean commit(String record, String bundleKey, Map<String, byte[]> files, long sequence) {
        File tmp = null;
        try {
            if (!root.isDirectory() && !root.mkdirs()) return false;
            String previous = readPointerRecord();
            File finalDir = new File(root, dirName(record));
            tmp = new File(root, "tmp-" + System.nanoTime());
            if (!tmp.mkdir()) return false;
            StringBuilder index = new StringBuilder();
            for (Map.Entry<String, byte[]> e : files.entrySet()) {
                File f = new File(tmp, e.getKey());
                File parent = f.getParentFile();
                if (!parent.isDirectory() && !parent.mkdirs()) return false;
                writeFile(f, e.getValue());
                index.append(sha256(e.getValue())).append('\t').append(e.getKey()).append('\n');
            }
            writeFile(new File(tmp, INDEX), index.toString().getBytes(UTF8));
            if (LOADED.contains(finalDir.getAbsolutePath())) {

            } else {
                if (finalDir.exists()) deleteTree(finalDir);
                if (!tmp.renameTo(finalDir)) return false;
                tmp = null;
            }
            if (sequence > highestSequence()) {
                File stmp = new File(root, SEQUENCE + ".tmp");
                writeFile(stmp, Long.toString(sequence).getBytes(UTF8));
                if (!stmp.renameTo(new File(root, SEQUENCE))) return false;
            }
            File ptmp = new File(root, POINTER + ".tmp");
            writeFile(ptmp, (bundleKey + "\n" + record + "\n").getBytes(UTF8));
            if (!ptmp.renameTo(new File(root, POINTER))) return false;
            prune(dirName(record), previous == null ? null : dirName(previous));
            return true;
        } catch (IOException e) {
            return false;
        } finally {
            if (tmp != null) deleteTree(tmp);
        }
    }


    static void clearLoadedForTests() {
        LOADED.clear();
    }


    long highestSequence() {
        try {
            File f = new File(root, SEQUENCE);
            if (!f.isFile()) return -1;
            return Long.parseLong(new String(readAll(f, 64), UTF8).trim());
        } catch (Exception e) {
            return -1;
        }
    }


    void clearPointer() {
        new File(root, POINTER).delete();
    }

    private String readPointerRecord() {
        try {
            File p = new File(root, POINTER);
            if (!p.isFile()) return null;
            String[] lines = new String(readAll(p, 4096), UTF8).split("\n", -1);
            return lines.length >= 2 ? lines[1] : null;
        } catch (IOException e) {
            return null;
        }
    }

    private void prune(String keepA, String keepB) {
        File[] kids = root.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            String n = k.getName();
            if (n.equals(POINTER) || n.equals(SEQUENCE) || LOADED.contains(k.getAbsolutePath()) || n.equals(keepA) || (keepB != null && n.equals(keepB))) continue;
            deleteTree(k);
        }
    }

    private static void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }

    private static void writeFile(File f, byte[] data) throws IOException {
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(data);
            out.getFD().sync();
        } finally {
            out.close();
        }
    }

    static byte[] readAll(File f, int max) throws IOException {
        InputStream in = new FileInputStream(f);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) {
                if (out.size() + n > max) throw new IOException("file too large");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    static String sha256(byte[] b) {
        try {
            return Codec.hexLower(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }


    List<String> folders() {
        List<String> out = new ArrayList<String>();
        File[] kids = root.listFiles();
        if (kids != null) for (File k : kids) out.add(k.getName());
        return out;
    }
}
