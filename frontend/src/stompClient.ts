import { createLogger } from "./logger";
import type { AnomalyAlert, ReadingEvent } from "./types";

const log = createLogger("ws");

export type WsConnectionState = "connecting" | "connected" | "disconnected";

interface TelemetryStreamCallbacks {
  onReading: (event: ReadingEvent) => void;
  onAlert: (alert: AnomalyAlert) => void;
  onStateChange?: (state: WsConnectionState) => void;
}

function buildFrame(command: string, headers: Record<string, string>, body = ""): string {
  const lines = [command];
  for (const [k, v] of Object.entries(headers)) {
    lines.push(`${k}:${v}`);
  }
  return `${lines.join("\n")}\n\n${body}\0`;
}

function parseFrames(raw: string): { command: string; headers: Record<string, string>; body: string }[] {
  const frames: { command: string; headers: Record<string, string>; body: string }[] = [];
  const chunks = raw.split("\0");
  for (const chunk of chunks) {
    const trimmed = chunk.replace(/^\r?\n+/, "");
    if (!trimmed) continue;
    const sepIdx = trimmed.indexOf("\n\n");
    const crlfSepIdx = trimmed.indexOf("\r\n\r\n");
    const splitAt = sepIdx >= 0 ? sepIdx : crlfSepIdx;
    const headerPart = splitAt >= 0 ? trimmed.slice(0, splitAt) : trimmed;
    const body = splitAt >= 0 ? trimmed.slice(splitAt + (sepIdx >= 0 ? 2 : 4)) : "";

    const headerLines = headerPart.split(/\r?\n/);
    const command = headerLines[0]?.trim() ?? "";
    if (!command) continue;

    const headers: Record<string, string> = {};
    for (let i = 1; i < headerLines.length; i++) {
      const idx = headerLines[i].indexOf(":");
      if (idx > 0) {
        headers[headerLines[i].slice(0, idx).trim()] = headerLines[i].slice(idx + 1).trim();
      }
    }
    frames.push({ command, headers, body });
  }
  return frames;
}

/**
 * Lightweight zero-dependency STOMP 1.2 client over native browser WebSockets.
 * Connects to /ws (proxied by Vite to telemetry-service), subscribes to /topic/readings and
 * /topic/alerts, and reconnects automatically with bounded backoff.
 */
export function connectTelemetryStream(callbacks: TelemetryStreamCallbacks): () => void {
  let disposed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let backoffMs = 1500;

  const setState = (state: WsConnectionState) => {
    if (!disposed) callbacks.onStateChange?.(state);
  };

  const wsUrl = () => {
    const apiBase = (import.meta.env.VITE_API_BASE as string | undefined)?.trim();
    if (apiBase) {
      const normalized = apiBase.replace(/\/+$/, "");
      if (/^https?:\/\//i.test(normalized)) {
        return `${normalized.replace(/^http/i, "ws")}/ws`;
      }
    }
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws`;
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    setState("disconnected");
    const delay = backoffMs;
    backoffMs = Math.min(15_000, Math.round(backoffMs * 1.6));
    reconnectTimer = window.setTimeout(openSocket, delay);
  };

  const openSocket = () => {
    if (disposed) return;
    setState("connecting");
    try {
      socket = new WebSocket(wsUrl(), ["v12.stomp", "v11.stomp", "v10.stomp"]);
    } catch (err) {
      log.warn("WebSocket initialization failed", err);
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      if (!socket || disposed) return;
      socket.send(
        buildFrame("CONNECT", {
          "accept-version": "1.2,1.1,1.0",
          host: window.location.host || "localhost",
          "heart-beat": "0,0",
        })
      );
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      for (const frame of parseFrames(event.data)) {
        if (frame.command === "CONNECTED") {
          backoffMs = 1500;
          setState("connected");
          log.info("STOMP connected to /ws");
          socket?.send(buildFrame("SUBSCRIBE", { id: "sub-readings", destination: "/topic/readings" }));
          socket?.send(buildFrame("SUBSCRIBE", { id: "sub-alerts", destination: "/topic/alerts" }));
        } else if (frame.command === "MESSAGE") {
          const dest = frame.headers.destination ?? "";
          try {
            if (dest === "/topic/readings") {
              callbacks.onReading(JSON.parse(frame.body) as ReadingEvent);
            } else if (dest === "/topic/alerts") {
              callbacks.onAlert(JSON.parse(frame.body) as AnomalyAlert);
            }
          } catch (err) {
            log.warn("Failed to parse STOMP frame", err);
          }
        }
      }
    };

    socket.onerror = () => {
      log.debug("STOMP socket error; will retry on close");
    };

    socket.onclose = () => {
      socket = null;
      scheduleReconnect();
    };
  };

  openSocket();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
    }
    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(buildFrame("DISCONNECT", {}));
        }
        socket.close();
      } catch {
        /* ignore close errors */
      }
      socket = null;
    }
  };
}
