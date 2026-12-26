import {
  WEAPONS,
  type WeaponDefinition,
  weaponMaxDurability,
  WORLD_WIDTH,
} from "./config";
import { type WireFragment, wireFragmentOpacity } from "./destruction";
import { type EffectParticle, effectOpacity, wrappedParallaxX } from "./effects";
import { ENEMIES } from "./enemies";
import type {
  BackdropDebris,
  CombatBanner,
  Enemy,
  Nebula,
  Player,
  Projectile,
  RenderFrameState,
  Star,
  WeaponMount,
} from "./types";
import { clamp, type Point } from "./vector";
import { pulseClipSize, pulseReloadTime, shellAngles, weaponCooldown } from "./weapons";

const TWO_PI = Math.PI * 2;
const SPARK_ALPHA_BUCKETS = 4;
const WIRE_ALPHA_BUCKETS = 5;
const GLOW_SPRITE_SIZE = 48;
const PROJECTILE_SPRITE_SIZE = 40;
const BACKDROP_TIME_EPSILON = 0.22;
const BACKDROP_PARALLAX_EPSILON = 20;

interface LineBatch {
  color: string;
  alpha: number;
  lineWidth: number;
  coords: number[];
}

interface ColorBatch<T> {
  color: string;
  items: T[];
}

function createOffscreenCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return null;
  }
  const element = document.createElement("canvas");
  if (!element || typeof element.getContext !== "function") {
    return null;
  }
  element.width = width;
  element.height = height;
  return element;
}

function hexToRgb(color: string): readonly [number, number, number] | null {
  if (color.length === 7 && color[0] === "#") {
    const r = Number.parseInt(color.slice(1, 3), 16);
    const g = Number.parseInt(color.slice(3, 5), 16);
    const b = Number.parseInt(color.slice(5, 7), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r, g, b];
    }
  }
  return null;
}

export class GameRenderer {
  private bgGradient: CanvasGradient | null = null;
  private bgGradientHeight = -1;
  private baseGradientCanvas: HTMLCanvasElement | null = null;
  private baseGradientWidth = 0;
  private baseGradientHeight = 0;
  private backdropCanvas: HTMLCanvasElement | null = null;
  private backdropCtx: CanvasRenderingContext2D | null = null;
  private backdropWidth = 0;
  private backdropHeight = 0;
  private backdropWorldHeight = -1;
  private backdropCachedTime = Number.NEGATIVE_INFINITY;
  private backdropCachedParallax = Number.NEGATIVE_INFINITY;
  private backdropCachedNebulas: readonly Nebula[] | null = null;
  private backdropDisabled = false;
  private readonly nebulaSprites = new Map<Nebula, HTMLCanvasElement | null>();
  private readonly glowSprites = new Map<string, HTMLCanvasElement | null>();
  private readonly projectileSprites = new Map<string, HTMLCanvasElement | null>();
  private cachedStarsRef: readonly Star[] | null = null;
  private farStars: Star[] = [];
  private nearStars: Star[] = [];
  private readonly smokeParticles: EffectParticle[] = [];
  private readonly glowParticles: EffectParticle[] = [];
  private readonly sparkParticles: EffectParticle[] = [];
  private readonly ringParticles: EffectParticle[] = [];
  private readonly beamBatches = new Map<string, ColorBatch<Projectile>>();
  private readonly sparkBatches = new Map<string, LineBatch>();
  private readonly wireBatches = new Map<string, LineBatch>();

