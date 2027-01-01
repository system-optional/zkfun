package fun.zkfun.app;

import java.math.BigInteger;
import java.security.MessageDigest;






final class Ed25519Verify {
    private static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger Q = BigInteger.ONE.shiftLeft(252).add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger D = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P);
    private static final BigInteger SQRT_M1 = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P);
    private static final BigInteger[] G;

    static {
        BigInteger y = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P);
        BigInteger x = recoverX(y, 0);
        G = new BigInteger[] { x, y, BigInteger.ONE, x.multiply(y).mod(P) };
    }

    private Ed25519Verify() { }


    private static BigInteger recoverX(BigInteger y, int sign) {
        BigInteger x2 = y.multiply(y).subtract(BigInteger.ONE).multiply(D.multiply(y).multiply(y).add(BigInteger.ONE).modInverse(P)).mod(P);
        BigInteger x = x2.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P);
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) x = x.multiply(SQRT_M1).mod(P);
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) return null;
        if (x.signum() == 0 && sign == 1) return null;
        if ((x.testBit(0) ? 1 : 0) != sign) x = P.subtract(x);
        return x;
    }

    private static BigInteger[] add(BigInteger[] p, BigInteger[] q) {
        BigInteger a = p[1].subtract(p[0]).multiply(q[1].subtract(q[0])).mod(P);
        BigInteger b = p[1].add(p[0]).multiply(q[1].add(q[0])).mod(P);
        BigInteger c = BigInteger.valueOf(2).multiply(p[3]).multiply(q[3]).multiply(D).mod(P);
        BigInteger d = BigInteger.valueOf(2).multiply(p[2]).multiply(q[2]).mod(P);
        BigInteger e = b.subtract(a), f = d.subtract(c), g = d.add(c), h = b.add(a);
        return new BigInteger[] { e.multiply(f).mod(P), g.multiply(h).mod(P), f.multiply(g).mod(P), e.multiply(h).mod(P) };
    }

    private static BigInteger[] mul(BigInteger s, BigInteger[] point) {
        BigInteger[] r = { BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO };
        BigInteger[] p = point;
        for (int i = 0; i < s.bitLength(); i++) {
            if (s.testBit(i)) r = add(r, p);
            p = add(p, p);
        }
        return r;
    }

    private static byte[] compress(BigInteger[] p) {
        BigInteger zinv = p[2].modInverse(P);
        BigInteger x = p[0].multiply(zinv).mod(P);
        BigInteger y = p[1].multiply(zinv).mod(P);
        return littleEndian(y.or(x.testBit(0) ? BigInteger.ONE.shiftLeft(255) : BigInteger.ZERO), 32);
    }

    private static byte[] littleEndian(BigInteger v, int len) {
        byte[] out = new byte[len];
        for (int i = 0; i < len; i++) out[i] = v.shiftRight(8 * i).and(BigInteger.valueOf(255)).byteValue();
        return out;
    }

    private static BigInteger fromLittleEndian(byte[] b, int from, int len) {
        BigInteger v = BigInteger.ZERO;
        for (int i = from + len - 1; i >= from; i--) v = v.shiftLeft(8).or(BigInteger.valueOf(b[i] & 0xff));
        return v;
    }


    private static BigInteger[] decode(byte[] enc, int from) {
        byte[] yb = new byte[32];
        System.arraycopy(enc, from, yb, 0, 32);
        int sign = (yb[31] >> 7) & 1;
        yb[31] &= 0x7f;
        BigInteger y = fromLittleEndian(yb, 0, 32);
        if (y.compareTo(P) >= 0) return null;
        BigInteger x = recoverX(y, sign);
        if (x == null) return null;
        return new BigInteger[] { x, y, BigInteger.ONE, x.multiply(y).mod(P) };
    }

    private static final byte[] IDENTITY = identityEncoding();

    private static byte[] identityEncoding() {
        byte[] b = new byte[32];
        b[0] = 1;
        return b;
    }


    static boolean isUsablePublicKey(byte[] publicKey) {
        if (publicKey == null || publicKey.length != 32) return false;
        BigInteger[] a = decode(publicKey, 0);
        return a != null && !MessageDigest.isEqual(compress(mul(BigInteger.valueOf(8), a)), IDENTITY);
    }

    static boolean verify(byte[] signature, byte[] message, byte[] publicKey) {
        if (signature == null || message == null || publicKey == null || signature.length != 64 || publicKey.length != 32) return false;
        try {

            if (!isUsablePublicKey(publicKey)) return false;
            BigInteger[] a = decode(publicKey, 0);
            BigInteger[] r = decode(signature, 0);
            if (a == null || r == null) return false;
            BigInteger s = fromLittleEndian(signature, 32, 32);
            if (s.compareTo(Q) >= 0) return false;
            MessageDigest md = MessageDigest.getInstance("SHA-512");
            md.update(signature, 0, 32);
            md.update(publicKey);
            md.update(message);
            BigInteger k = fromLittleEndian(md.digest(), 0, 64).mod(Q);
            byte[] left = compress(mul(s, G));
            byte[] right = compress(add(r, mul(k, a)));
            return MessageDigest.isEqual(left, right);
        } catch (java.security.NoSuchAlgorithmException e) {
            return false;
        }
    }






    static boolean isOnCurve(byte[] bytes) {
        byte[] yb = bytes.clone();
        yb[31] &= 0x7f;
        BigInteger y = fromLittleEndian(yb, 0, 32).mod(P);
        BigInteger y2 = y.multiply(y).mod(P);
        BigInteger u = y2.subtract(BigInteger.ONE).mod(P);
        BigInteger v = D.multiply(y2).add(BigInteger.ONE).mod(P);
        if (v.signum() == 0) return false;
        BigInteger t = u.multiply(v.modInverse(P)).mod(P);
        if (t.signum() == 0) return true;
        return t.modPow(P.subtract(BigInteger.ONE).shiftRight(1), P).equals(BigInteger.ONE);
    }
}
