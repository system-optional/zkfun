package fun.zkfun.app;

import java.util.Arrays;
import java.util.List;








final class SnsRecords {
    private SnsRecords() { }

    enum Status { OK, NOT_REGISTERED, INVALID_RECORD, NO_ARWEAVE_RECORD, NOT_CONFIRMED_BY_OWNER }

    static final class Outcome {
        Status status;

        String owner;

        String arweave;
        int tier;
    }


    static final int ACCOUNT_COUNT = 4;

    static byte[][] requestedAddresses(SnsAddresses.Set set) {
        return new byte[][] { set.nameAccount, set.nftRecord, set.v2[SnsAddresses.ARWV], set.v1[SnsAddresses.ARWV] };
    }

    private static final int REGISTRY_HEADER = 96;
    private static final int OWNER_OFFSET = 32;
    private static final int RECORD_HEADER = 8;

    static Outcome interpret(List<RpcQuorum.Account> accounts) {
        Outcome out = new Outcome();
        if (accounts.size() != ACCOUNT_COUNT) { out.status = Status.INVALID_RECORD; return out; }
        RpcQuorum.Account name = accounts.get(0);
        if (name == null) { out.status = Status.NOT_REGISTERED; return out; }
        if (!Arrays.equals(name.owner, SnsAddresses.NAME_PROGRAM) || name.data.length < REGISTRY_HEADER) { out.status = Status.INVALID_RECORD; return out; }
        byte[] owner = Arrays.copyOfRange(name.data, OWNER_OFFSET, OWNER_OFFSET + 32);
        out.owner = Codec.base58(owner);

        RpcQuorum.Account nft = accounts.get(1);
        boolean tokenized = nft != null && Arrays.equals(nft.owner, SnsAddresses.NAME_TOKENIZER_PROGRAM) && nft.data.length > 0 && nft.data[0] == 2;

        int bestTier = 0;
        String best = null;
        boolean present = false;

        RpcQuorum.Account v2 = accounts.get(2);
        if (v2 != null) {
            present = true;
            byte[] d = v2.data;
            if (Arrays.equals(v2.owner, SnsAddresses.NAME_PROGRAM) && d.length >= REGISTRY_HEADER + RECORD_HEADER) {
                int staleness = u16(d, REGISTRY_HEADER);
                int roa = u16(d, REGISTRY_HEADER + 2);
                long contentLength = u32(d, REGISTRY_HEADER + 4);
                int stalenessLen = validationLength(staleness), roaLen = validationLength(roa);
                long bodyLen = d.length - REGISTRY_HEADER - RECORD_HEADER;
                if (stalenessLen >= 0 && roaLen >= 0 && (long) stalenessLen + roaLen <= bodyLen && contentLength <= bodyLen - stalenessLen - roaLen) {
                    int base = REGISTRY_HEADER + RECORD_HEADER;
                    byte[] stalenessId = Arrays.copyOfRange(d, base, base + stalenessLen);
                    int contentStart = base + stalenessLen + roaLen;
                    String value = validateArweaveValue(new String(d, contentStart, (int) contentLength, java.nio.charset.Charset.forName("UTF-8")), d, contentStart, (int) contentLength);
                    if (value != null) {
                        boolean fresh = !tokenized && staleness == 1 && Arrays.equals(stalenessId, owner);
                        int tier = fresh ? 1 : 3;
                        if (tokenized) tier = Math.max(3, tier);
                        if (best == null || tier < bestTier) { best = value; bestTier = tier; }
                    }
                }
            }
        }

        RpcQuorum.Account v1 = accounts.get(3);
        if (v1 != null) {
            present = true;
            byte[] d = v1.data;
            if (Arrays.equals(v1.owner, SnsAddresses.NAME_PROGRAM) && d.length >= REGISTRY_HEADER) {
                byte[] recordOwner = Arrays.copyOfRange(d, OWNER_OFFSET, OWNER_OFFSET + 32);
                int end = REGISTRY_HEADER;
                while (end < d.length && d[end] != 0) end++;
                String value = validateArweaveValue(new String(d, REGISTRY_HEADER, end - REGISTRY_HEADER, java.nio.charset.Charset.forName("UTF-8")), d, REGISTRY_HEADER, end - REGISTRY_HEADER);
                if (value != null) {
                    boolean consistent = !tokenized && Arrays.equals(recordOwner, owner);
                    int tier = consistent ? 2 : 4;
                    if (tokenized) tier = Math.max(3, tier);
                    if (best == null || tier < bestTier) { best = value; bestTier = tier; }
                }
            }
        }
        if (!present) { out.status = Status.NO_ARWEAVE_RECORD; return out; }
        if (best == null) { out.status = Status.INVALID_RECORD; return out; }
        out.tier = bestTier;
        if (bestTier > 2) { out.status = Status.NOT_CONFIRMED_BY_OWNER; return out; }
        out.status = Status.OK;
        out.arweave = best;
        return out;
    }

    private static int validationLength(int v) {
        switch (v) {
            case 0: return 0;
            case 1: case 3: return 32;
            case 2: return 20;
            default: return -1;
        }
    }

    private static int u16(byte[] d, int o) { return (d[o] & 0xff) | ((d[o + 1] & 0xff) << 8); }
    private static long u32(byte[] d, int o) { return (d[o] & 0xffL) | ((d[o + 1] & 0xffL) << 8) | ((d[o + 2] & 0xffL) << 16) | ((d[o + 3] & 0xffL) << 24); }






    static String validateArweaveValue(String text, byte[] raw, int from, int len) {
        if (len == 0 || len > 2048) return null;
        for (int i = from; i < from + len; i++) {
            int b = raw[i] & 0xff;
            if (b < 0x20 || b == 0x7f) return null;
        }
        return validateArweaveValue(text);
    }

    static String validateArweaveValue(String text) {
        String t = text.trim();
        if (t.isEmpty() || t.length() > 2048) return null;
        if (t.startsWith("arwv://")) t = t.substring(7); else if (t.startsWith("ar://")) t = t.substring(5);
        int slash = t.indexOf('/');
        String id = slash < 0 ? t : t.substring(0, slash);
        if (!isArweaveId(id)) return null;
        if (slash < 0) return id;
        String path = t.substring(slash);
        if (path.equals("/")) return id;
        String[] segs = path.substring(1).split("/", -1);
        for (String s : segs) {
            if (s.isEmpty() || s.equals(".") || s.equals("..")) return null;
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c < 0x21 || c > 0x7e || c == '\\' || c == '?' || c == '#' || c == '%') return null;
            }
        }
        return id + path;
    }

    static boolean isArweaveId(String s) {
        if (s.length() != 43) return false;
        for (int i = 0; i < 43; i++) {
            char c = s.charAt(i);
            if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_')) return false;
        }
        return true;
    }
}
