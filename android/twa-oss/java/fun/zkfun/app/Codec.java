package fun.zkfun.app;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;





final class Codec {
    private Codec() { }

    private static final String B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    private static final String B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    private static final String B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

    static String base58(byte[] in) {
        int zeros = 0;
        while (zeros < in.length && in[zeros] == 0) zeros++;
        BigInteger n = new BigInteger(1, in);
        BigInteger fiftyEight = BigInteger.valueOf(58);
        StringBuilder sb = new StringBuilder();
        while (n.signum() > 0) {
            BigInteger[] qr = n.divideAndRemainder(fiftyEight);
            sb.append(B58.charAt(qr[1].intValue()));
            n = qr[0];
        }
        for (int i = 0; i < zeros; i++) sb.append('1');
        return sb.reverse().toString();
    }


    static byte[] base58Decode(String text, int maxBytes) {
        if (text == null || text.isEmpty() || text.length() > maxBytes * 138 / 100 + 1) return null;
        int zeros = 0;
        while (zeros < text.length() && text.charAt(zeros) == '1') zeros++;
        BigInteger n = BigInteger.ZERO;
        BigInteger fiftyEight = BigInteger.valueOf(58);
        for (int i = zeros; i < text.length(); i++) {
            int v = B58.indexOf(text.charAt(i));
            if (v < 0) return null;
            n = n.multiply(fiftyEight).add(BigInteger.valueOf(v));
        }
        byte[] mag = n.signum() == 0 ? new byte[0] : n.toByteArray();
        int skip = mag.length > 0 && mag[0] == 0 ? 1 : 0;
        int len = zeros + mag.length - skip;
        if (len > maxBytes) return null;
        byte[] out = new byte[len];
        System.arraycopy(mag, skip, out, zeros, mag.length - skip);
        return out;
    }


    static byte[] address(String text) {
        if (text == null || text.length() > 44) return null;
        byte[] b = base58Decode(text, 32);
        return b != null && b.length == 32 ? b : null;
    }


    static byte[] base64Strict(String s) {
        return decode(s, B64, true);
    }


    static byte[] base64Url(String s) {
        return decode(s, B64URL, false);
    }

    static String base64UrlEncode(byte[] in) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < in.length; i += 3) {
            int b0 = in[i] & 0xff, b1 = i + 1 < in.length ? in[i + 1] & 0xff : 0, b2 = i + 2 < in.length ? in[i + 2] & 0xff : 0;
            sb.append(B64URL.charAt(b0 >> 2)).append(B64URL.charAt(((b0 & 3) << 4) | (b1 >> 4)));
            if (i + 1 < in.length) sb.append(B64URL.charAt(((b1 & 15) << 2) | (b2 >> 6)));
            if (i + 2 < in.length) sb.append(B64URL.charAt(b2 & 63));
        }
        return sb.toString();
    }

    private static byte[] decode(String s, String alphabet, boolean padded) {
        if (s == null) return null;
        int end = s.length();
        if (padded) {
            if (end % 4 != 0) return null;
            int pad = 0;
            while (end > 0 && s.charAt(end - 1) == '=') { end--; pad++; }
            if (pad > 2) return null;
        }
        int rem = end % 4;
        if (rem == 1) return null;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int acc = 0, bits = 0;
        for (int i = 0; i < end; i++) {
            int v = alphabet.indexOf(s.charAt(i));
            if (v < 0) return null;
            acc = (acc << 6) | v;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((acc >> bits) & 0xff);
                acc &= (1 << bits) - 1;
            }
        }
        if (acc != 0) return null;
        return out.toByteArray();
    }

    static String hexLower(byte[] b) {
        char[] digits = "0123456789abcdef".toCharArray();
        char[] out = new char[b.length * 2];
        for (int i = 0; i < b.length; i++) {
            out[2 * i] = digits[(b[i] >> 4) & 15];
            out[2 * i + 1] = digits[b[i] & 15];
        }
        return new String(out);
    }

    static byte[] hex(String s) {
        if (s.length() % 2 != 0) return null;
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int hi = Character.digit(s.charAt(2 * i), 16), lo = Character.digit(s.charAt(2 * i + 1), 16);
            if (hi < 0 || lo < 0) return null;
            out[i] = (byte) (hi * 16 + lo);
        }
        return out;
    }
}
