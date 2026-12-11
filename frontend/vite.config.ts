import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api/bore-points": {
        target: "http://localhost:8083",
        changeOrigin: true,
      },
      "/api/geo": {
        target: "http://localhost:8083",
        changeOrigin: true,
      },
      "/api": {
        target: "http://localhost:8081",
        changeOrigin: true,
      },
      "/ws": {
        target: "http://localhost:8081",
        ws: true,
        changeOrigin: true,
      },
    },
  },
});
