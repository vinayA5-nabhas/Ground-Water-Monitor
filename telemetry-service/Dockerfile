# Build from repository root (Northflank Build Context: /, Dockerfile Path: /telemetry-service/Dockerfile)
FROM maven:3.9.9-eclipse-temurin-21-alpine AS build
WORKDIR /workspace

COPY pom.xml .
COPY telemetry-service/pom.xml telemetry-service/pom.xml
COPY bore-analysis-service/pom.xml bore-analysis-service/pom.xml
RUN mvn -B -pl telemetry-service -am dependency:go-offline

COPY telemetry-service/src telemetry-service/src
RUN mvn -B -pl telemetry-service -am package -DskipTests && \
    cp telemetry-service/target/*.jar /workspace/app.jar

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /workspace/app.jar app.jar
EXPOSE 8081
ENTRYPOINT ["sh", "-c", "java -XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError -Dserver.port=${PORT:-8081} -jar app.jar"]
