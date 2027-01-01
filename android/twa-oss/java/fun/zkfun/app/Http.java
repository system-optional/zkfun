package fun.zkfun.app;

import java.io.IOException;


interface Http {
    final class Response {
        final int status;
        final byte[] body;

        Response(int status, byte[] body) {
            this.status = status;
            this.body = body;
        }
    }





    Response get(String url, String rangeHeader, int maxBytes, long deadlineNanos) throws IOException;


    Response postJson(String url, byte[] body, int maxBytes, long deadlineNanos) throws IOException;
}
