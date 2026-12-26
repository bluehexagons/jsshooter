import type { WeaponId } from "./config";

export type ShopSoundKind = "purchase" | "upgrade" | "repair" | "reload";

const MUTE_STORAGE_KEY = "corvus-muted";
const MASTER_VOLUME = 0.32;

function readInitialMute(): boolean {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function resolveAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") {
    return null;
  }
  const candidate =
    (window as unknown as { AudioContext?: new () => AudioContext; webkitAudioContext?: new () => AudioContext })
      .AudioContext ??
    (window as unknown as { webkitAudioContext?: new () => AudioContext }).webkitAudioContext;
  return typeof candidate === "function" ? candidate : null;
}

export class GameAudio {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private isMuted: boolean;
  private disposed = false;
  private readonly lastPlayed = new Map<string, number>();

  public constructor(private readonly now: () => number = () => performance.now()) {
    this.isMuted = readInitialMute();
  }

  public get muted(): boolean {
    return this.isMuted;
  }

  public setMuted(muted: boolean): void {
    this.isMuted = muted;
    try {
      localStorage.setItem(MUTE_STORAGE_KEY, muted ? "1" : "0");
    } catch {
      // Storage may be unavailable in private browsing.
    }
    if (this.masterGain && this.context) {
      this.masterGain.gain.setValueAtTime(
        muted ? 0 : MASTER_VOLUME,
        this.context.currentTime,
      );
    }
    if (!muted) {
      this.unlock();
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.isMuted);
    return this.isMuted;
  }

  public unlock(): void {
    if (this.disposed || this.isMuted) {
      return;
    }
    const ctx = this.ensureContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume?.().catch(() => {});
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.lastPlayed.clear();
    const ctx = this.context;
    this.context = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;
    if (ctx) {
      try {
        void ctx.close?.();
      } catch {
        // Ignore teardown errors if context is already closed.
      }
    }
  }

  public playWeaponShot(weaponId: WeaponId | "fallback"): void {
    switch (weaponId) {
      case "fallback":
        if (!this.allow("weapon:fallback", 60)) return;
        this.playTone("triangle", 620, 290, 0.065, 0.14);
        break;
      case "rapid":
      case "rapid2":
        if (!this.allow("weapon:rapid", 45)) return;
        this.playTone("square", 760 + this.jitter(50), 340, 0.045, 0.09);
        break;
      case "fan":
      case "spray":
        if (!this.allow("weapon:fan", 48)) return;
        this.playTone("triangle", 880 + this.jitter(90), 420, 0.042, 0.09);
        break;
      case "pulse":
        if (!this.allow("weapon:pulse", 55)) return;
        this.playTone("sawtooth", 300, 95, 0.095, 0.16);
        break;
      case "laser":
        if (!this.allow("weapon:laser", 70)) return;
        this.playTone("sawtooth", 1220 + this.jitter(60), 960, 0.07, 0.075);
        break;
      case "orbit":
      case "drone":
        if (!this.allow("weapon:escort", 50)) return;
        this.playTone("sine", 940 + this.jitter(80), 520, 0.05, 0.1);
        break;
      case "blade":
        if (!this.allow("weapon:blade", 80)) return;
        this.playTone("triangle", 480, 920, 0.08, 0.13);
        this.playNoise(0.06, 2200, 0.08, "bandpass");
        break;
      case "rail":
        if (!this.allow("weapon:rail", 90)) return;
        this.playTone("sawtooth", 1480, 180, 0.16, 0.2);
        this.playNoise(0.08, 3200, 0.12, "highpass");
        break;
      case "flak":
        if (!this.allow("weapon:flak", 90)) return;
        this.playTone("triangle", 220, 72, 0.13, 0.2);
        this.playNoise(0.08, 700, 0.11, "lowpass");
        break;
      case "shell":
      case "shell2":
        if (!this.allow("weapon:shell", 55)) return;
        this.playTone("triangle", 380 + this.jitter(40), 140, 0.075, 0.13);
        break;
    }
  }

  public playEnemyHit(): void {
    if (!this.allow("hit:enemy", 35)) return;
    this.playTone("triangle", 1150 + this.jitter(140), 700, 0.025, 0.055);
  }

  public playLaserReflect(): void {
    if (!this.allow("laser:reflect", 55)) return;
    this.playTone("sine", 1450, 2150, 0.09, 0.13);
  }

  public playFlakDetonate(): void {
    if (!this.allow("flak:detonate", 65)) return;
    this.playTone("sine", 150, 42, 0.18, 0.22);
    this.playNoise(0.18, 950, 0.2, "lowpass");
  }

  public playEnemyDestroy(isBoss: boolean): void {
    if (isBoss) {
      this.playTone("sawtooth", 160, 28, 0.65, 0.34);
      this.playTone("triangle", 320, 52, 0.5, 0.22, 0.05);
      this.playNoise(0.55, 780, 0.3, "lowpass");
      return;
    }
    if (!this.allow("destroy:enemy", 42)) return;
    this.playTone("triangle", 280 + this.jitter(45), 68, 0.14, 0.15);
    this.playNoise(0.12, 1300, 0.13, "bandpass");
  }

