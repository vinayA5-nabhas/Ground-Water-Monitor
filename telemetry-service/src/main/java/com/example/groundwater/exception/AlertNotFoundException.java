package com.example.groundwater.exception;

public class AlertNotFoundException extends RuntimeException {
    public AlertNotFoundException(Long id) {
        super("Anomaly alert not found with id: " + id);
    }
}
