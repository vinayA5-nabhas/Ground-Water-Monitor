package com.example.groundwater.logging;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Logs each request with its status and duration, and tags every log line written during the
 * request with a request id (MDC key "requestId"). The id comes from the incoming X-Request-Id
 * header when it is well formed, otherwise a new one is generated. It is echoed in the response
 * header, so an error seen in the UI can be matched to the server log.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestLoggingFilter extends OncePerRequestFilter {

    public static final String REQUEST_ID_HEADER = "X-Request-Id";
    public static final String MDC_KEY = "requestId";

    private static final Logger log = LoggerFactory.getLogger(RequestLoggingFilter.class);
    private static final Pattern WELL_FORMED_ID = Pattern.compile("[A-Za-z0-9-]{1,64}");

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String requestId = resolveRequestId(request.getHeader(REQUEST_ID_HEADER));
        MDC.put(MDC_KEY, requestId);
        response.setHeader(REQUEST_ID_HEADER, requestId);

        String target = request.getMethod() + " " + request.getRequestURI()
                + (request.getQueryString() == null ? "" : "?" + request.getQueryString());
        long startNanos = System.nanoTime();
        log.debug("--> {}", target);

        try {
            chain.doFilter(request, response);
            logCompletion(target, response.getStatus(), startNanos);
        } catch (IOException | ServletException | RuntimeException ex) {
            log.error("<-- {} failed after {} ms: {}", target, elapsedMs(startNanos), ex.toString());
            throw ex;
        } finally {
            MDC.remove(MDC_KEY);
        }
    }

    private static void logCompletion(String target, int status, long startNanos) {
        long ms = elapsedMs(startNanos);
        if (status >= 500) {
            log.error("<-- {} {} in {} ms", status, target, ms);
        } else if (status >= 400) {
            log.warn("<-- {} {} in {} ms", status, target, ms);
        } else {
            log.info("<-- {} {} in {} ms", status, target, ms);
        }
    }

    private static long elapsedMs(long startNanos) {
        return (System.nanoTime() - startNanos) / 1_000_000L;
    }

    private static String resolveRequestId(String header) {
        if (header != null && WELL_FORMED_ID.matcher(header).matches()) {
            return header;
        }
        return UUID.randomUUID().toString().substring(0, 8);
    }
}
