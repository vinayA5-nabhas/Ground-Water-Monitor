package com.example.groundwater.dto;

import java.util.List;

public record BulkImportResultDto(
        boolean dryRun,
        boolean atomic,
        boolean rolledBack,
        int totalRows,
        int insertedCount,
        int skippedDuplicates,
        int errorCount,
        List<ImportRowError> errors
) {
}
