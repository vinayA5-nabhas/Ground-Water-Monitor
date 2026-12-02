# Groundwater Monitoring Dashboard

Offline Spring Boot 3.5 + Java 21 web application for tracking groundwater monitoring stations and historical water-level readings using an embedded H2 database.

## Seeded Data
On startup, `SeedDataLoader` loads 25 monitoring stations (`src/main/resources/data/stations.csv`) across 4 basins (Godavari, Krishna, Manjira, Musi) and 238 historical readings (`src/main/resources/data/readings.csv`).

## Run Locally
```bash
mvn spring-boot:run