# Build from repository root (Northflank Build Context: /, Dockerfile Path: /bore-analysis-service/Dockerfile)
FROM maven:3.9.9-eclipse-temurin-21-alpine AS build
WORKDIR /workspace

COPY pom.xml .
COPY telemetry-service/pom.xml telemetry-service/pom.xml
COPY bore-analysis-service/pom.xml bore-analysis-service/pom.xml
RUN mvn -B -pl bore-analysis-service -am dependency:go-offline

COPY bore-analysis-service/src bore-analysis-service/src
RUN mvn -B -pl bore-analysis-service -am package -DskipTests && \
    cp bore-analysis-service/target/*.jar /workspace/app.jar

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /workspace/app.jar app.jar
EXPOSE 8083
ENTRYPOINT ["sh", "-c", "java -XX:MaxRAMPercentage=75.0 -XX:+ExitOnOutOfMemoryError -Dserver.port=${PORT:-8083} -jar app.jar"]
