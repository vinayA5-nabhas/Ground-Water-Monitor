package com.example.groundwater.exception;

public class InvalidTelemetryRequestException extends RuntimeException {
    public InvalidTelemetryRequestException(String message) {
        super(message);
    }
}
