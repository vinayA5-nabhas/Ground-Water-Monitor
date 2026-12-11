package com.example.bore.config;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
public class ServiceClientConfig {

    @Bean(destroyMethod = "close")
    public ExecutorService boreVirtualExecutor() {
        return Executors.newVirtualThreadPerTaskExecutor();
    }
}
