# syntax=docker/dockerfile:1
# Multi-stage Maven build for any module in the groundwater-platform monorepo.
# Usage: docker build --build-arg MODULE=telemetry-service -t groundwater/telemetry-service .

FROM maven:3.9.9-eclipse-temurin-21 AS build
ARG MODULE=telemetry-service
WORKDIR /workspace

# Copy root and module POMs first to maximize Docker layer caching for dependencies
COPY pom.xml .
COPY discovery-server/pom.xml discovery-server/pom.xml
COPY telemetry-service/pom.xml telemetry-service/pom.xml
COPY api-gateway/pom.xml api-gateway/pom.xml
COPY geo-enrichment-service/pom.xml geo-enrichment-service/pom.xml
COPY bore-analysis-service/pom.xml bore-analysis-service/pom.xml

RUN mvn -B -q -pl ${MODULE} -am dependency:go-offline

# Copy module sources and package the requested Spring Boot fat JAR
COPY discovery-server/src discovery-server/src
COPY telemetry-service/src telemetry-service/src
COPY api-gateway/src api-gateway/src
COPY geo-enrichment-service/src geo-enrichment-service/src
COPY bore-analysis-service/src bore-analysis-service/src

RUN mvn -B -pl ${MODULE} -am clean package -DskipTests     && cp ${MODULE}/target/*.jar /workspace/app.jar

# Lightweight Java 21 runtime image running as non-root user
FROM eclipse-temurin:21-jre-alpine
WORKDIR /app

RUN addgroup -S appgroup && adduser -S appuser -G appgroup     && mkdir -p /app/logs && chown -R appuser:appgroup /app

COPY --from=build --chown=appuser:appgroup /workspace/app.jar /app/app.jar

USER appuser
EXPOSE 8080

ENTRYPOINT ["sh", "-c", "exec java -XX:MaxRAMPercentage=75.0 -jar /app/app.jar"]
