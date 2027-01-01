package fun.zkfun.app;

import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;












final class DataItem {
    private DataItem() { }

    static final int MAX_HEADER_BYTES = 8 * 1024;
    private static final int MAX_TAG_BYTES = 4096;
    private static final int MAX_TAGS = 128;
    private static final Charset ASCII = Charset.forName("US-ASCII");

    static final class Header {
        int signatureType;
        byte[] signature;
        byte[] owner;
        byte[] target = new byte[0];
        byte[] anchor = new byte[0];
        byte[] rawTags = new byte[0];
    }


    static Header parseHeader(byte[] b) {
        if (b == null || b.length < 2 || b.length > MAX_HEADER_BYTES) return null;
        Header h = new Header();
        h.signatureType = (b[0] & 0xff) | ((b[1] & 0xff) << 8);
        if (h.signatureType != 2 && h.signatureType != 4) return null;
        int off = 2;
        if (b.length - off < 64 + 32) return null;
        h.signature = Arrays.copyOfRange(b, off, off + 64);
        off += 64;
        h.owner = Arrays.copyOfRange(b, off, off + 32);
        off += 32;
        for (int field = 0; field < 2; field++) {
            if (off >= b.length || (b[off] & 0xff) > 1) return null;
            boolean present = b[off++] == 1;
            byte[] v = new byte[0];
            if (present) {
                if (b.length - off < 32) return null;
                v = Arrays.copyOfRange(b, off, off + 32);
                off += 32;
            }
            if (field == 0) h.target = v; else h.anchor = v;
        }
        if (b.length - off < 16) return null;
        long tagCount = u64(b, off), tagBytes = u64(b, off + 8);
        off += 16;
        if (tagCount < 0 || tagBytes < 0 || tagCount > MAX_TAGS || tagBytes > MAX_TAG_BYTES || tagBytes != b.length - off || (tagCount == 0) != (tagBytes == 0)) return null;
        h.rawTags = Arrays.copyOfRange(b, off, b.length);
        return h;
    }

    private static long u64(byte[] b, int o) {
        long v = 0;
        for (int i = 7; i >= 0; i--) v = (v << 8) | (b[o + i] & 0xffL);
        return v;
    }





    static boolean verify(Header h, byte[] data, String id, byte[] publisher) {
        if (h == null || publisher == null || publisher.length != 32 || !Arrays.equals(h.owner, publisher)) return false;
        return verifyAnyOwner(h, data, id);
    }





    static boolean verifyAnyOwner(Header h, byte[] data, String id) {
        if (h == null || data == null || h.owner == null || !Ed25519Verify.isUsablePublicKey(h.owner)) return false;
        byte[] idBytes = Codec.base64Url(id);
        if (idBytes == null || idBytes.length != 32) return false;
        try {
            if (!MessageDigest.isEqual(idBytes, MessageDigest.getInstance("SHA-256").digest(h.signature))) return false;
            byte[] hash = deepHash(new byte[][] { "dataitem".getBytes(ASCII), "1".getBytes(ASCII), Integer.toString(h.signatureType).getBytes(ASCII), h.owner, h.target, h.anchor, h.rawTags, data });
            byte[] message = h.signatureType == 4 ? Codec.hexLower(hash).getBytes(ASCII) : hash;
            return Ed25519Verify.verify(h.signature, message, h.owner);
        } catch (NoSuchAlgorithmException e) {
            return false;
        }
    }


    static byte[] deepHash(byte[][] items) throws NoSuchAlgorithmException {
        byte[] acc = sha384(("list" + items.length).getBytes(ASCII));
        for (byte[] item : items) {
            byte[] blob = sha384(concat(sha384(("blob" + item.length).getBytes(ASCII)), sha384(item)));
            acc = sha384(concat(acc, blob));
        }
        return acc;
    }

    private static byte[] sha384(byte[] in) throws NoSuchAlgorithmException {
        return MessageDigest.getInstance("SHA-384").digest(in);
    }

    private static byte[] concat(byte[] a, byte[] b) {
        return SnsAddresses.concat(a, b);
    }
}
