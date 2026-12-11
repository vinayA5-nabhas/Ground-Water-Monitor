package com.example.bore.logging;

import java.io.IOException;
import java.net.URI;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.http.HttpRequest;
import org.springframework.http.client.ClientHttpRequestExecution;
import org.springframework.http.client.ClientHttpRequestInterceptor;
import org.springframework.http.client.ClientHttpResponse;

/**
 * Forwards the current request id to the services this one calls, and logs each outgoing call
 * with its status and duration. Lets one scan be followed across services in the log files.
 */
public class RequestIdClientInterceptor implements ClientHttpRequestInterceptor {

    private static final Logger log = LoggerFactory.getLogger(RequestIdClientInterceptor.class);

    @Override
    public ClientHttpResponse intercept(HttpRequest request, byte[] body, ClientHttpRequestExecution execution)
            throws IOException {
        String requestId = MDC.get(RequestLoggingFilter.MDC_KEY);
        if (requestId != null) {
            request.getHeaders().set(RequestLoggingFilter.REQUEST_ID_HEADER, requestId);
        }

        URI uri = request.getURI();
        long startNanos = System.nanoTime();
        try {
            ClientHttpResponse response = execution.execute(request, body);
            log.debug("{} {} -> {} in {} ms", request.getMethod(), uri,
                    response.getStatusCode().value(), elapsedMs(startNanos));
            return response;
        } catch (IOException ex) {
            log.warn("{} {} failed after {} ms: {}", request.getMethod(), uri, elapsedMs(startNanos), ex.toString());
            throw ex;
        }
    }

    private static long elapsedMs(long startNanos) {
        return (System.nanoTime() - startNanos) / 1_000_000L;
    }
}
