package com.example.bore.geo.config;

import com.example.bore.logging.RequestIdClientInterceptor;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.timelimiter.TimeLimiterConfig;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.cloud.circuitbreaker.resilience4j.Resilience4JCircuitBreakerFactory;
import org.springframework.cloud.circuitbreaker.resilience4j.Resilience4JConfigBuilder;
import org.springframework.cloud.client.circuitbreaker.Customizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

@Configuration
@EnableCaching
public class GeoClientsConfig {

    @Bean
    public RestClient geoRestClient() {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(4));
        factory.setReadTimeout(Duration.ofSeconds(12));

        return RestClient.builder()
                .requestFactory(factory)
                .defaultHeader(HttpHeaders.USER_AGENT, "AquaGlobe-GroundwaterPlatform/1.0")
                .build();
    }

    /**
     * Direct HTTP client to telemetry-service (replaces Eureka @LoadBalanced discovery for
     * 2-service local & Northflank internal DNS deployment, e.g. http://telemetry-service:8081).
     */
    @Bean
    public RestClient telemetryRestClient(
            @Value("${app.telemetry.base-url:http://localhost:8081}") String telemetryBaseUrl
    ) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(4));
        factory.setReadTimeout(Duration.ofSeconds(10));

        String normalized = telemetryBaseUrl.endsWith("/")
                ? telemetryBaseUrl.substring(0, telemetryBaseUrl.length() - 1)
                : telemetryBaseUrl;

        return RestClient.builder()
                .baseUrl(normalized)
                .requestFactory(factory)
                .requestInterceptor(new RequestIdClientInterceptor())
                .build();
    }

    @Bean
    public Customizer<Resilience4JCircuitBreakerFactory> defaultCircuitBreakerCustomizer() {
        return factory -> factory.configureDefault(id -> new Resilience4JConfigBuilder(id)
                .timeLimiterConfig(TimeLimiterConfig.custom()
                        .timeoutDuration(Duration.ofSeconds(13))
                        .build())
                .circuitBreakerConfig(CircuitBreakerConfig.custom()
                        .slidingWindowSize(10)
                        .minimumNumberOfCalls(4)
                        .failureRateThreshold(50f)
                        .waitDurationInOpenState(Duration.ofSeconds(30))
                        .build())
                .build());
    }
}
