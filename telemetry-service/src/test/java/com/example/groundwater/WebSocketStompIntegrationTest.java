package com.example.groundwater;

import com.example.groundwater.dto.AnomalyAlertDto;
import com.example.groundwater.dto.CreateReadingRequest;
import com.example.groundwater.dto.ReadingEventDto;
import com.example.groundwater.repository.StationRepository;
import com.example.groundwater.service.ReadingService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.messaging.converter.MappingJackson2MessageConverter;
import org.springframework.messaging.simp.stomp.StompFrameHandler;
import org.springframework.messaging.simp.stomp.StompHeaders;
import org.springframework.messaging.simp.stomp.StompSession;
import org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.messaging.WebSocketStompClient;

import java.lang.reflect.Type;
import java.time.Instant;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
class WebSocketStompIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private StationRepository stationRepository;

    @Autowired
    private ReadingService readingService;

    @Test
    void broadcastsNewReadingAndRaisedAlertOverStompTopics() throws Exception {
        WebSocketStompClient stompClient = new WebSocketStompClient(new StandardWebSocketClient());
        MappingJackson2MessageConverter converter = new MappingJackson2MessageConverter();
        converter.setObjectMapper(objectMapper);
        stompClient.setMessageConverter(converter);

        BlockingQueue<ReadingEventDto> readingEvents = new LinkedBlockingQueue<>();
        BlockingQueue<AnomalyAlertDto> alertEvents = new LinkedBlockingQueue<>();

        String wsUrl = "ws://localhost:" + port + "/ws";
        StompSession session = stompClient
                .connectAsync(wsUrl, new StompSessionHandlerAdapter() {})
                .get(5, TimeUnit.SECONDS);

        try {
            session.subscribe("/topic/readings", new StompFrameHandler() {
                @Override
                public Type getPayloadType(StompHeaders headers) {
                    return ReadingEventDto.class;
                }

                @Override
                public void handleFrame(StompHeaders headers, Object payload) {
                    readingEvents.offer((ReadingEventDto) payload);
                }
            });

            session.subscribe("/topic/alerts", new StompFrameHandler() {
                @Override
                public Type getPayloadType(StompHeaders headers) {
                    return AnomalyAlertDto.class;
                }

                @Override
                public void handleFrame(StompHeaders headers, Object payload) {
                    alertEvents.offer((AnomalyAlertDto) payload);
                }
            });

            // Small pause so SimpleBroker registers both SUBSCRIBE frames before publishing
            Thread.sleep(150);

            Long st02Id = stationRepository.findByStationCode("ST-02").orElseThrow().getId();
            // ST-02 critical threshold is 20.0 m; 23.5 m triggers both a reading broadcast and a CRITICAL alert broadcast
            readingService.addReading(
                    st02Id,
                    new CreateReadingRequest(23.5, Instant.parse("2026-11-27T06:00:00Z"), "WS_TEST")
            );

            ReadingEventDto receivedReading = readingEvents.poll(5, TimeUnit.SECONDS);
            assertThat(receivedReading).isNotNull();
            assertThat(receivedReading.stationCode()).isEqualTo("ST-02");
            assertThat(receivedReading.waterLevelMeters()).isEqualTo(23.5);
            assertThat(receivedReading.levelStatus()).isEqualTo("CRITICAL");

            AnomalyAlertDto receivedAlert = alertEvents.poll(5, TimeUnit.SECONDS);
            assertThat(receivedAlert).isNotNull();
            assertThat(receivedAlert.stationCode()).isEqualTo("ST-02");
            assertThat(receivedAlert.status().name()).isEqualTo("OPEN");
        } finally {
            if (session.isConnected()) {
                session.disconnect();
            }
            stompClient.stop();
        }
    }
}
