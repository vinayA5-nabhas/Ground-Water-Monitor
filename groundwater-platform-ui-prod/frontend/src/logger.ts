/*
 * Console logger for the app. Each line has a time stamp and a scope, so one action can be followed
 * through the log. Debug lines appear in development builds, and in any build after running
 * localStorage.setItem("aquaglobe.debug", "1") in the browser console and reloading.
 */

type Level = "debug" | "info" | "warn" | "error";

function debugEnabled(): boolean {
  if (import.meta.env.DEV) return true;
  try {
    return localStorage.getItem("aquaglobe.debug") === "1";
  } catch {
    return false;
  }
}

const DEBUG_ON = debugEnabled();

function emit(level: Level, scope: string, message: string, data?: unknown): void {
  if (level === "debug" && !DEBUG_ON) return;
  const stamp = new Date().toISOString().slice(11, 23);
  const text = `${stamp} [${scope}] ${message}`;
  // console.log rather than console.debug: browsers hide "verbose" output by default.
  const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (data === undefined) {
    sink(text);
  } else {
    sink(text, data);
  }
}

export interface Logger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (message, data) => emit("debug", scope, message, data),
    info: (message, data) => emit("info", scope, message, data),
    warn: (message, data) => emit("warn", scope, message, data),
    error: (message, data) => emit("error", scope, message, data),
  };
}
