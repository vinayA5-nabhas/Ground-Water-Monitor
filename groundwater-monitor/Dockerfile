# Stage 1: Build the JAR using Maven and Java 21
FROM maven:3.9.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY groundwater-monitor/pom.xml .
COPY groundwater-monitor/src ./src
RUN mvn clean package -DskipTests

# Stage 2: Run the app using a lightweight Java 21 runtime
FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=build /app/target/*.jar app.jar
EXPOSE 8080
ENTRYPOINT ["sh", "-c", "java -Dserver.port=${PORT:-8080} -jar app.jar"]