  public constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly context: CanvasRenderingContext2D,
  ) {}

  public dispose(): void {
    this.bgGradient = null;
    this.bgGradientHeight = -1;
    this.baseGradientCanvas = null;
    this.baseGradientWidth = 0;
    this.baseGradientHeight = 0;
    this.backdropCanvas = null;
    this.backdropCtx = null;
    this.backdropWidth = 0;
    this.backdropHeight = 0;
    this.backdropWorldHeight = -1;
    this.backdropCachedNebulas = null;
    this.nebulaSprites.clear();
    this.glowSprites.clear();
    this.projectileSprites.clear();
    this.cachedStarsRef = null;
    this.farStars = [];
    this.nearStars = [];
    this.beamBatches.clear();
    this.sparkBatches.clear();
    this.wireBatches.clear();
  }

  public render(frame: RenderFrameState): void {
    if (this.canvas.width <= 0 || this.canvas.height <= 0) {
      return;
    }
    const context = this.context;
    const scale = this.canvas.width / WORLD_WIDTH;
    context.setTransform(scale, 0, 0, scale, 0, 0);

    this.partitionParticles(frame.particles);
    this.renderBackground(frame);

    const shakeX = frame.shakeOffset.x;
    const shakeY = frame.shakeOffset.y;
    if (shakeX !== 0 || shakeY !== 0) {
      context.setTransform(scale, 0, 0, scale, shakeX * scale, shakeY * scale);
    }

    this.renderSmokeAndGlowParticles();
    this.renderProjectiles(frame.projectiles);

    for (const enemy of frame.enemies) {
      this.renderEnemy(enemy);
    }
    if (frame.player && (frame.state === "playing" || frame.state === "paused")) {
      this.renderPlayer(frame.player, frame.aim, frame.elapsed, frame.firing);
    }
    this.renderWireFragments(frame.wireFragments);
    this.renderSparkAndRingParticles();

    if (shakeX !== 0 || shakeY !== 0) {
      context.setTransform(scale, 0, 0, scale, 0, 0);
    }

    if (frame.touchMove && frame.state === "playing") {
      this.renderTouchMoveStick(frame.touchMove);
    }
    if (frame.banner) {
      this.renderCombatBanner(frame.banner);
    }

    if (frame.screenFlash > 0) {
      context.fillStyle = `rgba(255, 55, 88, ${frame.screenFlash * 0.17})`;
      context.fillRect(0, 0, WORLD_WIDTH, frame.worldHeight);
    }
  }

  private partitionParticles(particles: readonly EffectParticle[]): void {
    this.smokeParticles.length = 0;
    this.glowParticles.length = 0;
    this.sparkParticles.length = 0;
    this.ringParticles.length = 0;
    for (const particle of particles) {
      switch (particle.kind) {
        case "smoke":
          this.smokeParticles.push(particle);
          break;
        case "glow":
          this.glowParticles.push(particle);
          break;
        case "spark":
          this.sparkParticles.push(particle);
          break;
        case "ring":
          this.ringParticles.push(particle);
          break;
      }
    }
  }

  private ensureStarPartitions(stars: readonly Star[]): void {
    if (this.cachedStarsRef === stars) {
      return;
    }
    this.cachedStarsRef = stars;
    this.farStars = [];
    this.nearStars = [];
    for (const star of stars) {
      if (star.depth < 0.55) {
        this.farStars.push(star);
      } else {
        this.nearStars.push(star);
      }
    }
  }

  private getBackgroundGradient(worldHeight: number): CanvasGradient {
    if (this.bgGradient === null || Math.abs(worldHeight - this.bgGradientHeight) > 0.5) {
      const gradient = this.context.createLinearGradient(0, 0, WORLD_WIDTH, worldHeight);
      gradient.addColorStop(0, "#050d1b");
      gradient.addColorStop(0.55, "#030914");
      gradient.addColorStop(1, "#090713");
      this.bgGradient = gradient;
      this.bgGradientHeight = worldHeight;
    }
    return this.bgGradient;
  }

  private getNebulaSprite(nebula: Nebula): HTMLCanvasElement | null {
    if (this.nebulaSprites.has(nebula)) {
      return this.nebulaSprites.get(nebula) ?? null;
    }
    const size = Math.max(64, Math.ceil(nebula.radius));
    const offscreen = createOffscreenCanvas(size, size);
    const offCtx = offscreen?.getContext("2d");
    if (!offscreen || !offCtx) {
      this.nebulaSprites.set(nebula, null);
      return null;
    }
    const half = size / 2;
    const haze = offCtx.createRadialGradient(half, half, 0, half, half, half);
    haze.addColorStop(0, `rgba(${nebula.color}, ${0.08 + nebula.depth * 0.08})`);
    haze.addColorStop(0.45, `rgba(${nebula.color}, 0.035)`);
    haze.addColorStop(1, `rgba(${nebula.color}, 0)`);
    offCtx.fillStyle = haze;
    offCtx.fillRect(0, 0, size, size);
    this.nebulaSprites.set(nebula, offscreen);
    return offscreen;
  }

  private getGlowSprite(color: string): HTMLCanvasElement | null {
    if (this.glowSprites.has(color)) {
      return this.glowSprites.get(color) ?? null;
    }
    const offscreen = createOffscreenCanvas(GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
    const offCtx = offscreen?.getContext("2d");
    if (!offscreen || !offCtx) {
      this.glowSprites.set(color, null);
      return null;
    }
    const half = GLOW_SPRITE_SIZE / 2;
    const rgb = hexToRgb(color);
    const gradient = offCtx.createRadialGradient(half, half, 0, half, half, half);
    if (rgb) {
      const [r, g, b] = rgb;
      gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1)`);
      gradient.addColorStop(0.32, `rgba(${r}, ${g}, ${b}, 0.72)`);
      gradient.addColorStop(0.62, `rgba(${r}, ${g}, ${b}, 0.22)`);
      gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    } else {
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
    }
    offCtx.fillStyle = gradient;
    offCtx.fillRect(0, 0, GLOW_SPRITE_SIZE, GLOW_SPRITE_SIZE);
    this.glowSprites.set(color, offscreen);
    return offscreen;
  }

  private getProjectileSprite(color: string, friendly: boolean): HTMLCanvasElement | null {
    const key = `${friendly ? "f" : "e"}:${color}`;
    if (this.projectileSprites.has(key)) {
      return this.projectileSprites.get(key) ?? null;
    }
    const offscreen = createOffscreenCanvas(PROJECTILE_SPRITE_SIZE, PROJECTILE_SPRITE_SIZE);
    const offCtx = offscreen?.getContext("2d");
    if (!offscreen || !offCtx) {
      this.projectileSprites.set(key, null);
      return null;
    }
    const half = PROJECTILE_SPRITE_SIZE / 2;
    const coreStop = friendly ? 0.34 : 0.4;
    const rgb = hexToRgb(color);
    const gradient = offCtx.createRadialGradient(half, half, 0, half, half, half);
    if (rgb) {
      const [r, g, b] = rgb;
      gradient.addColorStop(0, "#ffffff");
      gradient.addColorStop(coreStop * 0.55, `rgba(${r}, ${g}, ${b}, 1)`);
      gradient.addColorStop(coreStop, `rgba(${r}, ${g}, ${b}, 0.96)`);
      gradient.addColorStop(coreStop + 0.14, `rgba(${r}, ${g}, ${b}, 0.42)`);
      gradient.addColorStop(0.72, `rgba(${r}, ${g}, ${b}, 0.12)`);
      gradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    } else {
      gradient.addColorStop(0, color);
      gradient.addColorStop(coreStop, color);
      gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
    }
    offCtx.fillStyle = gradient;
    offCtx.fillRect(0, 0, PROJECTILE_SPRITE_SIZE, PROJECTILE_SPRITE_SIZE);
    this.projectileSprites.set(key, offscreen);
    return offscreen;
  }

  private getBaseGradientCanvas(
    width: number,
    height: number,
    worldHeight: number,
    scale: number,
  ): HTMLCanvasElement | null {
    if (
      this.baseGradientCanvas &&
      this.baseGradientWidth === width &&
      this.baseGradientHeight === height
    ) {
      return this.baseGradientCanvas;
    }
    const offscreen = createOffscreenCanvas(width, height);
    const offCtx =
      offscreen?.getContext("2d", { alpha: false }) ?? offscreen?.getContext("2d") ?? null;
    if (!offscreen || !offCtx) {
      return null;
    }
    offCtx.setTransform(scale, 0, 0, scale, 0, 0);
    const gradient = offCtx.createLinearGradient(0, 0, WORLD_WIDTH, worldHeight);
    gradient.addColorStop(0, "#050d1b");
    gradient.addColorStop(0.55, "#030914");
    gradient.addColorStop(1, "#090713");
    offCtx.fillStyle = gradient;
    offCtx.fillRect(0, 0, WORLD_WIDTH, worldHeight);
    this.baseGradientCanvas = offscreen;
    this.baseGradientWidth = width;
    this.baseGradientHeight = height;
    return offscreen;
  }

  private renderBackdropLayer(
    nebulas: readonly Nebula[],
    worldHeight: number,
    backgroundTime: number,
    playerParallaxY: number,
    scale: number,
  ): void {
    const context = this.context;
    const targetWidth = Math.max(1, this.canvas.width);
    const targetHeight = Math.max(1, this.canvas.height);

    if (!this.backdropDisabled && (!this.backdropCanvas || !this.backdropCtx)) {
      const offscreen = createOffscreenCanvas(targetWidth, targetHeight);
      const offCtx =
        offscreen?.getContext("2d", { alpha: false }) ?? offscreen?.getContext("2d") ?? null;
      if (offscreen && offCtx) {
        this.backdropCanvas = offscreen;
        this.backdropCtx = offCtx;
        this.backdropWidth = targetWidth;
        this.backdropHeight = targetHeight;
      } else {
        this.backdropDisabled = true;
      }
    }

    if (this.backdropCanvas && this.backdropCtx) {
      if (this.backdropWidth !== targetWidth || this.backdropHeight !== targetHeight) {
        this.backdropCanvas.width = targetWidth;
        this.backdropCanvas.height = targetHeight;
        this.backdropWidth = targetWidth;
        this.backdropHeight = targetHeight;
        this.backdropWorldHeight = -1;
      }

      const needsRefresh =
        Math.abs(worldHeight - this.backdropWorldHeight) > 0.5 ||
        Math.abs(backgroundTime - this.backdropCachedTime) >= BACKDROP_TIME_EPSILON ||
        Math.abs(playerParallaxY - this.backdropCachedParallax) >= BACKDROP_PARALLAX_EPSILON ||
        this.backdropCachedNebulas !== nebulas;

      if (needsRefresh) {
        this.backdropWorldHeight = worldHeight;
        this.backdropCachedTime = backgroundTime;
        this.backdropCachedParallax = playerParallaxY;
        this.backdropCachedNebulas = nebulas;

        const offCtx = this.backdropCtx;
        const baseGradient = this.getBaseGradientCanvas(
          targetWidth,
          targetHeight,
          worldHeight,
          scale,
        );
        if (baseGradient) {
          offCtx.setTransform(1, 0, 0, 1, 0, 0);
          offCtx.drawImage(baseGradient, 0, 0);
          offCtx.setTransform(scale, 0, 0, scale, 0, 0);
        } else {
          offCtx.setTransform(scale, 0, 0, scale, 0, 0);
          const gradient = offCtx.createLinearGradient(0, 0, WORLD_WIDTH, worldHeight);
          gradient.addColorStop(0, "#050d1b");
          gradient.addColorStop(0.55, "#030914");
          gradient.addColorStop(1, "#090713");
          offCtx.fillStyle = gradient;
          offCtx.fillRect(0, 0, WORLD_WIDTH, worldHeight);
        }
        this.drawNebulasTo(offCtx, nebulas, worldHeight, backgroundTime, playerParallaxY);
        this.drawMoonArcsTo(offCtx, worldHeight, backgroundTime);
      }

      context.setTransform(1, 0, 0, 1, 0, 0);
      context.drawImage(this.backdropCanvas, 0, 0);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      return;
    }

    context.fillStyle = this.getBackgroundGradient(worldHeight);
    context.fillRect(0, 0, WORLD_WIDTH, worldHeight);
    this.drawNebulasTo(context, nebulas, worldHeight, backgroundTime, playerParallaxY);
    this.drawMoonArcsTo(context, worldHeight, backgroundTime);
  }

  private drawMoonArcsTo(
    target: CanvasRenderingContext2D,
    worldHeight: number,
    backgroundTime: number,
  ): void {
    const moonX = wrappedParallaxX(980, backgroundTime, 3.2, WORLD_WIDTH, 190);
    target.strokeStyle = "rgba(133, 117, 188, 0.075)";
    target.lineWidth = 2;
    target.beginPath();
    target.arc(moonX, worldHeight * 0.2, 145, Math.PI * 0.72, Math.PI * 1.64);
    target.stroke();
    target.strokeStyle = "rgba(73, 128, 158, 0.045)";
    target.lineWidth = 8;
    target.beginPath();
    target.arc(moonX + 8, worldHeight * 0.2, 128, Math.PI * 0.72, Math.PI * 1.64);
    target.stroke();
  }

  private drawNebulasTo(
    target: CanvasRenderingContext2D,
    nebulas: readonly Nebula[],
    worldHeight: number,
    backgroundTime: number,
    playerParallaxY: number,
  ): void {
    for (const nebula of nebulas) {
      const centerX = wrappedParallaxX(
        nebula.x,
        backgroundTime,
        2 + nebula.depth * 9,
        WORLD_WIDTH,
        nebula.radius,
      );
      const centerY =
        nebula.yRatio * worldHeight - playerParallaxY * nebula.depth * 0.08;
      const span = WORLD_WIDTH + nebula.radius * 2;
      const diameter = nebula.radius * 2;
      const sprite = this.getNebulaSprite(nebula);
      for (let offset = -1; offset <= 1; offset += 1) {
        const copyX = centerX + offset * span;
        if (copyX + nebula.radius < 0 || copyX - nebula.radius > WORLD_WIDTH) {
          continue;
        }
        if (sprite) {
          target.drawImage(
            sprite,
            copyX - nebula.radius,
            centerY - nebula.radius,
            diameter,
            diameter,
          );
        } else {
          const haze = target.createRadialGradient(
            copyX,
            centerY,
            0,
            copyX,
            centerY,
            nebula.radius,
          );
          haze.addColorStop(0, `rgba(${nebula.color}, ${0.08 + nebula.depth * 0.08})`);
          haze.addColorStop(0.45, `rgba(${nebula.color}, 0.035)`);
          haze.addColorStop(1, `rgba(${nebula.color}, 0)`);
          target.fillStyle = haze;
          target.fillRect(copyX - nebula.radius, centerY - nebula.radius, diameter, diameter);
        }
      }
    }
  }

  private renderBackground(frame: RenderFrameState): void {
    const context = this.context;
    const scale = this.canvas.width / WORLD_WIDTH;
    const backgroundTime = frame.player ? frame.elapsed : frame.time;
    const playerParallaxY = frame.player
      ? frame.player.position.y - frame.worldHeight / 2
      : 0;

    this.renderBackdropLayer(
      frame.nebulas,
      frame.worldHeight,
      backgroundTime,
      playerParallaxY,
      scale,
    );

    this.ensureStarPartitions(frame.stars);
    this.renderStarLayer(this.farStars, frame.state, backgroundTime, playerParallaxY);
    this.renderBackdropDebris(frame.backdropDebris, playerParallaxY);

    context.strokeStyle = "rgba(61, 227, 255, 0.055)";
    context.lineWidth = 1;
    const drift = frame.player ? frame.elapsed * 38 : frame.time * 8;
    const gridOffset = drift % 80;
    context.beginPath();
    for (let x = -gridOffset; x < WORLD_WIDTH; x += 80) {
      context.moveTo(x, 0);
      context.lineTo(x, frame.worldHeight);
    }
    for (let y = 40; y < frame.worldHeight; y += 80) {
      context.moveTo(0, y);
      context.lineTo(WORLD_WIDTH, y);
    }
    context.stroke();

    this.renderStarLayer(this.nearStars, frame.state, backgroundTime, playerParallaxY);
    context.globalAlpha = 1;
  }

  private renderStarLayer(
    stars: readonly Star[],
    state: RenderFrameState["state"],
    time: number,
    playerParallaxY: number,
  ): void {
    const context = this.context;
    const motionStreaks = state === "playing" || state === "destroyed";
    let lastColor = "";
    for (const star of stars) {
      const twinkle = 0.78 + Math.sin(time * (0.7 + star.depth) + star.twinkle) * 0.22;
      context.globalAlpha = (0.16 + star.depth * 0.68) * twinkle;
      const color = star.depth > 0.75 ? "#9aefff" : "#b9c9da";
      if (color !== lastColor) {
        context.fillStyle = color;
        lastColor = color;
      }
      const y = star.y - playerParallaxY * star.depth * 0.025;
      const streak = motionStreaks ? 0.5 + star.depth * 3.5 : star.size;
      context.fillRect(star.x - streak, y, streak + star.size, star.size);
    }
    context.globalAlpha = 1;
  }

  private renderBackdropDebris(
    backdropDebris: readonly BackdropDebris[],
    playerParallaxY: number,
  ): void {
    const context = this.context;
    context.strokeStyle = "#8191b8";
    context.lineWidth = 1;
    for (const debris of backdropDebris) {
      const cx = debris.x;
      const cy = debris.y - playerParallaxY * debris.depth * 0.045;
      const cosine = Math.cos(debris.rotation);
      const sine = Math.sin(debris.rotation);
      context.globalAlpha = 0.025 + debris.depth * 0.065;
      context.beginPath();
      const first = debris.vertices[0];
      if (first) {
        context.moveTo(
          cx + first.x * cosine - first.y * sine,
          cy + first.x * sine + first.y * cosine,
        );
        for (let index = 1; index < debris.vertices.length; index += 1) {
          const point = debris.vertices[index];
          if (point) {
            context.lineTo(
              cx + point.x * cosine - point.y * sine,
              cy + point.x * sine + point.y * cosine,
            );
          }
        }
        context.closePath();
      }
      const leftX = -debris.size * 0.35;
      const rightX = debris.size * 0.45;
      context.moveTo(cx + leftX * cosine, cy + leftX * sine);
      context.lineTo(cx + rightX * cosine, cy + rightX * sine);
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  private renderProjectiles(projectiles: readonly Projectile[]): void {
    if (projectiles.length === 0) {
      return;
    }
    const context = this.context;
    for (const batch of this.beamBatches.values()) {
      batch.items.length = 0;
    }

    for (const projectile of projectiles) {
      if (projectile.beamLength > 0) {
        const key = `${projectile.color}:${projectile.radius}`;
        let batch = this.beamBatches.get(key);
        if (!batch) {
          batch = { color: projectile.color, items: [] };
          this.beamBatches.set(key, batch);
        }
        batch.items.push(projectile);
        continue;
      }

      const sprite = this.getProjectileSprite(projectile.color, projectile.friendly);
      if (sprite) {
        const scaleFactor = projectile.friendly ? 2.9 : 2.4;
        const drawRadius = projectile.radius * scaleFactor;
        context.drawImage(
          sprite,
          projectile.position.x - drawRadius,
          projectile.position.y - drawRadius,
          drawRadius * 2,
          drawRadius * 2,
        );
      } else {
        context.fillStyle = projectile.color;
        context.beginPath();
        context.arc(
          projectile.position.x,
          projectile.position.y,
          projectile.radius,
          0,
          TWO_PI,
        );
        context.fill();
      }
    }

    for (const batch of this.beamBatches.values()) {
      if (batch.items.length === 0) {
        continue;
      }
      const first = batch.items[0]!;
      context.strokeStyle = batch.color;
      context.beginPath();
      for (const projectile of batch.items) {
        const speed = Math.hypot(projectile.velocity.x, projectile.velocity.y);
        const scaleTrail = speed > 0 ? projectile.beamLength / speed : 0;
        context.moveTo(projectile.position.x, projectile.position.y);
        context.lineTo(
          projectile.position.x - projectile.velocity.x * scaleTrail,
          projectile.position.y - projectile.velocity.y * scaleTrail,
        );
      }
      context.globalAlpha = 0.28;
      context.lineWidth = first.radius * 3.2;
      context.stroke();
      context.globalAlpha = 1;
      context.lineWidth = first.radius;
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  private renderSmokeAndGlowParticles(): void {
    const context = this.context;

    let lastSmokeColor = "";
    for (const particle of this.smokeParticles) {
      const opacity = effectOpacity(particle);
      if (opacity <= 0 || particle.size <= 0) {
        continue;
      }
      if (particle.color !== lastSmokeColor) {
        context.fillStyle = particle.color;
        lastSmokeColor = particle.color;
      }
      context.globalAlpha = opacity;
      context.beginPath();
      context.arc(particle.position.x, particle.position.y, particle.size, 0, TWO_PI);
      context.fill();
    }

    for (const particle of this.glowParticles) {
      const opacity = effectOpacity(particle);
      if (opacity <= 0 || particle.size <= 0) {
        continue;
      }
      context.globalAlpha = opacity;
      const sprite = this.getGlowSprite(particle.color);
      if (sprite) {
        const drawRadius = particle.size * 2.1;
        context.drawImage(
          sprite,
          particle.position.x - drawRadius,
          particle.position.y - drawRadius,
          drawRadius * 2,
          drawRadius * 2,
        );
      } else {
        context.fillStyle = particle.color;
        context.beginPath();
        context.arc(particle.position.x, particle.position.y, particle.size, 0, TWO_PI);
        context.fill();
      }
    }
    context.globalAlpha = 1;
  }

  private renderSparkAndRingParticles(): void {
    const context = this.context;

    if (this.sparkParticles.length > 0) {
      for (const batch of this.sparkBatches.values()) {
        batch.coords.length = 0;
      }
      for (const particle of this.sparkParticles) {
        const opacity = effectOpacity(particle);
        if (opacity <= 0) {
          continue;
        }
        const bucketIndex = Math.min(
          SPARK_ALPHA_BUCKETS - 1,
          Math.floor(opacity * SPARK_ALPHA_BUCKETS),
        );
        const bucketAlpha = (bucketIndex + 0.65) / SPARK_ALPHA_BUCKETS;
        const key = `${particle.color}:${bucketIndex}`;
        let batch = this.sparkBatches.get(key);
        if (!batch) {
          batch = {
            color: particle.color,
            alpha: Math.min(1, bucketAlpha),
            lineWidth: 1.6,
            coords: [],
          };
          this.sparkBatches.set(key, batch);
        }
        const speed = Math.hypot(particle.velocity.x, particle.velocity.y);
        const streak = Math.min(18, 3 + speed * 0.035);
        const cosine = Math.cos(particle.rotation);
        const sine = Math.sin(particle.rotation);
        batch.coords.push(
          particle.position.x - streak * cosine,
          particle.position.y - streak * sine,
          particle.position.x + particle.size * cosine,
          particle.position.y + particle.size * sine,
        );
      }

      for (const batch of this.sparkBatches.values()) {
        const coords = batch.coords;
        if (coords.length === 0) {
          continue;
        }
        context.strokeStyle = batch.color;
        context.beginPath();
        for (let index = 0; index < coords.length; index += 4) {
          context.moveTo(coords[index]!, coords[index + 1]!);
          context.lineTo(coords[index + 2]!, coords[index + 3]!);
        }
        context.globalAlpha = batch.alpha * 0.28;
        context.lineWidth = batch.lineWidth + 3.6;
        context.stroke();
        context.globalAlpha = batch.alpha;
        context.lineWidth = batch.lineWidth;
        context.stroke();
      }
    }

    let lastRingColor = "";
    for (const particle of this.ringParticles) {
      const opacity = effectOpacity(particle);
      if (opacity <= 0 || particle.size <= 0) {
        continue;
      }
      if (particle.color !== lastRingColor) {
        context.strokeStyle = particle.color;
        lastRingColor = particle.color;
      }
      context.globalAlpha = opacity;
      context.lineWidth = Math.max(1, 3 * opacity);
      context.beginPath();
      context.arc(particle.position.x, particle.position.y, particle.size, 0, TWO_PI);
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  private renderWireFragments(fragments: readonly WireFragment[]): void {
    if (fragments.length === 0) {
      return;
    }
    const context = this.context;
    for (const batch of this.wireBatches.values()) {
      batch.coords.length = 0;
    }

    for (const fragment of fragments) {
      const opacity = wireFragmentOpacity(fragment);
      if (opacity <= 0) {
        continue;
      }
      const bucketIndex = Math.min(
        WIRE_ALPHA_BUCKETS - 1,
        Math.floor(opacity * WIRE_ALPHA_BUCKETS),
      );
      const bucketAlpha = Math.min(1, (bucketIndex + 0.65) / WIRE_ALPHA_BUCKETS);
      const widthKey = Math.round(fragment.lineWidth * 2);
      const key = `${fragment.color}:${bucketIndex}:${widthKey}`;
      let batch = this.wireBatches.get(key);
      if (!batch) {
        batch = {
          color: fragment.color,
          alpha: bucketAlpha,
          lineWidth: fragment.lineWidth,
          coords: [],
        };
        this.wireBatches.set(key, batch);
      }
      const cosine = Math.cos(fragment.rotation);
      const sine = Math.sin(fragment.rotation);
      const px = fragment.position.x;
      const py = fragment.position.y;
      batch.coords.push(
        px + fragment.start.x * cosine - fragment.start.y * sine,
        py + fragment.start.x * sine + fragment.start.y * cosine,
        px + fragment.end.x * cosine - fragment.end.y * sine,
        py + fragment.end.x * sine + fragment.end.y * cosine,
      );
    }

    for (const batch of this.wireBatches.values()) {
      const coords = batch.coords;
      if (coords.length === 0) {
        continue;
      }
      context.strokeStyle = batch.color;
      context.beginPath();
      for (let index = 0; index < coords.length; index += 4) {
        context.moveTo(coords[index]!, coords[index + 1]!);
        context.lineTo(coords[index + 2]!, coords[index + 3]!);
      }
      context.globalAlpha = batch.alpha * 0.24;
      context.lineWidth = batch.lineWidth + 4.4;
      context.stroke();
      context.globalAlpha = batch.alpha;
      context.lineWidth = batch.lineWidth;
      context.stroke();
    }
    context.globalAlpha = 1;
  }

  private strokeNeonPath(baseWidth: number, baseAlpha: number, glowSpread: number): void {
    const context = this.context;
    context.globalAlpha = baseAlpha * 0.24;
    context.lineWidth = baseWidth + glowSpread * 0.65;
    context.stroke();
    context.globalAlpha = baseAlpha;
    context.lineWidth = baseWidth;
    context.stroke();
  }

  private renderPlayer(
    player: Player,
    aim: Point,
    animationTime: number,
    firing: boolean,
  ): void {
    const context = this.context;
    const blinking = player.invulnerable > 0 && Math.floor(animationTime * 14) % 2 === 0;
    const alpha = blinking ? 0.42 : 1;

    context.save();
    context.translate(player.position.x, player.position.y);
    context.rotate(player.angle);
    context.globalAlpha = alpha;
    context.strokeStyle = "#3de3ff";
    context.fillStyle = "rgba(61, 227, 255, 0.08)";
    this.tracePolygon(player.ship.shape);
    context.fill();
    this.appendSegments(player.ship.details);
    this.strokeNeonPath(2, alpha, 7.5);

    const flameFlicker = 0.5 + 0.5 * Math.sin(animationTime * 48 + player.position.x * 0.13);
    context.beginPath();
    context.moveTo(player.tailX, -4);
    context.lineTo(player.tailX - 10 - flameFlicker * 8, 0);
    context.lineTo(player.tailX, 4);
    context.strokeStyle = "#70f0b1";
    this.strokeNeonPath(2, alpha, 5.5);
    context.restore();

    for (const mount of player.weapons) {
      this.renderWeaponMount(player, mount, animationTime);
    }

    context.strokeStyle = firing ? "rgba(61, 227, 255, 0.28)" : "rgba(61, 227, 255, 0.2)";
    context.lineWidth = 1;
    context.setLineDash([4, 8]);
    context.beginPath();
    context.moveTo(player.position.x, player.position.y);
    context.lineTo(aim.x, aim.y);
    context.stroke();
    context.setLineDash([]);

    const reticleRadius = firing ? 7.5 : 9;
    const innerGap = firing ? 4 : 5;
    const outerReach = firing ? 12.5 : 14;
    context.beginPath();
    context.arc(aim.x, aim.y, reticleRadius, 0, TWO_PI);
    context.moveTo(aim.x - outerReach, aim.y);
    context.lineTo(aim.x - innerGap, aim.y);
    context.moveTo(aim.x + innerGap, aim.y);
    context.lineTo(aim.x + outerReach, aim.y);
    context.moveTo(aim.x, aim.y - outerReach);
    context.lineTo(aim.x, aim.y - innerGap);
    context.moveTo(aim.x, aim.y + innerGap);
    context.lineTo(aim.x, aim.y + outerReach);
    context.strokeStyle = firing ? "rgba(216, 251, 255, 0.94)" : "rgba(216, 251, 255, 0.72)";
    context.lineWidth = firing ? 1.35 : 1;
    context.stroke();

    if (firing) {
      context.fillStyle = "#3de3ff";
      context.beginPath();
      context.arc(aim.x, aim.y, 1.8, 0, TWO_PI);
      context.fill();
    }
  }

  private renderTouchMoveStick(stick: NonNullable<RenderFrameState["touchMove"]>): void {
    const context = this.context;
    const dx = stick.position.x - stick.origin.x;
    const dy = stick.position.y - stick.origin.y;
    const distance = Math.hypot(dx, dy);
    const clampedDistance = Math.min(distance, stick.radius);
    const knobX = distance > 0 ? stick.origin.x + (dx / distance) * clampedDistance : stick.origin.x;
    const knobY = distance > 0 ? stick.origin.y + (dy / distance) * clampedDistance : stick.origin.y;

    context.strokeStyle = "rgba(61, 227, 255, 0.32)";
    context.fillStyle = "rgba(61, 227, 255, 0.05)";
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(stick.origin.x, stick.origin.y, stick.radius, 0, TWO_PI);
    context.fill();
    context.stroke();

    if (clampedDistance > 4) {
      context.strokeStyle = "rgba(61, 227, 255, 0.45)";
      context.lineWidth = 1.5;
      context.beginPath();
      context.moveTo(stick.origin.x, stick.origin.y);
      context.lineTo(knobX, knobY);
      context.stroke();
    }

    context.strokeStyle = "rgba(216, 251, 255, 0.8)";
    context.fillStyle = "rgba(61, 227, 255, 0.22)";
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(knobX, knobY, 16, 0, TWO_PI);
    context.fill();
    context.stroke();
  }

  private renderCombatBanner(banner: CombatBanner): void {
    const progress = 1 - clamp(banner.life / banner.maxLife, 0, 1);
    const fadeIn = Math.min(1, progress / 0.15);
    const fadeOut = Math.min(1, (1 - progress) / 0.32);
    const opacity = Math.min(fadeIn, fadeOut);
    if (opacity <= 0.01) {
      return;
    }

    const context = this.context;
    const centerX = WORLD_WIDTH / 2;
    const y = 72;
    context.save();
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = '600 18px "Space Grotesk", system-ui, sans-serif';

    const measuredWidth =
      typeof context.measureText === "function"
        ? context.measureText(banner.title).width
        : banner.title.length * 11;
    const ruleGap = Math.max(64, measuredWidth / 2 + 18);
    const ruleOuter = ruleGap + 56;

    context.strokeStyle = banner.color;
    context.lineWidth = 1;
    context.globalAlpha = opacity * 0.45;
    context.beginPath();
    context.moveTo(centerX - ruleOuter, y);
    context.lineTo(centerX - ruleGap, y);
    context.moveTo(centerX + ruleGap, y);
    context.lineTo(centerX + ruleOuter, y);
    context.stroke();

    context.globalAlpha = opacity;
    context.fillStyle = banner.color;
    context.fillText(banner.title, centerX, y);

    if (banner.subtitle) {
      context.globalAlpha = opacity * 0.82;
      context.fillStyle = "#eef7ff";
      context.font = '500 11px "IBM Plex Mono", ui-monospace, monospace';
      context.fillText(banner.subtitle, centerX, y + 20);
    }
    context.restore();
  }

  private renderWeaponMount(player: Player, mount: WeaponMount, time: number): void {
    const context = this.context;
    const definition = WEAPONS[mount.id];
    const position = mount.worldPosition;
    const maximum = weaponMaxDurability(definition, mount.level);
    const damaged = mount.health < maximum;
    const blinking = mount.hitFlash > 0 && Math.floor(time * 18) % 2 === 0;

    if (definition.movement) {
      context.strokeStyle = `${definition.color}2e`;
      context.lineWidth = 1;
      context.setLineDash([3, 6]);
      context.beginPath();
      context.moveTo(player.position.x, player.position.y);
      context.lineTo(position.x, position.y);
      context.stroke();
      context.setLineDash([]);
    }

    context.save();
    context.translate(position.x, position.y);
    context.rotate(mount.facingAngle);
    const recoilOffset =
      definition.recoilDistance * Math.sin((mount.feedback.recoil * Math.PI) / 2);
    context.translate(-recoilOffset, 0);
    context.strokeStyle = blinking ? "#ffffff" : definition.color;
    context.fillStyle = `${definition.color}18`;
    this.tracePolygon(definition.shape);
    context.fill();
    this.appendSegments(definition.details);
    this.strokeNeonPath(1.7, 1, blinking ? 8 : 5.2);
    this.renderWeaponMechanism(mount, definition);
    this.renderMuzzleFlash(mount, definition);
    context.restore();

    if (damaged || mount.hitFlash > 0) {
      const width = definition.collisionRadius * 2;
      const ratio = clamp(mount.health / maximum, 0, 1);
      context.fillStyle = "rgba(255,255,255,0.12)";
      context.fillRect(
        position.x - width / 2,
        position.y - definition.collisionRadius - 8,
        width,
        2,
      );
      context.fillStyle = ratio < 0.3 ? "#ff5c75" : definition.color;
      context.fillRect(
        position.x - width / 2,
        position.y - definition.collisionRadius - 8,
        width * ratio,
        2,
      );
    }

    if (definition.ammoCapacity !== null) {
      const empty =
        mount.id === "laser"
          ? mount.burstShots <= 0 && (mount.ammo ?? 0) <= 0
          : (mount.clipAmmo ?? 0) <= 0 && (mount.ammo ?? 0) <= 0;
      if (empty) {
        const pulse = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(time * 9));
        context.strokeStyle = "#ffc766";
        context.globalAlpha = pulse;
        context.lineWidth = 1.25;
        context.setLineDash([4, 4]);
        context.beginPath();
        context.arc(position.x, position.y, definition.collisionRadius + 4, 0, TWO_PI);
        context.stroke();
        context.setLineDash([]);
        context.globalAlpha = 1;
      } else if (mount.id === "pulse" && mount.cooldown > definition.cooldown + 0.05) {
        const reloadDuration = pulseReloadTime(mount.level);
        const progress = clamp(
          1 - (mount.cooldown - definition.cooldown) / reloadDuration,
          0,
          1,
        );
        context.strokeStyle = definition.color;
        context.globalAlpha = 0.65;
        context.lineWidth = 1.5;
        context.beginPath();
        context.arc(
          position.x,
          position.y,
          definition.collisionRadius + 4,
          -Math.PI / 2,
          -Math.PI / 2 + progress * TWO_PI,
        );
        context.stroke();
        context.globalAlpha = 1;
      }
    }
  }

  private renderWeaponMechanism(
    mount: WeaponMount,
    definition: WeaponDefinition,
  ): void {
    const context = this.context;
    context.save();
    switch (mount.id) {
      case "rapid":
      case "rapid2": {
        const side = mount.id === "rapid" ? -1 : 1;
        const boltX = 5 - mount.feedback.recoil * 8;
        context.beginPath();
        context.moveTo(boltX - 5, side * 2.5);
        context.lineTo(boltX + 3, side * 2.5);
        context.lineWidth = 2.5;
        context.stroke();
        break;
      }
      case "fan": {
        const barrelAngle = Math.sin(mount.phase) * 0.68;
        context.beginPath();
        context.moveTo(-3, 0);
        context.lineTo(Math.cos(barrelAngle) * 17, Math.sin(barrelAngle) * 17);
        context.lineWidth = 1.5 + mount.feedback.activity;
        context.stroke();
        break;
      }
      case "pulse": {
        const clipCharge = (mount.clipAmmo ?? 0) / pulseClipSize(mount.level);
        const reloadRemaining = clamp(
          (mount.cooldown - definition.cooldown) / pulseReloadTime(mount.level),
          0,
          1,
        );
        const visibleCharge = clipCharge * (1 - reloadRemaining);
        context.beginPath();
        context.moveTo(-6, 0);
        context.lineTo(-6 + 22 * visibleCharge, 0);
        context.lineWidth = 3.5;
        context.stroke();
        context.beginPath();
        context.arc(4, 0, 3 + visibleCharge * 4, 0, TWO_PI);
        context.lineWidth = 1;
        context.stroke();
        break;
      }
      case "spray": {
        const barrelCount = 5 + mount.level * 2;
        const activeBarrel =
          ((Math.floor(mount.phase) - 1) % barrelCount + barrelCount) % barrelCount;
        context.globalAlpha = 0.4;
        context.lineWidth = 1;
        context.beginPath();
        let activeAngle = 0;
        for (let barrel = 0; barrel < barrelCount; barrel += 1) {
          const arc = barrelCount === 1 ? 0 : barrel / (barrelCount - 1) - 0.5;
          const angle = (arc * (140 * Math.PI)) / 180;
          if (barrel === activeBarrel) {
            activeAngle = angle;
          } else {
            context.moveTo(-2, 0);
            context.lineTo(Math.cos(angle) * 15, Math.sin(angle) * 15);
          }
        }
        context.stroke();
        context.globalAlpha = 1;
        context.lineWidth = 2.5;
        context.beginPath();
        context.moveTo(-2, 0);
        context.lineTo(Math.cos(activeAngle) * 15, Math.sin(activeAngle) * 15);
        context.stroke();
        break;
      }
      case "laser": {
        const capacitor = mount.burstShots / 30;
        context.fillStyle = definition.color;
        context.globalAlpha = 0.25 + capacitor * 0.65;
        context.fillRect(-9, -3, 17 * capacitor, 6);
        context.beginPath();
        context.arc(4, 0, 4 + capacitor * 3, 0, TWO_PI);
        context.lineWidth = 1 + capacitor * 1.5;
        context.stroke();
        break;
      }
      case "orbit":
        context.rotate(mount.motionPhase * 1.8);
        context.beginPath();
        context.moveTo(-7, -7);
        context.lineTo(7, 7);
        context.moveTo(7, -7);
        context.lineTo(-7, 7);
        context.lineWidth = 1 + mount.feedback.activity;
        context.stroke();
        break;
      case "drone": {
        const wingFlex = Math.sin(mount.motionPhase * 2) * 2;
        context.beginPath();
        context.moveTo(-5, -4);
        context.lineTo(-9, -10 - wingFlex);
        context.moveTo(-5, 4);
        context.lineTo(-9, 10 + wingFlex);
        context.stroke();
        context.beginPath();
        context.arc(7, 0, 2.5 + mount.feedback.activity, 0, TWO_PI);
        context.fillStyle = definition.color;
        context.globalAlpha = 0.45 + mount.feedback.activity * 0.5;
        context.fill();
        break;
      }
      case "blade": {
        const sweepEnergy = 0.35 + Math.abs(Math.cos(mount.motionPhase)) * 0.65;
        context.beginPath();
        context.moveTo(-16, -2);
        context.lineTo(22, 0);
        context.lineTo(-16, 2);
        context.globalAlpha = sweepEnergy;
        context.lineWidth = 1.5 + mount.feedback.activity * 2;
        context.stroke();
        break;
      }
      case "rail": {
        const charge = clamp(
          1 - mount.cooldown / weaponCooldown(definition, mount.level),
          0,
          1,
        );
        const railSpread = 3 + charge * 2;
        context.beginPath();
        context.moveTo(-10, -railSpread);
        context.lineTo(18, -railSpread);
        context.moveTo(-10, railSpread);
        context.lineTo(18, railSpread);
        context.stroke();
        context.beginPath();
        context.moveTo(-10, 0);
        context.lineTo(-10 + 30 * charge, 0);
        context.lineWidth = 2.5;
        context.stroke();
        break;
      }
      case "flak": {
        const chamberRadius = 4 + mount.feedback.activity * 4;
        context.beginPath();
        context.arc(1, 0, chamberRadius, 0, TWO_PI);
        context.lineWidth = 1 + mount.feedback.activity * 1.5;
        context.stroke();
        break;
      }
      case "shell":
      case "shell2": {
        const barrelLength = 15 - mount.feedback.recoil * 3;
        context.beginPath();
        for (const angle of shellAngles(mount.id, mount.level)) {
          context.moveTo(Math.cos(angle) * 2, Math.sin(angle) * 2);
          context.lineTo(Math.cos(angle) * barrelLength, Math.sin(angle) * barrelLength);
        }
        context.lineWidth = 1.5;
        context.stroke();
        break;
      }
    }
    context.restore();
  }

  private renderMuzzleFlash(mount: WeaponMount, definition: WeaponDefinition): void {
    if (mount.feedback.muzzleFlashes.length === 0) {
      return;
    }
    const context = this.context;
    for (const flash of mount.feedback.muzzleFlashes) {
      const length = definition.muzzleFlashSize * (0.55 + flash.intensity * 0.45);
      const width = 2 + definition.muzzleFlashSize * 0.28 * flash.intensity;
      context.save();
      context.rotate(flash.angle);
      context.translate(definition.muzzleOffset.x, definition.muzzleOffset.y);
      context.globalAlpha = 0.35 + flash.intensity * 0.65;
      context.fillStyle = "#ffffff";
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(length, -width);
      context.lineTo(length * 0.65, 0);
      context.lineTo(length, width);
      context.closePath();
      context.fill();
      context.strokeStyle = definition.color;
      context.lineWidth = 1.25;
      context.stroke();
      context.restore();
    }
  }

  private renderEnemy(enemy: Enemy): void {
    const context = this.context;
    const definition = ENEMIES[enemy.kind];
    const isBoss = enemy.kind === "boss";
    const color = enemy.hitFlash > 0 ? "#fff4f6" : definition.color;
    context.save();
    context.translate(enemy.position.x, enemy.position.y);
    context.rotate(enemy.kind === "eagle" ? enemy.velocity.angle : Math.PI);
    context.strokeStyle = color;
    context.fillStyle = isBoss
      ? "rgba(255, 199, 102, 0.06)"
      : "rgba(255, 92, 117, 0.055)";

    this.tracePolygon(definition.shape);
    context.fill();
    this.appendSegments(definition.details);
    if (isBoss) {
      const ringRadius = enemy.radius * 0.55;
      context.moveTo(ringRadius, 0);
      context.arc(0, 0, ringRadius, 0, TWO_PI);
    }
    this.strokeNeonPath(isBoss ? 2.5 : 1.5, 1, isBoss ? 10 : 5.2);
    context.restore();

    if (isBoss) {
      const width = 300;
      const ratio = clamp(enemy.health / enemy.maxHealth, 0, 1);
      context.fillStyle = "rgba(255,255,255,0.09)";
      context.fillRect(WORLD_WIDTH / 2 - width / 2, 24, width, 5);
      context.fillStyle = "#ffc766";
      context.fillRect(WORLD_WIDTH / 2 - width / 2, 24, width * ratio, 5);
    }
  }

  private tracePolygon(points: readonly Point[]): void {
    const first = points[0];
    if (!first) {
      return;
    }
    this.context.beginPath();
    this.context.moveTo(first.x, first.y);
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];
      if (point) {
        this.context.lineTo(point.x, point.y);
      }
    }
    this.context.closePath();
  }

  private appendSegments(segments: readonly (readonly [Point, Point])[]): void {
    for (const [start, end] of segments) {
      this.context.moveTo(start.x, start.y);
      this.context.lineTo(end.x, end.y);
    }
  }
}
