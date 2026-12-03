package com.example.groundwater.exception;

import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.time.Instant;

/**
 * Standardizes all 400 / 404 / 409 API error responses using Spring 6 RFC 7807 ProblemDetail.
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(StationNotFoundException.class)
    public ProblemDetail handleStationNotFound(StationNotFoundException ex, HttpServletRequest request) {
        log.warn("404 station not found: {}", ex.getMessage());
        return problem(HttpStatus.NOT_FOUND, "Station Not Found", "urn:groundwater:error:station-not-found",
                ex.getMessage(), request);
    }

    @ExceptionHandler(AlertNotFoundException.class)
    public ProblemDetail handleAlertNotFound(AlertNotFoundException ex, HttpServletRequest request) {
        log.warn("404 alert not found: {}", ex.getMessage());
        return problem(HttpStatus.NOT_FOUND, "Alert Not Found", "urn:groundwater:error:alert-not-found",
                ex.getMessage(), request);
    }

    @ExceptionHandler(DuplicateReadingException.class)
    public ProblemDetail handleDuplicateReading(DuplicateReadingException ex, HttpServletRequest request) {
        log.warn("409 duplicate reading: {}", ex.getMessage());
        ProblemDetail pd = problem(HttpStatus.CONFLICT, "Duplicate Reading", "urn:groundwater:error:duplicate-reading",
                ex.getMessage(), request);
        pd.setProperty("stationCode", ex.getStationCode());
        pd.setProperty("recordedAt", ex.getRecordedAt().toString());
        return pd;
    }

    @ExceptionHandler({InvalidTelemetryRequestException.class, IllegalArgumentException.class})
    public ProblemDetail handleInvalidRequest(RuntimeException ex, HttpServletRequest request) {
        log.warn("400 invalid request: {}", ex.getMessage());
        return problem(HttpStatus.BAD_REQUEST, "Invalid Request", "urn:groundwater:error:invalid-request",
                ex.getMessage(), request);
    }

    @ExceptionHandler({
            MethodArgumentTypeMismatchException.class,
            MissingServletRequestParameterException.class,
            MissingServletRequestPartException.class,
            HttpMessageNotReadableException.class
    })
    public ProblemDetail handleBindingError(Exception ex, HttpServletRequest request) {
        String detail = ex instanceof MethodArgumentTypeMismatchException mismatch
                ? "Invalid value for parameter '" + mismatch.getName() + "': " + mismatch.getValue()
                : ex.getMessage();
        log.warn("400 request binding error: {}", detail);
        return problem(HttpStatus.BAD_REQUEST, "Malformed Request", "urn:groundwater:error:malformed-request",
                detail, request);
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ProblemDetail handleDataConflict(DataIntegrityViolationException ex, HttpServletRequest request) {
        log.warn("409 data integrity violation: {}", ex.getMostSpecificCause().getMessage());
        return problem(HttpStatus.CONFLICT, "Data Conflict", "urn:groundwater:error:data-conflict",
                "Operation violates a database uniqueness or integrity constraint.", request);
    }

    @ExceptionHandler(ResponseStatusException.class)
    public ProblemDetail handleResponseStatus(ResponseStatusException ex, HttpServletRequest request) {
        HttpStatus status = HttpStatus.resolve(ex.getStatusCode().value());
        HttpStatus resolved = status != null ? status : HttpStatus.INTERNAL_SERVER_ERROR;
        String detail = ex.getReason() != null ? ex.getReason() : resolved.getReasonPhrase();
        log.warn("{} response status exception: {}", resolved.value(), detail);
        return problem(resolved, resolved.getReasonPhrase(), "urn:groundwater:error:http-" + resolved.value(),
                detail, request);
    }

    private ProblemDetail problem(
            HttpStatus status,
            String title,
            String typeUri,
            String detail,
            HttpServletRequest request
    ) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(status, detail);
        pd.setTitle(title);
        pd.setType(URI.create(typeUri));
        if (request != null && request.getRequestURI() != null) {
            pd.setInstance(URI.create(request.getRequestURI()));
        }
        pd.setProperty("timestamp", Instant.now().toString());
        // Include 'message' alongside RFC 7807 'detail' so existing UI clients continue reading server errors seamlessly.
        pd.setProperty("message", detail);
        String requestId = MDC.get("requestId");
        if (requestId != null && !requestId.isBlank()) {
            pd.setProperty("requestId", requestId);
        }
        return pd;
    }
}
