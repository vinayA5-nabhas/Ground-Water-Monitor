package com.example.groundwater.controller;

import com.example.groundwater.dto.ReadingDto;
import com.example.groundwater.service.ReadingService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequestMapping("/api/readings")
public class ReadingController {

    private final ReadingService readingService;

    public ReadingController(ReadingService readingService) {
        this.readingService = readingService;
    }

    @GetMapping("/recent")
    public List<ReadingDto> getRecentReadings() {
        return readingService.getRecentReadings();
    }
}