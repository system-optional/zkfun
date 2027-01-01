package fun.zkfun.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Set;






final class HttpsFetcher implements Http {

    private static final java.util.concurrent.ScheduledExecutorService WATCHDOG = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(new java.util.concurrent.ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "zkfun-http-watchdog");
            t.setDaemon(true);
            return t;
        }
    });





    private static final java.util.concurrent.ExecutorService CLOSER = java.util.concurrent.Executors.newCachedThreadPool(new java.util.concurrent.ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "zkfun-http-closer");
            t.setDaemon(true);
            return t;
        }
    });
    private final Set<String> allowedHosts;
    private final int connectMs;
    private final int readMs;

    private final boolean plainLoopbackForTests;

    HttpsFetcher(Set<String> allowedHosts, int connectMs, int readMs) {
        this(allowedHosts, connectMs, readMs, false);
    }


    HttpsFetcher(Set<String> allowedHosts, int connectMs, int readMs, boolean plainLoopbackForTests) {
        this.plainLoopbackForTests = plainLoopbackForTests;
        this.allowedHosts = allowedHosts;
        this.connectMs = connectMs;
        this.readMs = readMs;
    }

    @Override
    public Response get(String url, String rangeHeader, int maxBytes, long deadlineNanos) throws IOException {
        HttpURLConnection c = open(url, deadlineNanos);
        java.util.concurrent.ScheduledFuture<?> cut = watch(c, deadlineNanos);
        try {
            c.setRequestMethod("GET");
            if (rangeHeader != null) c.setRequestProperty("Range", rangeHeader);
            return read(c, maxBytes, deadlineNanos);
        } finally {
            cut.cancel(false);
            closeAsync(c);
        }
    }

    @Override
    public Response postJson(String url, byte[] body, int maxBytes, long deadlineNanos) throws IOException {
        HttpURLConnection c = open(url, deadlineNanos);
        java.util.concurrent.ScheduledFuture<?> cut = watch(c, deadlineNanos);
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setFixedLengthStreamingMode(body.length);
            OutputStream out = c.getOutputStream();
            try {
                out.write(body);
            } finally {
                out.close();
            }
            return read(c, maxBytes, deadlineNanos);
        } finally {
            cut.cancel(false);
            closeAsync(c);
        }
    }

    private static java.util.concurrent.ScheduledFuture<?> watch(final HttpURLConnection c, long deadlineNanos) {
        long delay = Math.max(0, deadlineNanos - System.nanoTime());
        return WATCHDOG.schedule(new Runnable() { @Override public void run() { closeAsync(c); } }, delay, java.util.concurrent.TimeUnit.NANOSECONDS);
    }

    private static void closeAsync(final HttpURLConnection c) {
        try {
            CLOSER.execute(new Runnable() { @Override public void run() { c.disconnect(); } });
        } catch (RuntimeException e) {
            c.disconnect();
        }
    }

    private HttpURLConnection open(String url, long deadlineNanos) throws IOException {
        URL u = new URL(url);
        boolean testLoopback = plainLoopbackForTests && "http".equals(u.getProtocol()) && "127.0.0.1".equals(u.getHost()) && u.getUserInfo() == null;
        if ((!testLoopback && !"https".equals(u.getProtocol())) || u.getUserInfo() != null || (!testLoopback && u.getPort() != -1 && u.getPort() != 443) || !allowedHosts.contains(u.getHost())) {
            throw new IOException("host not allowed");
        }
        HttpURLConnection c = (HttpURLConnection) u.openConnection();
        c.setInstanceFollowRedirects(false);
        long leftMs = (deadlineNanos - System.nanoTime()) / 1000000L;
        if (leftMs <= 0) throw new IOException("deadline passed");
        c.setConnectTimeout((int) Math.min(connectMs, leftMs));
        c.setReadTimeout((int) Math.min(readMs, leftMs));
        c.setUseCaches(false);
        c.setRequestProperty("Accept-Encoding", "identity");
        c.setRequestProperty("User-Agent", "zkfun-app");
        return c;
    }

    private static Response read(HttpURLConnection c, int maxBytes, long deadlineNanos) throws IOException {
        int status = c.getResponseCode();
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in == null) return new Response(status, new byte[0]);

        return new Response(status, readBody(in, maxBytes, deadlineNanos));
    }


    static byte[] readBody(InputStream in, int maxBytes, long deadlineNanos) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        for (int n; (n = in.read(buf)) > 0; ) {
            if (out.size() + n > maxBytes) throw new IOException("answer too large");
            out.write(buf, 0, n);
            if (System.nanoTime() - deadlineNanos > 0) throw new IOException("deadline passed");
        }
        if (System.nanoTime() - deadlineNanos > 0) throw new IOException("deadline passed");
        return out.toByteArray();
    }
}
