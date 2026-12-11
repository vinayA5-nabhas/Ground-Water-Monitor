const STORAGE_KEY = "aquaglobe_sound_enabled";

let ctx: AudioContext | null = null;
function readStoredPreference(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true; // storage blocked (private mode, sandboxed frame): default to sound on
  }
}

function persistPreference(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    /* storage unavailable: keep the in-memory setting only */
  }
}

let enabled = readStoredPreference();

function ensureContext(): AudioContext | null {
  if (!enabled) return null;
  if (!ctx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
  }
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

function playTone(
  freqStart: number,
  freqEnd: number,
  duration: number,
  type: OscillatorType = "sine",
  volume = 0.12,
  delay = 0
): void {
  const audio = ensureContext();
  if (!audio) return;

  const now = audio.currentTime + delay;
  const osc = audio.createOscillator();
  const gain = audio.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freqStart, now);
  if (freqEnd !== freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
  }

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(audio.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export const soundFx = {
  isEnabled(): boolean {
    return enabled;
  },

  playPop(): void {
    if (!enabled) return;
    playTone(520, 760, 0.09, "sine", 0.13, 0);
    playTone(1040, 1320, 0.06, "triangle", 0.05, 0.015);
  },

  playChime(): void {
    if (!enabled) return;
    playTone(523.25, 523.25, 0.16, "sine", 0.11, 0);
    playTone(659.25, 659.25, 0.18, "sine", 0.11, 0.075);
    playTone(783.99, 1046.5, 0.24, "triangle", 0.09, 0.15);
  },

  playDrawer(opening: boolean): void {
    if (!enabled) return;
    if (opening) {
      playTone(392, 587.33, 0.13, "sine", 0.11, 0);
      playTone(587.33, 783.99, 0.14, "triangle", 0.07, 0.06);
    } else {
      playTone(659.25, 440, 0.13, "sine", 0.09, 0);
    }
  },

  playSpin(speedRatio: number): void {
    if (!enabled) return;
    const clamped = Math.min(1, Math.max(0.15, speedRatio));
    const base = 320 + clamped * 440;
    playTone(base, base * 1.38, 0.18, "sine", 0.07 + clamped * 0.06, 0);
    playTone(base * 1.5, base * 1.9, 0.12, "triangle", 0.035, 0.04);
  },

  toggle(): boolean {
    if (enabled) {
      playTone(600, 260, 0.11, "sine", 0.09, 0);
      enabled = false;
      persistPreference(false);
    } else {
      enabled = true;
      persistPreference(true);
      playTone(440, 660, 0.1, "sine", 0.11, 0);
      playTone(660, 880, 0.14, "triangle", 0.09, 0.07);
    }
    return enabled;
  },
};