  public playMountHit(): void {
    if (!this.allow("hit:mount", 65)) return;
    this.playTone("square", 460, 240, 0.06, 0.11);
  }

  public playMountDestroy(): void {
    if (!this.allow("destroy:mount", 60)) return;
    this.playTone("sawtooth", 420, 95, 0.24, 0.22);
    this.playNoise(0.22, 1600, 0.18, "bandpass");
  }

  public playPlayerHit(): void {
    if (!this.allow("hit:player", 110)) return;
    this.playTone("sawtooth", 210, 62, 0.2, 0.26);
    this.playNoise(0.15, 650, 0.18, "lowpass");
  }

  public playPlayerDestroy(): void {
    this.playTone("sawtooth", 220, 34, 0.72, 0.34);
    this.playTone("triangle", 480, 88, 0.45, 0.18, 0.06);
    this.playNoise(0.62, 920, 0.3, "lowpass");
  }

  public playRespawn(): void {
    this.playTone("triangle", 330, 660, 0.2, 0.18);
    this.playTone("triangle", 495, 990, 0.24, 0.16, 0.09);
  }

  public playWaveAdvance(isBossWave: boolean): void {
    if (isBossWave) {
      this.playTone("sawtooth", 220, 196, 0.26, 0.18);
      this.playTone("sawtooth", 185, 138, 0.36, 0.2, 0.18);
      return;
    }
    this.playTone("triangle", 523.25, 523.25, 0.12, 0.13);
    this.playTone("triangle", 659.25, 783.99, 0.18, 0.14, 0.1);
  }

  public playShopAction(kind: ShopSoundKind): void {
    if (!this.allow("shop", 35)) return;
    if (kind === "purchase" || kind === "upgrade") {
      this.playTone("triangle", 540, 810, 0.09, 0.13);
      this.playTone("triangle", 810, 1080, 0.1, 0.11, 0.06);
      return;
    }
    this.playTone("sine", 420, 680, 0.08, 0.12);
  }

  public playPauseToggle(paused: boolean): void {
    this.playTone("triangle", paused ? 520 : 380, paused ? 340 : 580, 0.075, 0.11);
  }

  private allow(key: string, minIntervalMs: number): boolean {
    if (this.disposed || this.isMuted) {
      return false;
    }
    const now = this.now();
    const previous = this.lastPlayed.get(key);
    if (previous !== undefined && now - previous < minIntervalMs) {
      return false;
    }
    this.lastPlayed.set(key, now);
    return true;
  }

  private jitter(spread: number): number {
    return (Math.random() - 0.5) * spread;
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || this.isMuted) {
      return null;
    }
    if (this.context) {
      return this.context;
    }
    const Ctor = resolveAudioContextConstructor();
    if (!Ctor) {
      return null;
    }
    try {
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.setValueAtTime(this.isMuted ? 0 : MASTER_VOLUME, ctx.currentTime);

      if (typeof ctx.createDynamicsCompressor === "function") {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-14, ctx.currentTime);
        compressor.knee.setValueAtTime(18, ctx.currentTime);
        compressor.ratio.setValueAtTime(6, ctx.currentTime);
        compressor.attack.setValueAtTime(0.003, ctx.currentTime);
        compressor.release.setValueAtTime(0.12, ctx.currentTime);
        compressor.connect(master);
        this.compressor = compressor;
      }

      master.connect(ctx.destination);
      this.context = ctx;
      this.masterGain = master;
      return ctx;
    } catch {
      return null;
    }
  }

  private get outputNode(): AudioNode | null {
    return this.compressor ?? this.masterGain;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer) {
      return this.noiseBuffer;
    }
    if (typeof ctx.createBuffer !== "function") {
      return null;
    }
    const length = Math.max(1, Math.floor(ctx.sampleRate));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let index = 0; index < length; index += 1) {
      data[index] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    volume: number,
    delay = 0,
  ): void {
    const ctx = this.ensureContext();
    const destination = this.outputNode;
    if (!ctx || !destination || ctx.state !== "running") {
      return;
    }
    const start = ctx.currentTime + delay;
    const stop = start + duration;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), start);
    if (Math.abs(endFreq - startFreq) > 1) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), stop);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(volume, start + Math.min(0.008, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, stop);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(start);
    osc.stop(stop + 0.01);
  }

  private playNoise(
    duration: number,
    cutoffHz: number,
    volume: number,
    filterType: BiquadFilterType,
  ): void {
    const ctx = this.ensureContext();
    const destination = this.outputNode;
    if (!ctx || !destination || ctx.state !== "running") {
      return;
    }
    const buffer = this.getNoiseBuffer(ctx);
    if (!buffer) {
      return;
    }
    const start = ctx.currentTime;
    const stop = start + duration;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(cutoffHz, start);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(0.0001, stop);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    source.start(start);
    source.stop(stop + 0.01);
  }
}
