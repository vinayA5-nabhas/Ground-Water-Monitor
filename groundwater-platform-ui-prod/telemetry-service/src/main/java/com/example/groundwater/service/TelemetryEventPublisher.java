package com.example.groundwater.service;

import com.example.groundwater.dto.AnomalyAlertDto;
import com.example.groundwater.dto.ReadingEventDto;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Publishes live telemetry readings (/topic/readings) and alert lifecycle events (/topic/alerts)
 * over Spring STOMP WebSockets strictly after the enclosing DB transaction commits.
 */
@Component
public class TelemetryEventPublisher {

    public static final String TOPIC_READINGS = "/topic/readings";
    public static final String TOPIC_ALERTS = "/topic/alerts";

    private static final Logger log = LoggerFactory.getLogger(TelemetryEventPublisher.class);

    private final SimpMessagingTemplate messagingTemplate;

    public TelemetryEventPublisher(SimpMessagingTemplate messagingTemplate) {
        this.messagingTemplate = messagingTemplate;
    }

    public void publishReading(ReadingEventDto event) {
        runAfterCommit(() -> {
            messagingTemplate.convertAndSend(TOPIC_READINGS, event);
            log.debug("STOMP broadcast -> {}: {} ({} m, {})",
                    TOPIC_READINGS, event.stationCode(), event.waterLevelMeters(), event.levelStatus());
        });
    }

    public void publishAlert(AnomalyAlertDto alert) {
        runAfterCommit(() -> {
            messagingTemplate.convertAndSend(TOPIC_ALERTS, alert);
            log.debug("STOMP broadcast -> {}: alert #{} {} {} [{}]",
                    TOPIC_ALERTS, alert.id(), alert.stationCode(), alert.anomalyType(), alert.status());
        });
    }

    private static void runAfterCommit(Runnable action) {
        if (TransactionSynchronizationManager.isSynchronizationActive()
                && TransactionSynchronizationManager.isActualTransactionActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    action.run();
                }
            });
        } else {
            action.run();
        }
    }
}
