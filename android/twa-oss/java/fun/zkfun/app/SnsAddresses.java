package fun.zkfun.app;

import java.io.ByteArrayOutputStream;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;







final class SnsAddresses {
    private SnsAddresses() { }

    static final byte[] NAME_PROGRAM = Codec.address("namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX");
    static final byte[] ROOT_DOMAIN = Codec.address("58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx");
    static final byte[] NAME_TOKENIZER_PROGRAM = Codec.address("nftD3vbNkNqfj2Sd3HZwbpw4BxxKWr4AjGb9X38JeZk");
    static final byte[] CENTRAL_STATE_DOMAIN_RECORDS = Codec.address("2pMnqHvei2N5oDcVGCRdZx48gqti199wr5CsyTTafsbo");
    private static final byte[] ZERO = new byte[32];
    private static final Charset UTF8 = Charset.forName("UTF-8");


    static final String[] KIND_LABELS = { "IPFS", "ARWV", "url" };
    static final int ARWV = 1;


    static final class Set {
        byte[] nameAccount;
        byte[] nftRecord;
        final byte[][] v2 = new byte[3][];
        final byte[][] v1 = new byte[3][];
    }


    static String[] parseHost(String host) {
        if (host == null || host.length() <= 4 || host.length() > 253 || !host.endsWith(".sns")) return null;
        String rest = host.substring(0, host.length() - 4);
        String[] labels = rest.split("\\.", -1);
        if (labels.length < 1 || labels.length > 2) return null;
        for (String l : labels) {
            if (l.isEmpty() || l.length() > 63 || l.startsWith("xn--")) return null;
            for (int i = 0; i < l.length(); i++) {
                char c = l.charAt(i);
                if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return null;
            }
        }
        return labels.length == 1 ? new String[] { labels[0], "" } : new String[] { labels[1], labels[0] };
    }

    static Set derive(String domain, String subdomain) {
        try {
            byte[] account = nameAddress(domain.getBytes(UTF8), ROOT_DOMAIN, ZERO);
            if (subdomain != null && !subdomain.isEmpty()) {
                byte[] text = concat(new byte[] { 0 }, subdomain.getBytes(UTF8));
                account = nameAddress(text, account, ZERO);
            }
            Set set = new Set();
            set.nameAccount = account;
            set.nftRecord = findProgramAddress(new byte[][] { "nft_record".getBytes(UTF8), account }, NAME_TOKENIZER_PROGRAM);
            for (int i = 0; i < 3; i++) {
                byte[] label = KIND_LABELS[i].getBytes(UTF8);
                set.v2[i] = nameAddress(concat(new byte[] { 2 }, label), account, CENTRAL_STATE_DOMAIN_RECORDS);
                set.v1[i] = nameAddress(concat(new byte[] { 1 }, label), account, ZERO);
            }
            return set;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] nameAddress(byte[] text, byte[] parent, byte[] nameClass) throws NoSuchAlgorithmException {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        md.update("SPL Name Service".getBytes(UTF8));
        md.update(text);
        return findProgramAddress(new byte[][] { md.digest(), nameClass, parent }, NAME_PROGRAM);
    }


    static byte[] findProgramAddress(byte[][] seeds, byte[] program) throws NoSuchAlgorithmException {
        ByteArrayOutputStream prefix = new ByteArrayOutputStream();
        for (byte[] seed : seeds) {
            if (seed.length > 32) throw new IllegalArgumentException("seed too long");
            prefix.write(seed, 0, seed.length);
        }
        byte[] marker = "ProgramDerivedAddress".getBytes(UTF8);
        for (int bump = 255; bump >= 0; bump--) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            md.update(prefix.toByteArray());
            md.update((byte) bump);
            md.update(program);
            md.update(marker);
            byte[] candidate = md.digest();
            if (!Ed25519Verify.isOnCurve(candidate)) return candidate;
        }
        throw new IllegalStateException("no program address");
    }

    static byte[] concat(byte[] a, byte[] b) {
        byte[] out = new byte[a.length + b.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }
}
