package com.example.bore.logging;

import java.util.Map;
import java.util.concurrent.Executor;
import java.util.function.Supplier;
import org.slf4j.MDC;

/**
 * Carries the request id (and any other MDC values) into threads that did not start the request.
 * MDC is thread-local, so without this, work handed to an executor or a circuit breaker would log
 * without the request id.
 */
public final class MdcSupport {

    private MdcSupport() {
    }

    public static Executor executor(Executor delegate) {
        return task -> {
            Map<String, String> context = MDC.getCopyOfContextMap();
            delegate.execute(() -> {
                Map<String, String> previous = MDC.getCopyOfContextMap();
                restore(context);
                try {
                    task.run();
                } finally {
                    restore(previous);
                }
            });
        };
    }

    public static <T> Supplier<T> supplier(Supplier<T> supplier) {
        Map<String, String> context = MDC.getCopyOfContextMap();
        return () -> {
            Map<String, String> previous = MDC.getCopyOfContextMap();
            restore(context);
            try {
                return supplier.get();
            } finally {
                restore(previous);
            }
        };
    }

    private static void restore(Map<String, String> context) {
        if (context == null) {
            MDC.clear();
        } else {
            MDC.setContextMap(context);
        }
    }
}
