package fun.zkfun.app;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;







final class RpcQuorum {
    private RpcQuorum() { }

    static final int MIN_AGREE = 2;

    static final class Account {
        final byte[] owner;
        final byte[] data;

        Account(byte[] owner, byte[] data) {
            this.owner = owner;
            this.data = data;
        }
    }

    static final class Answer {
        boolean ok;
        List<Account> accounts;
        String fingerprint;
    }

    enum Status { OK, NETWORK_ERROR, INSUFFICIENT_SOURCES, SOURCES_DISAGREE }

    static final class Decision {
        Status status;

        int chosen = -1;
        int asked;
        int valid;
        int agreeing;
    }


    static Answer validate(String json, int expectedCount) {
        Answer bad = new Answer();
        try {
            Map<String, Object> root = Json.object(json);
            Object err = root.get("error");
            if (err != null && err != Json.NULL) return bad;
            Object resultObj = root.get("result");
            if (!(resultObj instanceof Map)) return bad;
            @SuppressWarnings("unchecked")
            Map<String, Object> result = (Map<String, Object>) resultObj;
            Object ctx = result.get("context");
            if (!(ctx instanceof Map)) return bad;
            Object slot = ((Map<?, ?>) ctx).get("slot");
            boolean slotOk = (slot instanceof Long && ((Long) slot) > 0) || (slot instanceof Double && ((Double) slot) > 0 && ((Double) slot) < 9007199254740992.0 && Math.floor((Double) slot) == (Double) slot);
            if (!slotOk) return bad;
            Object valueObj = result.get("value");
            if (!(valueObj instanceof List) || ((List<?>) valueObj).size() != expectedCount) return bad;
            Answer a = new Answer();
            a.accounts = new ArrayList<Account>();
            StringBuilder fp = new StringBuilder();
            for (Object entry : (List<?>) valueObj) {
                if (entry == Json.NULL) {
                    a.accounts.add(null);
                    fp.append("-;");
                    continue;
                }
                if (!(entry instanceof Map)) return bad;
                Map<?, ?> m = (Map<?, ?>) entry;
                Object owner = m.get("owner");
                Object data = m.get("data");
                if (!(owner instanceof String) || !(data instanceof List) || ((List<?>) data).size() != 2) return bad;
                Object b64 = ((List<?>) data).get(0), enc = ((List<?>) data).get(1);
                if (!(b64 instanceof String) || !"base64".equals(enc)) return bad;
                byte[] ownerBytes = Codec.address((String) owner);
                byte[] dataBytes = Codec.base64Strict((String) b64);
                if (ownerBytes == null || dataBytes == null) return bad;
                a.accounts.add(new Account(ownerBytes, dataBytes));
                fp.append(Codec.hexLower(ownerBytes)).append(':').append(Codec.hexLower(dataBytes)).append(';');
            }
            a.fingerprint = fp.toString();
            a.ok = true;
            return a;
        } catch (Json.JsonException e) {
            return bad;
        }
    }


    static Decision decide(List<Answer> answers) {
        Map<String, List<Integer>> groups = new LinkedHashMap<String, List<Integer>>();
        int valid = 0;
        for (int i = 0; i < answers.size(); i++) {
            Answer a = answers.get(i);
            if (a == null || !a.ok) continue;
            valid++;
            List<Integer> g = groups.get(a.fingerprint);
            if (g == null) { g = new ArrayList<Integer>(); groups.put(a.fingerprint, g); }
            g.add(i);
        }
        List<Integer> best = null;
        boolean tied = false;
        for (List<Integer> g : groups.values()) {
            if (best == null || g.size() > best.size()) { best = g; tied = false; }
            else if (g.size() == best.size()) tied = true;
        }
        Decision d = new Decision();
        d.asked = answers.size();
        d.valid = valid;
        d.agreeing = best == null ? 0 : best.size();
        if (valid == 0) d.status = Status.NETWORK_ERROR;
        else if (best.size() >= MIN_AGREE && !tied) { d.status = Status.OK; d.chosen = best.get(0); }
        else if (valid < MIN_AGREE) d.status = Status.INSUFFICIENT_SOURCES;
        else d.status = Status.SOURCES_DISAGREE;
        return d;
    }
}
