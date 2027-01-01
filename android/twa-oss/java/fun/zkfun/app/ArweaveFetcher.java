package fun.zkfun.app;

import java.nio.charset.Charset;
import java.util.List;
import java.util.Map;













final class ArweaveFetcher {
    private final Http http;
    private final List<String> gateways;
    private final byte[] publisher;
    private final long perRequestNanos;

    ArweaveFetcher(Http http, List<String> gateways, byte[] publisher, long perRequestSeconds) {
        this.http = http;
        this.gateways = gateways;
        this.publisher = publisher;
        this.perRequestNanos = perRequestSeconds * 1000000000L;
    }

    ArweaveFetcher(Http http, List<String> gateways, byte[] publisher) {
        this(http, gateways, publisher, 30);
    }


    private long cap(long overallDeadline) {
        long own = System.nanoTime() + perRequestNanos;
        return overallDeadline - own < 0 ? overallDeadline : own;
    }


    byte[] fetchManifest(String id, int maxDataBytes, long deadlineNanos) {
        return fetch(id, maxDataBytes, deadlineNanos, true);
    }


    byte[] fetchFile(String id, int maxDataBytes, long deadlineNanos) {
        return fetch(id, maxDataBytes, deadlineNanos, false);
    }

    private byte[] fetch(String id, int maxDataBytes, long deadlineNanos, boolean publisherOnly) {
        if (!SnsRecords.isArweaveId(id)) return null;
        for (String gw : gateways) {
            if (System.nanoTime() - deadlineNanos > 0) return null;
            try {
                byte[] data = fetchFrom(gw, id, maxDataBytes, deadlineNanos, publisherOnly);
                if (data != null) return data;
            } catch (Exception e) {

            }
        }
        return null;
    }

    private byte[] fetchFrom(String gw, String id, int maxDataBytes, long deadline, boolean publisherOnly) throws Exception {
        Http.Response offsets = http.get(gw + "ar-io/offsets/" + id, null, 4096, cap(deadline));
        if (offsets.status != 200) return null;
        Map<String, Object> o = Json.object(new String(offsets.body, Charset.forName("UTF-8")));
        Object bundle = o.get("rootTxId");
        long start = integer(o.get("rootOffset")), dataStart = integer(o.get("rootDataOffset")), size = integer(o.get("size"));
        if (!(bundle instanceof String) || !SnsRecords.isArweaveId((String) bundle) || start < 0 || dataStart <= start || size < 0) return null;
        long headerLength = dataStart - start;
        if (headerLength < 98 || headerLength > DataItem.MAX_HEADER_BYTES || size < headerLength || size - headerLength > maxDataBytes) return null;
        Http.Response head = http.get(gw + "raw/" + bundle, "bytes=" + start + "-" + (start + headerLength - 1), (int) headerLength + 1, cap(deadline));
        if (head.status != 206 || head.body.length != headerLength) return null;
        DataItem.Header header = DataItem.parseHeader(head.body);
        if (header == null) return null;
        Http.Response data = http.get(gw + "raw/" + id, null, maxDataBytes, cap(deadline));
        if (data.status != 200 || data.body.length != size - headerLength) return null;
        return (publisherOnly ? DataItem.verify(header, data.body, id, publisher) : DataItem.verifyAnyOwner(header, data.body, id)) ? data.body : null;
    }

    private static long integer(Object v) {
        if (v instanceof Long) return (Long) v;
        return -1;
    }
}
