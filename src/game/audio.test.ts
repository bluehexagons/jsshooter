import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameAudio } from "./audio";

function createMockAudioContext() {
  const createParam = () => ({
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  });
  const oscillators: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const noiseSources: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];

  const ctx = {
    state: "running",
    currentTime: 0,
    sampleRate: 44100,
    destination: {},
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => ({
      gain: createParam(),
      connect: vi.fn(),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: createParam(),
      knee: createParam(),
      ratio: createParam(),
      attack: createParam(),
      release: createParam(),
      connect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      const osc = {
        type: "sine",
        frequency: createParam(),
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass",
      frequency: createParam(),
      connect: vi.fn(),
    })),
    createBuffer: vi.fn((_channels: number, length: number) => ({
      getChannelData: () => new Float32Array(length),
    })),
    createBufferSource: vi.fn(() => {
      const src = {
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      noiseSources.push(src);
      return src;
    }),
  };

  return { ctx, oscillators, noiseSources };
}

describe("GameAudio", () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gracefully no-ops when AudioContext is unavailable", () => {
    vi.stubGlobal("window", {});
    const audio = new GameAudio();
    expect(audio.muted).toBe(false);
    expect(() => audio.playWeaponShot("rail")).not.toThrow();
    expect(() => audio.playEnemyDestroy(true)).not.toThrow();
    expect(() => audio.dispose()).not.toThrow();
  });

  it("rate-limits rapid shots, caches the noise buffer, and respects mute persistence", () => {
    const mock = createMockAudioContext();
    vi.stubGlobal("window", {
      AudioContext: vi.fn(function AudioContextMock() {
        return mock.ctx;
      }),
    });

    let clock = 100;
    const audio = new GameAudio(() => clock);

    audio.playWeaponShot("rapid");
    audio.playWeaponShot("rapid"); // within 45ms throttle window -> skipped
    expect(mock.oscillators).toHaveLength(1);

    clock += 60;
    audio.playWeaponShot("rapid");
    expect(mock.oscillators).toHaveLength(2);

    // Flak and explosions share one cached 1-second noise buffer (covers 0.62s player destruction).
    audio.playFlakDetonate();
    clock += 100;
    audio.playEnemyDestroy(false);
    expect(mock.ctx.createBuffer).toHaveBeenCalledTimes(1);
    expect(mock.ctx.createBuffer).toHaveBeenCalledWith(1, mock.ctx.sampleRate, mock.ctx.sampleRate);
    expect(mock.noiseSources).toHaveLength(2);

    // Suspended AudioContext skips scheduling oscillators and noise until unlocked/running.
    mock.ctx.state = "suspended";
    clock += 200;
    audio.playWeaponShot("rail");
    audio.playEnemyDestroy(true);
    expect(mock.oscillators).toHaveLength(4);
    expect(mock.noiseSources).toHaveLength(2);
    mock.ctx.state = "running";

    // Toggling mute persists to localStorage and suppresses further voices.
    expect(audio.toggleMute()).toBe(true);
    expect(storage.get("corvus-muted")).toBe("1");
    clock += 200;
    audio.playWeaponShot("rail");
    expect(mock.oscillators).toHaveLength(4); // no new oscillator after mute

    // A new GameAudio instance restores the saved mute state.
    const restored = new GameAudio(() => clock);
    expect(restored.muted).toBe(true);

    audio.dispose();
    restored.dispose();
    expect(mock.ctx.close).toHaveBeenCalledTimes(1);
  });
});
