package com.example.geo;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.cache.annotation.EnableCaching;

@SpringBootApplication
@EnableCaching
public class GeoEnrichmentApplication {
    public static void main(String[] args) {
        SpringApplication.run(GeoEnrichmentApplication.class, args);
    }
}