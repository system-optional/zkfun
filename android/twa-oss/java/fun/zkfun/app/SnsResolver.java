package fun.zkfun.app;

import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;







final class SnsResolver {
    enum Status { OK, INVALID_NAME, NETWORK_ERROR, INSUFFICIENT_SOURCES, SOURCES_DISAGREE, NOT_REGISTERED, INVALID_RECORD, NO_ARWEAVE_RECORD, NOT_CONFIRMED_BY_OWNER }

    static final class Resolution {
        Status status;
        String arweave;
        String owner;
        int asked, valid, agreeing;
    }

    private final Http http;
    private final List<String> rpcUrls;
    private final long deadlineSeconds;

    SnsResolver(Http http, List<String> rpcUrls, long deadlineSeconds) {
        this.http = http;
        this.rpcUrls = rpcUrls;
        this.deadlineSeconds = deadlineSeconds;
    }

    static String request(byte[][] addresses) {
        StringBuilder sb = new StringBuilder("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getMultipleAccounts\",\"params\":[[");
        for (int i = 0; i < addresses.length; i++) {
            if (i > 0) sb.append(',');
            sb.append('"').append(Codec.base58(addresses[i])).append('"');
        }
        sb.append("],{\"encoding\":\"base64\",\"commitment\":\"finalized\"}]}");
        return sb.toString();
    }

    Resolution resolve(String host) {
        Resolution r = new Resolution();
        String[] parts = SnsAddresses.parseHost(host);
        if (parts == null) { r.status = Status.INVALID_NAME; return r; }
        SnsAddresses.Set set = SnsAddresses.derive(parts[0], parts[1]);
        final long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(deadlineSeconds);
        final byte[] body = request(SnsRecords.requestedAddresses(set)).getBytes(Charset.forName("UTF-8"));

        ExecutorService pool = Executors.newFixedThreadPool(Math.max(1, rpcUrls.size()));
        List<RpcQuorum.Answer> answers = new ArrayList<RpcQuorum.Answer>();
        try {
            List<Future<RpcQuorum.Answer>> futures = new ArrayList<Future<RpcQuorum.Answer>>();
            for (final String url : rpcUrls) {
                futures.add(pool.submit(new Callable<RpcQuorum.Answer>() {
                    @Override
                    public RpcQuorum.Answer call() {
                        try {
                            Http.Response resp = http.postJson(url, body, 64 * 1024, deadline);
                            if (resp.status != 200) return null;
                            return RpcQuorum.validate(new String(resp.body, Charset.forName("UTF-8")), SnsRecords.ACCOUNT_COUNT);
                        } catch (Exception e) {
                            return null;
                        }
                    }
                }));
            }
            long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(deadlineSeconds);
            for (Future<RpcQuorum.Answer> f : futures) {
                try {
                    answers.add(f.get(Math.max(1, end - System.nanoTime()), TimeUnit.NANOSECONDS));
                } catch (Exception e) {
                    f.cancel(true);
                    answers.add(null);
                }
            }
        } finally {
            pool.shutdownNow();
        }
        RpcQuorum.Decision d = RpcQuorum.decide(answers);
        r.asked = d.asked;
        r.valid = d.valid;
        r.agreeing = d.agreeing;
        if (d.status != RpcQuorum.Status.OK) {
            r.status = Status.valueOf(d.status.name());
            return r;
        }
        SnsRecords.Outcome o = SnsRecords.interpret(answers.get(d.chosen).accounts);
        r.owner = o.owner;
        r.arweave = o.arweave;
        r.status = Status.valueOf(o.status.name());
        return r;
    }
}
