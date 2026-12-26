import { GameAudio } from "./audio";
import {
  getShip,
  MAX_WEAPONS,
  MAX_WEAPON_LEVEL,
  SHIPS,
  type ShipDefinition,
  type ShipId,
  WEAPONS,
  type WeaponId,
  type WireframeSegment,
  weaponMaxDurability,
  weaponRepairCost as calculateWeaponRepairCost,
  weaponUpgradeCost,
  WORLD_HEIGHT,
  WORLD_WIDTH,
} from "./config";
import {
  advanceWireFragment,
  createWireExplosion,
  type WireFragment,
} from "./destruction";
import { advanceEffectParticle, type EffectParticle } from "./effects";
import {
  centipedeLength,
  ENEMIES,
  FORMATIONS,
  formationTop,
  type EnemyKind,
  type FormationId,
} from "./enemies";
import { InputController, type QuickAction } from "./input";
import { resolveArmoryAction } from "./loadout";
import {
  advanceCooldown,
  reflectVector,
  rectangleCircleOverlap,
  segmentCircleHit,
  segmentCircleHitFraction,
  segmentRectangleHit,
  transformLocalPoint,
  type SegmentHit,
  usesFallbackCannon,
} from "./mechanics";
import { advanceMountMotion, animatedMountOffset, mountMotionBounds } from "./mount-motion";
import { GameRenderer } from "./renderer";
import {
  bossArrivalThreatLimit,
  chooseOpenLaneY,
  chooseSpawn,
  enemyThreat,
  formationCuesForWave,
  formationThreat,
  randomSpawnInterval,
  threatLimit,
} from "./spawning";
import type {
  BackdropDebris,
  CombatBanner,
  Enemy,
  GameCallbacks,
  GameSnapshot,
  GameState,
  Nebula,
  Player,
  Projectile,
  ScheduledFormation,
  ShopItem,
  Star,
  WeaponMount,
} from "./types";
import { circlesOverlap, clamp, type Point, Vector } from "./vector";
import {
  advanceWeaponFeedback,
  createWeaponFeedback,
  triggerWeaponFeedback,
} from "./weapon-feedback";
import {
  flakBlastRadius,
  flakSplashDamage,
  pulseClipSize,
  pulseReloadTime,
  railPierce,
  resolveLaserImpact,
  shellAngles,
  weaponCooldown,
  weaponDamage,
} from "./weapons";

export type { GameCallbacks, GameSnapshot, GameState, ShopItem } from "./types";

interface SpawnEnemyOptions {
  y?: number;
  xOffset?: number;
  speed?: number;
  pathOffset?: number;
  inFormation?: boolean;
}

interface ProjectileCollision {
  enemy: Enemy;
  impact: SegmentHit;
}

const REPAIR_RATE = 1.5;
const BASE_FIRE_COOLDOWN = 0.5;
const HIGH_SCORE_KEY = "corvus-high-score";
const RESPAWN_COST = 2500;
const MAX_PARTICLES = 520;
const MAX_WIRE_FRAGMENTS = 420;
const DESTRUCTION_DURATION = 1.75;
const SPRAY_ARC_RADIANS = (140 * Math.PI) / 180;

function swapRemove<T>(items: T[], index: number): void {
  const last = items.pop();
  if (last !== undefined && index < items.length) {
    items[index] = last;
  }
}

function createDebrisVertices(sides: number, size: number): readonly Point[] {
  const vertices: Point[] = [];
  for (let point = 0; point < sides; point += 1) {
    const angle = (point / sides) * Math.PI * 2;
    const radius = size * (0.72 + Math.sin(point * 2.37 + sides) * 0.18);
    vertices.push({
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
    });
  }
  return vertices;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export class Game {
  private readonly renderer: GameRenderer;
  private readonly audio: GameAudio;
  private readonly input: InputController;
  private readonly resizeObserver: ResizeObserver;
  private readonly stars: Star[];
  private readonly nebulas: readonly Nebula[];
  private readonly backdropDebris: BackdropDebris[];
  private readonly projectiles: Projectile[] = [];
  private readonly enemies: Enemy[] = [];
  private readonly particles: EffectParticle[] = [];
  private readonly wireFragments: WireFragment[] = [];
  private readonly scheduledFormations: ScheduledFormation[] = [];
  private readonly collisionBuffer: ProjectileCollision[] = [];
  private readonly occupiedLaneBuffer: number[] = [];
  private readonly prevPoint: Point = { x: 0, y: 0 };
  private readonly nextPoint: Point = { x: 0, y: 0 };
  private readonly shakeOffset: Point = { x: 0, y: 0 };
  private player: Player | null = null;
  private banner: CombatBanner | null = null;
  private state: GameState = "menu";
  private credits = 0;
  private score = 0;
  private cachedHighScore = 0;
  private elapsed = 0;
  private wave = 1;
  private spawnCooldown = 0;
  private lastBossWave = 0;
  private nextEnemyId = 1;
  private lastFrameTime = performance.now();
  private uiCooldown = 0;
  private screenFlash = 0;
  private shakeIntensity = 0;
  private shakePhase = 0;
  private worldHeight = WORLD_HEIGHT;
  private engineParticleCooldown = 0;
  private destructionCountdown = 0;
  private pendingRespawn = false;
  private particleCursor = 0;
  private wireFragmentCursor = 0;
  private rafId: number | null = null;
  private disposed = false;

  public constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: GameCallbacks,
  ) {
    const context = canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d");
    if (!context) {
      throw new Error("Canvas 2D is not supported by this browser.");
    }
    this.renderer = new GameRenderer(canvas, context);
    this.audio = new GameAudio();
    this.cachedHighScore = this.readHighScore();
    this.input = new InputController(
      canvas,
      () => this.togglePause(),
      (action, slot) => this.applyQuickAction(action, slot),
      () => this.emitSnapshot(),
      () => this.repairShip(),
      () => this.toggleMute(),
    );
    this.stars = Array.from({ length: 190 }, () => ({
      x: Math.random() * WORLD_WIDTH,
      y: Math.random() * this.worldHeight,
      depth: Math.random() * 0.9 + 0.1,
      size: Math.random() * 1.4 + 0.4,
      twinkle: Math.random() * Math.PI * 2,
    }));
    this.nebulas = [
      { x: 160, yRatio: 0.2, radius: 260, depth: 0.12, color: "45, 96, 154" },
      { x: 690, yRatio: 0.82, radius: 320, depth: 0.18, color: "86, 46, 128" },
      { x: 1110, yRatio: 0.38, radius: 220, depth: 0.25, color: "26, 112, 124" },
    ];
    this.backdropDebris = Array.from({ length: 11 }, () => {
      const size = 10 + Math.random() * 28;
      const sides = 5 + Math.floor(Math.random() * 4);
      return {
        x: Math.random() * WORLD_WIDTH,
        y: Math.random() * this.worldHeight,
        depth: Math.random() * 0.55 + 0.15,
        size,
        rotation: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.18,
        sides,
        vertices: createDebrisVertices(sides, size),
      };
    });

    this.resizeObserver = new ResizeObserver(this.resizeCanvas);
    this.resizeObserver.observe(canvas);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("blur", this.handleWindowBlur);

    this.resizeCanvas();
    this.render(performance.now() / 1000);
    this.syncAnimationLoop();
    this.emitState();
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopAnimationLoop();
    this.resizeObserver.disconnect();
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    window.removeEventListener("blur", this.handleWindowBlur);
    this.input.dispose();
    this.renderer.dispose();
    this.audio.dispose();
  }

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden && this.state === "playing") {
      this.pause();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.pause();
  };

  public start(shipId: ShipId): void {
    this.audio.unlock();
    const ship = getShip(shipId);
    this.player = this.createPlayer(ship);
    this.projectiles.length = 0;
    this.enemies.length = 0;
    this.particles.length = 0;
    this.wireFragments.length = 0;
    this.particleCursor = 0;
    this.wireFragmentCursor = 0;
    this.credits = 150;
    this.score = 0;
    this.elapsed = 0;
    this.wave = 1;
    this.spawnCooldown = 7.5;
    this.lastBossWave = 0;
    this.nextEnemyId = 1;
    this.scheduledFormations.length = 0;
    this.engineParticleCooldown = 0;
    this.destructionCountdown = 0;
    this.pendingRespawn = false;
    const openingTop = this.worldHeight / 2 - FORMATIONS.chevron.height / 2;
    this.scheduledFormations.push(
      { at: 0.5, id: "chevron", preferredTop: openingTop },
      { at: 1.75, id: "chevron", preferredTop: openingTop },
      { at: 3, id: "chevron", preferredTop: openingTop },
    );
    this.screenFlash = 0;
    this.shakeIntensity = 0;
    this.shakePhase = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.banner = null;
    this.input.aim.x = 600;
    this.input.aim.y = this.worldHeight / 2;
    this.setState("playing");
    this.canvas.focus({ preventScroll: true });
  }

  private createPlayer(ship: ShipDefinition): Player {
    let tailX = Number.POSITIVE_INFINITY;
    for (const point of ship.shape) {
      if (point.x < tailX) {
        tailX = point.x;
      }
    }
    return {
      position: new Vector(115, this.worldHeight / 2),
      velocity: new Vector(),
      angle: 0,
      health: ship.hull,
      invulnerable: 1,
      baseCooldown: 0,
      weapons: [],
      ship,
      tailX: Number.isFinite(tailX) ? tailX : -10,
    };
  }

  public returnToMenu(): void {
    this.player = null;
    this.projectiles.length = 0;
    this.enemies.length = 0;
    this.particles.length = 0;
    this.wireFragments.length = 0;
    this.scheduledFormations.length = 0;
    this.particleCursor = 0;
    this.wireFragmentCursor = 0;
    this.credits = 0;
    this.score = 0;
    this.elapsed = 0;
    this.wave = 1;
    this.spawnCooldown = 0;
    this.lastBossWave = 0;
    this.engineParticleCooldown = 0;
    this.screenFlash = 0;
    this.shakeIntensity = 0;
    this.shakePhase = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.banner = null;
    this.destructionCountdown = 0;
    this.pendingRespawn = false;
    this.setState("menu");
  }

  public togglePause(): void {
    if (this.state === "playing") {
      this.pause();
    } else if (this.state === "paused") {
      this.resume();
    }
  }

  public pause(): void {
    if (this.state === "playing") {
      this.audio.playPauseToggle(true);
      this.setState("paused");
    }
  }

  public resume(): void {
    if (this.state === "paused") {
      this.audio.unlock();
      this.audio.playPauseToggle(false);
      this.lastFrameTime = performance.now();
      this.setState("playing");
      this.canvas.focus({ preventScroll: true });
    }
  }

  public toggleMute(): boolean {
    const muted = this.audio.toggleMute();
    this.emitSnapshot();
    return muted;
  }

  public get muted(): boolean {
    return this.audio.muted;
  }

  public purchaseWeapon(id: WeaponId): boolean {
    const player = this.player;
    const definition = WEAPONS[id];
    if (
      !this.canManageLoadout ||
      !player ||
      !player.ship.armory.includes(id) ||
      player.weapons.some((weapon) => weapon.id === id) ||
      player.weapons.length >= MAX_WEAPONS ||
      this.credits < definition.price
    ) {
      return false;
    }

    this.credits -= definition.price;
    player.weapons.push({
      id,
      level: 1,
      cooldown: definition.cooldown * (0.45 + player.weapons.length * 0.35),
      phase: player.weapons.length * 0.7,
      motionPhase: player.ship.armory.indexOf(id) * 0.9,
      feedback: createWeaponFeedback(),
      health: weaponMaxDurability(definition, 1),
      ammo: definition.ammoCapacity,
      burstShots: 0,
      clipAmmo: id === "pulse" ? pulseClipSize(1) : null,
      contactCooldown: 0,
      hitFlash: 0,
      worldPosition: player.position.clone(),
      facingAngle: player.angle,
    });
    this.clampPlayerToWorld(player);
    this.syncMountTransforms(player);
    this.audio.unlock();
    this.audio.playShopAction("purchase");
    this.render(performance.now() / 1000);
    this.emitSnapshot();
    return true;
  }

  public upgradeWeapon(id: WeaponId): boolean {
    if (!this.canManageLoadout) {
      return false;
    }
    const mount = this.player?.weapons.find((weapon) => weapon.id === id);
    if (!mount || mount.level >= MAX_WEAPON_LEVEL) {
      return false;
    }
    const cost = weaponUpgradeCost(mount.level);
    if (this.credits < cost) {
      return false;
    }
    this.credits -= cost;
    const oldMaximum = weaponMaxDurability(WEAPONS[id], mount.level);
    mount.level += 1;
    mount.health += weaponMaxDurability(WEAPONS[id], mount.level) - oldMaximum;
    if (mount.id === "pulse" && mount.clipAmmo !== null) {
      mount.clipAmmo += 3;
    }
    this.audio.unlock();
    this.audio.playShopAction("upgrade");
    this.render(performance.now() / 1000);
    this.emitSnapshot();
    return true;
  }

  public repairWeapon(id: WeaponId): boolean {
    if (!this.canManageLoadout) {
      return false;
    }
    const mount = this.player?.weapons.find((weapon) => weapon.id === id);
    if (!mount) {
      return false;
    }
    const definition = WEAPONS[id];
    const cost = calculateWeaponRepairCost(definition, mount.level, mount.health);
    if (cost <= 0 || this.credits < cost) {
      return false;
    }
    this.credits -= cost;
    mount.health = weaponMaxDurability(definition, mount.level);
    this.audio.unlock();
    this.audio.playShopAction("repair");
    this.render(performance.now() / 1000);
    this.emitSnapshot();
    return true;
  }

  public reloadWeapon(id: WeaponId): boolean {
    if (!this.canManageLoadout) {
      return false;
    }
    const mount = this.player?.weapons.find((weapon) => weapon.id === id);
    const definition = WEAPONS[id];
    if (!mount || mount.ammo === null || definition.ammoCapacity === null) {
      return false;
    }
    const cost = (definition.ammoCapacity - mount.ammo) * definition.reloadPrice;
    if (cost <= 0 || this.credits < cost) {
      return false;
    }
    this.credits -= cost;
    mount.ammo = definition.ammoCapacity;
    this.audio.unlock();
    this.audio.playShopAction("reload");
    this.render(performance.now() / 1000);
    this.emitSnapshot();
    return true;
  }

  public setQuickAction(action: QuickAction): void {
    if (!this.canManageLoadout) {
      return;
    }
    this.input.setQuickAction(action);
  }

  public repairShip(): boolean {
    const player = this.player;
    const cost = this.repairCost;
    if (!this.canManageLoadout || !player || cost <= 0 || this.credits < cost) {
      return false;
    }
    this.credits -= cost;
    player.health = player.ship.hull;
    this.audio.unlock();
    this.audio.playShopAction("repair");
    this.emitSnapshot();
    return true;
  }

  public get repairCost(): number {
    if (!this.player) {
      return 0;
    }
    return Math.ceil((this.player.ship.hull - this.player.health) * REPAIR_RATE);
  }

  private get shouldAnimate(): boolean {
    return (
      !this.disposed &&
      (this.state === "menu" || this.state === "playing" || this.state === "destroyed")
    );
  }

  private syncAnimationLoop(): void {
    if (this.shouldAnimate) {
      if (this.rafId === null) {
        this.lastFrameTime = performance.now();
        this.rafId = requestAnimationFrame(this.tick);
      }
    } else {
      this.stopAnimationLoop();
    }
  }

  private stopAnimationLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private readonly tick = (timestamp: number): void => {
    this.rafId = null;
    if (!this.shouldAnimate) {
      return;
    }
    const delta = Math.min(Math.max(0, (timestamp - this.lastFrameTime) / 1000), 0.04);
    this.lastFrameTime = timestamp;

    if (this.state === "playing") {
      this.update(delta);
    } else if (this.state === "destroyed") {
      this.updateDestruction(delta);
    }
    this.render(timestamp / 1000);

    if (this.state === "playing" || this.state === "destroyed") {
      this.uiCooldown -= delta;
      if (this.uiCooldown <= 0) {
        this.uiCooldown = 0.12;
        this.emitSnapshot();
      }
    }
    if (this.shouldAnimate && this.rafId === null) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private update(delta: number): void {
    const player = this.player;
    if (!player) {
      return;
    }

    this.elapsed += delta;
    const nextWave = Math.floor(this.elapsed / 18) + 1;
    if (nextWave !== this.wave) {
      this.wave = nextWave;
      const isBossWave = nextWave >= 5 && nextWave % 5 === 0;
      this.audio.playWaveAdvance(isBossWave);
      this.showBanner(
        `WAVE ${String(nextWave).padStart(2, "0")}`,
        isBossWave ? "BOSS INCOMING" : null,
        isBossWave ? "#ffc766" : "#3de3ff",
        isBossWave ? 2.8 : 2,
      );
      this.createBurst(new Vector(WORLD_WIDTH * 0.72, 52), "#3de3ff", 18);
      this.scheduledFormations.length = 0;
      for (const cue of formationCuesForWave(this.wave)) {
        const definition = FORMATIONS[cue.id];
        this.scheduledFormations.push({
          at: this.elapsed + cue.delay,
          id: cue.id,
          preferredTop: 22 + Math.random() * (this.worldHeight - definition.height - 44),
        });
      }
    }

    this.updateStars(delta);
    this.updatePlayer(player, delta);
    this.updateSpawning(delta);
    this.updateEnemies(player, delta);
    if (this.state !== "playing") {
      return;
    }
    this.updateProjectiles(player, delta);
    if (this.state !== "playing") {
      return;
    }
    this.updateParticles(delta);
    this.updateWireFragments(delta);
    this.updateEffectsState(delta, 2.4);
  }

  private updateDestruction(delta: number): void {
    this.updateStars(delta * 0.7);
    this.updateParticles(delta);
    this.updateWireFragments(delta);
    this.updateEffectsState(delta, 1.8);
    this.destructionCountdown -= delta;
    if (this.destructionCountdown > 0) {
      return;
    }

    const destroyedPlayer = this.player;
    if (this.pendingRespawn && destroyedPlayer && this.credits >= RESPAWN_COST) {
      this.credits -= RESPAWN_COST;
      const shockOrigin = destroyedPlayer.position.clone();
      this.player = this.createPlayer(destroyedPlayer.ship);
      this.player.invulnerable = 2;
      for (let index = this.enemies.length - 1; index >= 0; index -= 1) {
        const enemy = this.enemies[index];
        if (!enemy) {
          continue;
        }
        enemy.health -= 80;
        if (enemy.health <= 0) {
          this.enemies.splice(index, 1);
          this.explodeEnemy(
            enemy,
            Vector.between(shockOrigin, enemy.position).normalize().scale(420),
          );
        }
      }
      for (let index = this.projectiles.length - 1; index >= 0; index -= 1) {
        if (!this.projectiles[index]?.friendly) {
          swapRemove(this.projectiles, index);
        }
      }
      this.createBurst(this.player.position, "#3de3ff", 22);
      this.audio.playRespawn();
      this.pendingRespawn = false;
      this.setState("playing");
      return;
    }

    this.pendingRespawn = false;
    this.shakeIntensity = 0;
    this.shakePhase = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.banner = null;
    this.saveHighScore();
    this.setState("gameover");
  }

  private showBanner(
    title: string,
    subtitle: string | null,
    color: string,
    duration: number,
  ): void {
    this.banner = { title, subtitle, color, life: duration, maxLife: duration };
  }

  private addScreenShake(intensity: number): void {
    if (prefersReducedMotion()) {
      return;
    }
    if (intensity > this.shakeIntensity) {
      this.shakeIntensity = Math.min(8, intensity);
    }
  }

  private updateEffectsState(delta: number, flashDecay: number): void {
    this.screenFlash = Math.max(0, this.screenFlash - delta * flashDecay);
    if (this.shakeIntensity > 0) {
      this.shakePhase += delta;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - delta * 24);
      if (this.shakeIntensity > 0.05) {
        this.shakeOffset.x = Math.sin(this.shakePhase * 95) * this.shakeIntensity;
        this.shakeOffset.y = Math.cos(this.shakePhase * 117) * this.shakeIntensity * 0.8;
      } else {
        this.shakeIntensity = 0;
        this.shakeOffset.x = 0;
        this.shakeOffset.y = 0;
      }
    }
    if (this.banner) {
      this.banner.life -= delta;
      if (this.banner.life <= 0) {
        this.banner = null;
      }
    }
  }

  private updateStars(delta: number): void {
    for (const star of this.stars) {
      star.x -= (24 + star.depth * 76) * delta;
      if (star.x < -4) {
        star.x = WORLD_WIDTH + 4;
        star.y = Math.random() * this.worldHeight;
      }
    }
    for (const debris of this.backdropDebris) {
      debris.x -= (7 + debris.depth * 28) * delta;
      debris.rotation += debris.spin * delta;
      if (debris.x < -debris.size * 2) {
        debris.x = WORLD_WIDTH + debris.size * 2;
        debris.y = Math.random() * this.worldHeight;
      }
    }
  }

  private updatePlayer(player: Player, delta: number): void {
    const movement = this.input.movement;
    const desiredX = movement.x * player.ship.speed;
    const desiredY = movement.y * player.ship.speed;
    const responsiveness = 1 - Math.exp(-delta * 11);
    player.velocity.x += (desiredX - player.velocity.x) * responsiveness;
    player.velocity.y += (desiredY - player.velocity.y) * responsiveness;
    player.position.x += player.velocity.x * delta;
    player.position.y += player.velocity.y * delta;
    player.position.x += (110 - player.position.x) * Math.min(1, delta * 0.42);
    player.position.x = clamp(player.position.x, 35, WORLD_WIDTH * 0.62);
    player.position.y = clamp(player.position.y, 35, this.worldHeight - 35);
    player.angle = Math.atan2(
      this.input.aim.y - player.position.y,
      this.input.aim.x - player.position.x,
    );
    this.clampPlayerToWorld(player);
    player.angle = Math.atan2(
      this.input.aim.y - player.position.y,
      this.input.aim.x - player.position.x,
    );
    player.invulnerable = Math.max(0, player.invulnerable - delta);
    player.baseCooldown = advanceCooldown(player.baseCooldown, delta);
    this.updateEngineTrail(player, delta);

    for (const weapon of player.weapons) {
      const definition = WEAPONS[weapon.id];
      weapon.feedback = advanceWeaponFeedback(
        weapon.feedback,
        delta,
        definition.recoilDistance,
      );
      weapon.motionPhase = advanceMountMotion(
        weapon.motionPhase,
        definition.movement,
        delta * (1 + weapon.feedback.activity * 0.16),
      );
      weapon.cooldown = advanceCooldown(weapon.cooldown, delta);
      weapon.contactCooldown = Math.max(0, weapon.contactCooldown - delta);
      weapon.hitFlash = Math.max(0, weapon.hitFlash - delta * 5);
    }

    this.syncMountTransforms(player);

    if (!this.input.firing) {
      return;
    }

    if (usesFallbackCannon(player.weapons.length) && player.baseCooldown <= 0) {
      player.baseCooldown += BASE_FIRE_COOLDOWN;
      this.createPlayerProjectile(player.angle, 0, 7, 880, "#d8fbff");
      this.audio.playWeaponShot("fallback");
    }

    for (const weapon of player.weapons) {
      const hasAmmunition =
        weapon.id === "laser"
          ? weapon.burstShots > 0 || weapon.ammo !== 0
          : weapon.id === "pulse"
            ? (weapon.clipAmmo ?? 0) > 0 || weapon.ammo !== 0
            : weapon.ammo !== 0;
      if (weapon.cooldown <= 0 && hasAmmunition) {
        this.fireWeapon(weapon, player.angle);
      }
    }
  }

  private syncMountTransforms(player: Player): void {
    const cosine = Math.cos(player.angle);
    const sine = Math.sin(player.angle);
    for (const mount of player.weapons) {
      const offset = player.ship.mounts[mount.id];
      if (!offset) {
        mount.worldPosition.x = player.position.x;
        mount.worldPosition.y = player.position.y;
      } else {
        const animatedOffset = animatedMountOffset(
          offset,
          WEAPONS[mount.id].movement,
          mount.motionPhase,
        );
        mount.worldPosition.x =
          player.position.x + animatedOffset.x * cosine - animatedOffset.y * sine;
        mount.worldPosition.y =
          player.position.y + animatedOffset.x * sine + animatedOffset.y * cosine;
      }
      mount.facingAngle =
        mount.id === "drone"
          ? this.droneTargetAngle(mount.worldPosition, player.angle)
          : player.angle;
    }
  }

  private updateEngineTrail(player: Player, delta: number): void {
    this.engineParticleCooldown -= delta;
    const thrust = clamp(player.velocity.length / player.ship.speed, 0, 1);
    const interval = 0.075 - thrust * 0.035;
    while (this.engineParticleCooldown <= 0) {
      this.engineParticleCooldown += interval;
      const position = this.playerOffsetPosition(player, {
        x: player.tailX - 4,
        y: (Math.random() - 0.5) * 5,
      });
      const exhaustSpeed = 55 + thrust * 125 + Math.random() * 35;
      const angle = player.angle + Math.PI + (Math.random() - 0.5) * 0.22;
      const velocity = new Vector(
        Math.cos(angle) * exhaustSpeed + player.velocity.x * 0.12,
        Math.sin(angle) * exhaustSpeed + player.velocity.y * 0.12,
      );
      const life = 0.2 + Math.random() * 0.22;
      this.addParticle({
        position,
        velocity,
        life,
        maxLife: life,
        color: Math.random() < 0.35 ? "#d8fbff" : "#70f0b1",
        kind: Math.random() < 0.72 ? "spark" : "glow",
        size: 1 + thrust * 1.2,
        growth: -0.8,
        drag: 0.3,
        rotation: player.angle + Math.PI,
        spin: 0,
      });
    }
  }

  private updateSpawning(delta: number): void {
    this.spawnCooldown -= delta;
    let bossActive = this.hasActiveBoss();
    const bossWave = this.wave >= 5 && this.wave % 5 === 0;
    const scheduled = this.scheduledFormations[0];
    if (scheduled && scheduled.at <= this.elapsed) {
      const projectedThreat = this.activeThreat + formationThreat(scheduled.id);
      if (!bossWave && !bossActive && projectedThreat <= threatLimit(this.wave) * 1.25) {
        this.scheduledFormations.shift();
        this.spawnFormation(scheduled.id, scheduled.preferredTop);
      } else {
        scheduled.at = this.elapsed + 0.75;
      }
    }

    if (bossWave && this.lastBossWave !== this.wave) {
      if (this.activeThreat > bossArrivalThreatLimit(this.wave)) {
        this.spawnCooldown = Math.max(this.spawnCooldown, 0.55);
        return;
      }
      this.lastBossWave = this.wave;
      this.spawnEnemy("boss");
      this.spawnCooldown = 3.5;
      return;
    }

    if (this.spawnCooldown > 0) {
      return;
    }

    bossActive = this.hasActiveBoss();
    if (this.activeThreat >= threatLimit(this.wave)) {
      this.spawnCooldown = 0.4;
      return;
    }

    const interval = randomSpawnInterval(this.wave, bossActive);
    this.spawnCooldown += interval * (0.78 + Math.random() * 0.5);
    const choice = chooseSpawn(this.wave, Math.random(), bossActive);
    if (choice === "centipede") {
      this.spawnCentipede();
    } else {
      this.spawnEnemy(choice);
    }
  }

  private hasActiveBoss(): boolean {
    for (const enemy of this.enemies) {
      if (enemy.kind === "boss") {
        return true;
      }
    }
    return false;
  }

  private spawnFormation(id: FormationId, preferredTop: number): void {
    const definition = FORMATIONS[id];
    const top = formationTop(definition, preferredTop, this.worldHeight);
    for (const placement of definition.placements) {
      this.spawnEnemy(placement.kind, {
        y: top + placement.y,
        xOffset: placement.x,
        speed: definition.speed,
        inFormation: true,
      });
    }
    this.spawnCooldown = Math.max(this.spawnCooldown, 2.1);
  }

  private spawnCentipede(): void {
    const y = this.openSpawnY(ENEMIES.curve.radius);
    const length = centipedeLength(Math.random);
    for (let segment = 0; segment < length; segment += 1) {
      this.spawnEnemy("curve", {
        y,
        xOffset: segment * 26,
        speed: ENEMIES.curve.speed,
        pathOffset: y,
        inFormation: true,
      });
    }
  }

  private spawnEnemy(kind: EnemyKind, options: SpawnEnemyOptions = {}): void {
    const definition = ENEMIES[kind];
    const y = options.y ?? this.openSpawnY(definition.radius);
    const healthScale = 1 + (this.wave - 1) * 0.12;
    const health =
      kind === "boss" ? definition.health + this.wave * 105 : definition.health * healthScale;
    this.enemies.push({
      id: this.nextEnemyId++,
      kind,
      position: new Vector(
        options.xOffset === undefined
          ? WORLD_WIDTH + definition.radius + 10
          : WORLD_WIDTH + 30 + options.xOffset,
        kind === "boss" ? this.worldHeight / 2 : y,
      ),
      velocity: new Vector(-(options.speed ?? definition.speed), 0),
      radius: definition.radius,
      health,
      maxHealth: health,
      reward: Math.round(
        (kind === "boss" ? definition.reward + this.wave * 40 : definition.reward) *
          (1 + this.wave * 0.035),
      ),
      contactDamage: definition.contactDamage,
      age: 0,
      phase: Math.random() * Math.PI * 2,
      inFormation: options.inFormation ?? false,
      pathOffset: options.pathOffset ?? y,
      shootCooldown: kind === "boss" ? 0.15 + Math.random() * 0.25 : Number.POSITIVE_INFINITY,
      hitFlash: 0,
    });
  }

  private updateEnemies(player: Player, delta: number): void {
    const playerRadius = this.playerCollisionRadius(player);
    for (let index = this.enemies.length - 1; index >= 0; index -= 1) {
      const enemy = this.enemies[index];
      if (!enemy) {
        continue;
      }
      enemy.age += delta;
      enemy.hitFlash = Math.max(0, enemy.hitFlash - delta * 5);
      enemy.shootCooldown -= delta;

      if (enemy.kind === "scout" && !enemy.inFormation) {
        enemy.position.y += Math.sin(enemy.age * 3.4 + enemy.phase) * 34 * delta;
      } else if (enemy.kind === "eagle") {
        const speed = enemy.velocity.length;
        const dx = player.position.x - enemy.position.x;
        const dy = player.position.y - enemy.position.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0 && speed > 0) {
          const blend = (speed * delta * 1.15) / dist;
          enemy.velocity.x += dx * blend;
          enemy.velocity.y += dy * blend;
          const nextLength = Math.hypot(enemy.velocity.x, enemy.velocity.y);
          if (nextLength > 0) {
            const rescale = speed / nextLength;
            enemy.velocity.x *= rescale;
            enemy.velocity.y *= rescale;
          }
        }
      } else if (enemy.kind === "zipper") {
        enemy.velocity.scale(Math.pow(1.01, delta * 20)).limit(650);
      } else if (enemy.kind === "wall") {
        const speed = enemy.velocity.length;
        const desiredY = Math.sign(player.position.y - enemy.position.y) * 0.7;
        const desiredLen = Math.hypot(-1, desiredY);
        const blend = (speed * delta * 0.8) / desiredLen;
        enemy.velocity.x += -1 * blend;
        enemy.velocity.y += desiredY * blend;
        const nextLength = Math.hypot(enemy.velocity.x, enemy.velocity.y);
        if (nextLength > 0) {
          const rescale = speed / nextLength;
          enemy.velocity.x *= rescale;
          enemy.velocity.y *= rescale;
        }
      } else if (enemy.kind === "boss") {
        if (enemy.position.x < WORLD_WIDTH * 0.5) {
          enemy.velocity.x = ENEMIES.boss.speed;
        } else if (enemy.position.x > WORLD_WIDTH * 0.75) {
          enemy.velocity.x = -ENEMIES.boss.speed;
        }
      }

      enemy.position.x += enemy.velocity.x * delta;
      enemy.position.y += enemy.velocity.y * delta;
      if (enemy.kind === "curve") {
        const amplitude = (this.worldHeight - 30) / 2;
        enemy.position.y =
          15 +
          amplitude +
          Math.cos(((enemy.pathOffset + enemy.position.x) / WORLD_WIDTH) * Math.PI * 2) *
            amplitude;
      } else if (enemy.kind === "boss") {
        enemy.position.y = this.worldHeight / 2;
      }
      enemy.position.y = clamp(enemy.position.y, enemy.radius, this.worldHeight - enemy.radius);

      if (enemy.shootCooldown <= 0 && enemy.kind === "boss") {
        this.enemyFire(enemy, player);
      }

      let blockingMount: WeaponMount | undefined;
      let blockingDistanceSq = Number.POSITIVE_INFINITY;
      for (const mount of player.weapons) {
        const definition = WEAPONS[mount.id];
        const position = mount.worldPosition;
        if (!this.enemyOverlapsCircle(enemy, position, definition.collisionRadius)) {
          continue;
        }
        const dx = position.x - enemy.position.x;
        const dy = position.y - enemy.position.y;
        const distanceSq = dx * dx + dy * dy;
        if (distanceSq < blockingDistanceSq) {
          blockingDistanceSq = distanceSq;
          blockingMount = mount;
        }
      }
      if (blockingMount) {
        if (blockingMount.contactCooldown <= 0) {
          blockingMount.contactCooldown = 0.22;
          if (blockingMount.id === "shell" || blockingMount.id === "shell2") {
            const absorbed = Math.min(enemy.health, blockingMount.health);
            this.damageWeapon(blockingMount, absorbed);
            enemy.health -= absorbed;
          } else {
            const definition = WEAPONS[blockingMount.id];
            this.damageWeapon(
              blockingMount,
              enemy.contactDamage * (definition.contactDamageTakenScale ?? 0.48),
            );
            enemy.health -= definition.contactDamage ?? 16;
          }
        }
        enemy.velocity.x = Math.max(150, Math.abs(enemy.velocity.x) * 0.7);
        enemy.position.x += 4;
        if (enemy.health <= 0) {
          this.destroyEnemy(index, enemy);
          continue;
        }
      } else if (this.enemyOverlapsCircle(enemy, player.position, playerRadius)) {
        this.damagePlayer(enemy.contactDamage);
        enemy.health -= 65;
        enemy.velocity.x += 180;
        if (enemy.health <= 0) {
          this.destroyEnemy(index, enemy);
        }
        if (this.state !== "playing") {
          break;
        }
        if (enemy.health <= 0) {
          continue;
        }
      }

      if (
        enemy.position.x < -enemy.radius * 2 ||
        (enemy.kind !== "boss" &&
          enemy.velocity.x > 0 &&
          enemy.position.x > WORLD_WIDTH + enemy.radius * 2 + 80)
      ) {
        this.enemies.splice(index, 1);
      }
    }
  }

  private get activeThreat(): number {
    let total = 0;
    for (const enemy of this.enemies) {
      total += enemyThreat(enemy.kind);
    }
    return total;
  }

  private openSpawnY(radius: number): number {
    const minimum = radius + 18;
    const maximum = this.worldHeight - radius - 18;
    const occupied = this.occupiedLaneBuffer;
    occupied.length = 0;
    const thresholdX = WORLD_WIDTH * 0.55;
    for (const enemy of this.enemies) {
      if (enemy.position.x > thresholdX) {
        occupied.push(enemy.position.y);
      }
    }
    return chooseOpenLaneY(minimum, maximum, occupied, Math.random);
  }

  private enemyFire(enemy: Enemy, player: Player): void {
    enemy.shootCooldown += 0.18 + Math.random() * 0.22;
    const angle = Math.atan2(
      player.position.y - enemy.position.y,
      player.position.x - enemy.position.x,
    );
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const offset = enemy.radius * 0.8;
    this.projectiles.push({
      position: new Vector(enemy.position.x + cosine * offset, enemy.position.y + sine * offset),
      velocity: new Vector(cosine * 390, sine * 390),
      radius: 5,
      damage: 13,
      life: 5,
      color: "#ffbf66",
      friendly: false,
      pierce: 0,
      hitEnemies: null,
      turnTarget: null,
      beamLength: 0,
      penetration: null,
      blastRadius: 0,
    });
  }

  private updateProjectiles(player: Player, delta: number): void {
    const playerRadius = this.playerCollisionRadius(player);
    const prevPoint = this.prevPoint;
    const nextPoint = this.nextPoint;

    for (
      let projectileIndex = this.projectiles.length - 1;
      projectileIndex >= 0;
      projectileIndex -= 1
    ) {
      const projectile = this.projectiles[projectileIndex];
      if (!projectile) {
        continue;
      }

      if (projectile.turnTarget !== null) {
        const currentAngle = Math.atan2(projectile.velocity.y, projectile.velocity.x);
        const speed = Math.hypot(projectile.velocity.x, projectile.velocity.y);
        const angleDelta = projectile.turnTarget - currentAngle;
        const difference = Math.atan2(Math.sin(angleDelta), Math.cos(angleDelta));
        const nextAngle = currentAngle + difference * Math.min(1, delta * 2.8);
        projectile.velocity.x = Math.cos(nextAngle) * speed;
        projectile.velocity.y = Math.sin(nextAngle) * speed;
      }

      const prevX = projectile.position.x;
      const prevY = projectile.position.y;
      const nextX = prevX + projectile.velocity.x * delta;
      const nextY = prevY + projectile.velocity.y * delta;
      prevPoint.x = prevX;
      prevPoint.y = prevY;
      nextPoint.x = nextX;
      nextPoint.y = nextY;
      projectile.position.x = nextX;
      projectile.position.y = nextY;
      projectile.life -= delta;

      let removeProjectile =
        projectile.life <= 0 ||
        nextX < -50 ||
        nextX > WORLD_WIDTH + 50 ||
        nextY < -50 ||
        nextY > this.worldHeight + 50;

      if (projectile.friendly) {
        if (this.resolveFriendlyProjectileHits(projectile, prevX, prevY, nextX, nextY)) {
          removeProjectile = true;
        }
      } else if (
        this.resolveEnemyProjectileHit(player, playerRadius, projectile, prevX, prevY, nextX, nextY)
      ) {
        removeProjectile = true;
      }

      if (removeProjectile) {
        swapRemove(this.projectiles, projectileIndex);
      }
      if (this.state !== "playing") {
        break;
      }
    }
  }

  private enemyOverlapsAabb(
    enemy: Enemy,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): boolean {
    const collision = ENEMIES[enemy.kind].collision;
    if (collision.type === "box") {
      return (
        enemy.position.x + collision.halfWidth >= minX &&
        enemy.position.x - collision.halfWidth <= maxX &&
        enemy.position.y + collision.halfHeight >= minY &&
        enemy.position.y - collision.halfHeight <= maxY
      );
    }
    return (
      enemy.position.x + collision.radius >= minX &&
      enemy.position.x - collision.radius <= maxX &&
      enemy.position.y + collision.radius >= minY &&
      enemy.position.y - collision.radius <= maxY
    );
  }

  private resolveFriendlyProjectileHits(
    projectile: Projectile,
    prevX: number,
    prevY: number,
    nextX: number,
    nextY: number,
  ): boolean {
    const radius = projectile.radius;
    const segMinX = (prevX < nextX ? prevX : nextX) - radius;
    const segMaxX = (prevX > nextX ? prevX : nextX) + radius;
    const segMinY = (prevY < nextY ? prevY : nextY) - radius;
    const segMaxY = (prevY > nextY ? prevY : nextY) + radius;
    const hitEnemies = projectile.hitEnemies;
    const prevPoint = this.prevPoint;
    const nextPoint = this.nextPoint;

    if (projectile.pierce <= 0 && projectile.penetration === null) {
      let closestEnemy: Enemy | null = null;
      let closestEnemyIndex = -1;
      let closestImpact: SegmentHit | null = null;

      for (let enemyIndex = 0; enemyIndex < this.enemies.length; enemyIndex += 1) {
        const enemy = this.enemies[enemyIndex];
        if (
          !enemy ||
          (hitEnemies !== null && hitEnemies.has(enemy.id)) ||
          !this.enemyOverlapsAabb(enemy, segMinX, segMaxX, segMinY, segMaxY)
        ) {
          continue;
        }
        const impact = this.enemyProjectileImpact(enemy, prevPoint, nextPoint, radius);
        if (impact !== null && (closestImpact === null || impact.fraction < closestImpact.fraction)) {
          closestEnemy = enemy;
          closestEnemyIndex = enemyIndex;
          closestImpact = impact;
        }
      }

      if (!closestEnemy || !closestImpact) {
        return false;
      }
      closestEnemy.health -= projectile.damage;
      closestEnemy.hitFlash = 1;
      projectile.position.x = prevX + (nextX - prevX) * closestImpact.fraction;
      projectile.position.y = prevY + (nextY - prevY) * closestImpact.fraction;
      this.createImpact(projectile.position, projectile.color, closestImpact.normal, 4);
      if (closestEnemy.health <= 0) {
        this.destroyEnemy(closestEnemyIndex, closestEnemy, projectile.velocity);
      } else {
        this.audio.playEnemyHit();
      }
      if (projectile.blastRadius > 0) {
        this.detonateFlak(projectile, closestEnemy.id);
      }
      return true;
    }

    const collisionBuffer = this.collisionBuffer;
    collisionBuffer.length = 0;
    for (let enemyIndex = 0; enemyIndex < this.enemies.length; enemyIndex += 1) {
      const enemy = this.enemies[enemyIndex];
      if (
        !enemy ||
        (hitEnemies !== null && hitEnemies.has(enemy.id)) ||
        !this.enemyOverlapsAabb(enemy, segMinX, segMaxX, segMinY, segMaxY)
      ) {
        continue;
      }
      const impact = this.enemyProjectileImpact(enemy, prevPoint, nextPoint, radius);
      if (impact !== null) {
        collisionBuffer.push({ enemy, impact });
      }
    }
    if (collisionBuffer.length > 1) {
      collisionBuffer.sort((left, right) => left.impact.fraction - right.impact.fraction);
    }

    let removeProjectile = false;
    for (let hitIndex = 0; hitIndex < collisionBuffer.length; hitIndex += 1) {
      const collision = collisionBuffer[hitIndex];
      if (!collision) {
        continue;
      }
      const { enemy, impact } = collision;
      const enemyIndex = this.enemies.indexOf(enemy);
      if (enemyIndex < 0) {
        continue;
      }
      if (projectile.hitEnemies === null) {
        projectile.hitEnemies = new Set([enemy.id]);
      } else {
        projectile.hitEnemies.add(enemy.id);
      }
      const laserImpact =
        projectile.penetration === null
          ? null
          : resolveLaserImpact(projectile.penetration, ENEMIES[enemy.kind].resistance);
      enemy.health -= laserImpact?.reflects ? projectile.damage / 3 : projectile.damage;
      enemy.hitFlash = 1;
      projectile.position.x = prevX + (nextX - prevX) * impact.fraction;
      projectile.position.y = prevY + (nextY - prevY) * impact.fraction;
      this.createImpact(
        projectile.position,
        projectile.color,
        impact.normal,
        laserImpact?.reflects ? 8 : 4,
      );
      if (enemy.health <= 0) {
        this.destroyEnemy(enemyIndex, enemy, projectile.velocity);
      } else if (!laserImpact?.reflects) {
        this.audio.playEnemyHit();
      }
      if (laserImpact?.reflects) {
        this.audio.playLaserReflect();
        projectile.penetration = laserImpact.remainingPenetration;
        projectile.friendly = false;
        projectile.velocity = reflectVector(projectile.velocity, impact.normal);
        const speed = projectile.velocity.length;
        if (speed > 0) {
          projectile.position.x += (projectile.velocity.x / speed) * 1.5;
          projectile.position.y += (projectile.velocity.y / speed) * 1.5;
        }
        projectile.turnTarget = null;
        break;
      }
      if (laserImpact) {
        projectile.penetration = laserImpact.remainingPenetration;
        if (projectile.penetration < 1) {
          removeProjectile = true;
          break;
        }
        continue;
      }
      if (projectile.blastRadius > 0) {
        this.detonateFlak(projectile, enemy.id);
        removeProjectile = true;
        break;
      }
      if (projectile.pierce <= 0) {
        removeProjectile = true;
        break;
      }
      projectile.pierce -= 1;
    }

    if (!removeProjectile && projectile.friendly) {
      projectile.position.x = nextX;
      projectile.position.y = nextY;
    }
    return removeProjectile;
  }

  private resolveEnemyProjectileHit(
    player: Player,
    playerRadius: number,
    projectile: Projectile,
    prevX: number,
    prevY: number,
    nextX: number,
    nextY: number,
  ): boolean {
    let blockingMount: WeaponMount | null = null;
    let closestFraction = Number.POSITIVE_INFINITY;
    for (const mount of player.weapons) {
      const definition = WEAPONS[mount.id];
      const fraction = segmentCircleHitFraction(
        this.prevPoint,
        this.nextPoint,
        mount.worldPosition,
        projectile.radius + definition.collisionRadius,
      );
      if (fraction !== null && fraction < closestFraction) {
        closestFraction = fraction;
        blockingMount = mount;
      }
    }
    const hullFraction = segmentCircleHitFraction(
      this.prevPoint,
      this.nextPoint,
      player.position,
      projectile.radius + playerRadius,
    );
    const hitHull = hullFraction !== null && hullFraction < closestFraction;
    const impactFraction = hitHull ? hullFraction : closestFraction;
    if (impactFraction === null || !Number.isFinite(impactFraction)) {
      return false;
    }
    projectile.position.x = prevX + (nextX - prevX) * impactFraction;
    projectile.position.y = prevY + (nextY - prevY) * impactFraction;
    const impactDirection = { x: -projectile.velocity.x, y: -projectile.velocity.y };

    if (hitHull) {
      this.createImpact(projectile.position, projectile.color, impactDirection, 6);
      this.damagePlayer(projectile.damage);
      return true;
    }
    if (blockingMount) {
      this.createImpact(projectile.position, projectile.color, impactDirection, 5);
      this.damageWeapon(blockingMount, projectile.damage);
      return true;
    }
    return false;
  }

  private updateParticles(delta: number): void {
    for (let index = this.particles.length - 1; index >= 0; index -= 1) {
      const particle = this.particles[index];
      if (!particle) {
        continue;
      }
      if (!advanceEffectParticle(particle, delta)) {
        swapRemove(this.particles, index);
      }
    }
  }

  private updateWireFragments(delta: number): void {
    for (let index = this.wireFragments.length - 1; index >= 0; index -= 1) {
      const fragment = this.wireFragments[index];
      if (!fragment) {
        continue;
      }
      if (!advanceWireFragment(fragment, delta)) {
        swapRemove(this.wireFragments, index);
      }
    }
  }

  private fireWeapon(mount: WeaponMount, playerAngle: number): void {
    const definition = WEAPONS[mount.id];
    const cooldown = weaponCooldown(definition, mount.level);
    const damage = weaponDamage(definition, mount.level);
    const mountFacingAngle = mount.facingAngle;
    const origin = this.weaponMuzzlePosition(mount);
    let shotFired = false;
    const fire = (
      angle: number,
      offset = 0,
      radius = 3.5,
      pierce = 0,
      turnTarget: number | null = null,
      beamLength = 0,
      penetration: number | null = null,
      blastRadius = 0,
      life = 2.4,
    ): void => {
      shotFired = true;
      this.createPlayerProjectile(
        angle,
        offset,
        damage,
        definition.projectileSpeed,
        definition.color,
        radius,
        pierce,
        origin,
        turnTarget,
        beamLength,
        penetration,
        blastRadius,
        life,
      );
      const angleDiff = angle - mountFacingAngle;
      const muzzleAngle = Math.atan2(Math.sin(angleDiff), Math.cos(angleDiff));
      mount.feedback = triggerWeaponFeedback(mount.feedback, muzzleAngle);
      this.createMuzzleEffect(
        origin,
        definition.color,
        angle,
        definition.recoilDistance,
        mount.id,
      );
    };

    switch (mount.id) {
      case "rapid":
        fire(playerAngle - 0.018);
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "rapid2":
        fire(playerAngle + 0.018);
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "fan":
        fire(playerAngle + Math.sin(mount.phase) * 0.68);
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "pulse": {
        if ((mount.clipAmmo ?? 0) <= 0) {
          if ((mount.ammo ?? 0) > 0) {
            mount.ammo = Math.max(0, (mount.ammo ?? 0) - 1);
            mount.clipAmmo = pulseClipSize(mount.level);
            mount.cooldown += pulseReloadTime(mount.level);
          }
          break;
        }
        mount.clipAmmo = Math.max(0, (mount.clipAmmo ?? 0) - 1);
        fire(playerAngle, 0, 8, 1);
        mount.cooldown += cooldown;
        break;
      }
      case "spray": {
        const barrelCount = 5 + mount.level * 2;
        const barrel = Math.floor(mount.phase) % barrelCount;
        const arc = barrelCount === 1 ? 0 : barrel / (barrelCount - 1) - 0.5;
        fire(playerAngle + arc * SPRAY_ARC_RADIANS, 0, 3.5, 0, playerAngle);
        mount.phase += 1;
        mount.cooldown += cooldown;
        break;
      }
      case "laser": {
        if (mount.burstShots <= 0) {
          if ((mount.ammo ?? 0) <= 0) {
            break;
          }
          mount.ammo = Math.max(0, (mount.ammo ?? 0) - 1);
          mount.burstShots = 30;
        }
        mount.burstShots -= 1;
        fire(playerAngle, 0, 2.5, 0, null, 115, 2 + (mount.level - 1) * 22);
        mount.cooldown += cooldown;
        break;
      }
      case "orbit":
        fire(playerAngle + Math.sin(mount.phase * 1.7) * 0.3, Math.sin(mount.phase) * 4);
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "drone": {
        const targetAngle = this.droneTargetAngle(origin, playerAngle);
        fire(targetAngle + Math.sin(mount.phase) * 0.025);
        mount.cooldown += cooldown;
        mount.phase += 0.7;
        break;
      }
      case "blade":
        fire(playerAngle, 0, 7, 1, null, 24, null, 0, 0.58);
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "rail":
        fire(playerAngle, 0, 4, railPierce(mount.level));
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "flak":
        fire(playerAngle, 0, 6, 0, null, 0, null, flakBlastRadius(mount.level));
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      case "shell":
      case "shell2": {
        for (const angle of shellAngles(mount.id, mount.level)) {
          fire(playerAngle + angle, 0, 5);
        }
        mount.cooldown += cooldown;
        mount.phase += 0.43;
        break;
      }
    }
    if (shotFired) {
      this.audio.playWeaponShot(mount.id);
    }
  }

  private createPlayerProjectile(
    angle: number,
    perpendicularOffset: number,
    damage: number,
    speed: number,
    color: string,
    radius = 3.5,
    pierce = 0,
    origin?: Point,
    turnTarget: number | null = null,
    beamLength = 0,
    penetration: number | null = null,
    blastRadius = 0,
    life = 2.4,
  ): void {
    const player = this.player;
    if (!player) {
      return;
    }
    const base = origin ?? player.position;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const forward = origin ? 4 : 26;
    const x = base.x + cosine * forward - sine * perpendicularOffset;
    const y = base.y + sine * forward + cosine * perpendicularOffset;
    this.projectiles.push({
      position: new Vector(x, y),
      velocity: new Vector(cosine * speed, sine * speed),
      radius,
      damage,
      life,
      color,
      friendly: true,
      pierce,
      hitEnemies: pierce > 0 || penetration !== null ? new Set() : null,
      turnTarget,
      beamLength,
      penetration,
      blastRadius,
    });
  }

  private detonateFlak(projectile: Projectile, primaryEnemyId: number): void {
    this.audio.playFlakDetonate();
    this.addScreenShake(2.4);
    this.createBurst(projectile.position, projectile.color, 18);
    const blastRadius = projectile.blastRadius;
    for (let index = this.enemies.length - 1; index >= 0; index -= 1) {
      const enemy = this.enemies[index];
      if (!enemy || enemy.id === primaryEnemyId) {
        continue;
      }
      const dx = enemy.position.x - projectile.position.x;
      const dy = enemy.position.y - projectile.position.y;
      const maxRange = blastRadius + enemy.radius;
      if (dx * dx + dy * dy >= maxRange * maxRange) {
        continue;
      }
      const surfaceDistance = Math.max(0, Math.hypot(dx, dy) - enemy.radius);
      const damage = flakSplashDamage(projectile.damage, blastRadius, surfaceDistance);
      if (damage <= 0) {
        continue;
      }
      enemy.health -= damage;
      enemy.hitFlash = 1;
      if (enemy.health <= 0) {
        this.destroyEnemy(
          index,
          enemy,
          Vector.between(projectile.position, enemy.position).normalize().scale(420),
        );
      }
    }
  }

  private weaponMuzzlePosition(mount: WeaponMount): Vector {
    const definition = WEAPONS[mount.id];
    const cosine = Math.cos(mount.facingAngle);
    const sine = Math.sin(mount.facingAngle);
    return new Vector(
      mount.worldPosition.x +
        definition.muzzleOffset.x * cosine -
        definition.muzzleOffset.y * sine,
      mount.worldPosition.y +
        definition.muzzleOffset.x * sine +
        definition.muzzleOffset.y * cosine,
    );
  }

  private playerOffsetPosition(player: Player, offset: Point): Vector {
    return transformLocalPoint(player.position, player.angle, offset);
  }

  private droneTargetAngle(origin: Point, fallbackAngle: number): number {
    let closestDistanceSq = 720 * 720;
    let targetAngle = fallbackAngle;
    for (const enemy of this.enemies) {
      const dx = enemy.position.x - origin.x;
      const dy = enemy.position.y - origin.y;
      const distSq = dx * dx + dy * dy;
      if (distSq >= closestDistanceSq) {
        continue;
      }
      const candidateAngle = Math.atan2(dy, dx);
      const angleDiff = candidateAngle - fallbackAngle;
      const angleDifference = Math.abs(Math.atan2(Math.sin(angleDiff), Math.cos(angleDiff)));
      if (angleDifference < 1.2) {
        closestDistanceSq = distSq;
        targetAngle = candidateAngle;
      }
    }
    return targetAngle;
  }

  private clampPlayerToWorld(player: Player): void {
    const padding = 8;
    let minimumX = Number.POSITIVE_INFINITY;
    let maximumX = Number.NEGATIVE_INFINITY;
    let minimumY = Number.POSITIVE_INFINITY;
    let maximumY = Number.NEGATIVE_INFINITY;
    const cosine = Math.cos(player.angle);
    const sine = Math.sin(player.angle);
    const includeRotated = (x: number, y: number): void => {
      const rx = x * cosine - y * sine;
      const ry = x * sine + y * cosine;
      if (rx < minimumX) minimumX = rx;
      if (rx > maximumX) maximumX = rx;
      if (ry < minimumY) minimumY = ry;
      if (ry > maximumY) maximumY = ry;
    };

    for (const point of player.ship.shape) {
      includeRotated(point.x, point.y);
    }
    for (const mount of player.weapons) {
      const offset = player.ship.mounts[mount.id];
      if (offset) {
        const definition = WEAPONS[mount.id];
        const bounds = mountMotionBounds(
          offset,
          definition.movement,
          definition.collisionRadius,
        );
        includeRotated(bounds.minimum.x, bounds.minimum.y);
        includeRotated(bounds.minimum.x, bounds.maximum.y);
        includeRotated(bounds.maximum.x, bounds.maximum.y);
        includeRotated(bounds.maximum.x, bounds.minimum.y);
      }
    }

    const leftBoundary = Math.max(35, padding - minimumX);
    const rightBoundary = Math.min(WORLD_WIDTH * 0.62, WORLD_WIDTH - padding - maximumX);
    player.position.x = clamp(player.position.x, leftBoundary, rightBoundary);
    player.position.y = clamp(
      player.position.y,
      Math.max(35, padding - minimumY),
      Math.min(this.worldHeight - 35, this.worldHeight - padding - maximumY),
    );
  }

  private destroyEnemy(index: number, enemy: Enemy, impulse?: Point): void {
    this.enemies.splice(index, 1);
    this.score += Math.round(enemy.maxHealth);
    this.credits += enemy.reward;
    const isBoss = enemy.kind === "boss";
    this.audio.playEnemyDestroy(isBoss);
    if (isBoss) {
      this.addScreenShake(7.5);
      this.showBanner(
        "BOSS DESTROYED",
        `+${enemy.reward.toLocaleString()} CR`,
        "#70f0b1",
        2.2,
      );
    }
    this.explodeEnemy(enemy, impulse);
  }

  private explodeEnemy(enemy: Enemy, impulse?: Point): void {
    const definition = ENEMIES[enemy.kind];
    const color = definition.color;
    this.explodeWireframe(
      enemy.position,
      enemy.kind === "eagle" ? enemy.velocity.angle : Math.PI,
      definition.shape,
      definition.details,
      color,
      enemy.velocity,
      impulse,
      enemy.kind === "boss" ? 185 : 135,
      enemy.kind === "boss" ? 1.65 : 1.18,
      enemy.kind === "boss" ? 2.5 : 1.5,
    );
    if (enemy.kind === "boss") {
      const ring = Array.from({ length: 18 }, (_, index) => {
        const angle = (index / 18) * Math.PI * 2;
        return {
          x: Math.cos(angle) * enemy.radius * 0.55,
          y: Math.sin(angle) * enemy.radius * 0.55,
        };
      });
      this.explodeWireframe(
        enemy.position,
        Math.PI - enemy.age * 0.7,
        ring,
        [],
        color,
        enemy.velocity,
        impulse,
        210,
        1.75,
        2,
      );
    }
    this.createBurst(
      enemy.position,
      enemy.kind === "boss" ? "#ffc766" : "#ff5c75",
      enemy.kind === "boss" ? 55 : 14,
    );
  }

  private damagePlayer(damage: number): void {
    const player = this.player;
    if (!player || player.invulnerable > 0) {
      return;
    }
    player.health = Math.max(0, player.health - damage);
    player.invulnerable = 0.58;
    this.screenFlash = 0.5;
    this.createBurst(player.position, "#3de3ff", 12);
    if (player.health <= 0) {
      this.beginPlayerDestruction(player);
    } else {
      this.addScreenShake(4.5);
      this.audio.playPlayerHit();
    }
  }

  private beginPlayerDestruction(player: Player): void {
    this.audio.playPlayerDestroy();
    this.addScreenShake(7);
    const impulse = player.velocity.clone();
    for (const mount of player.weapons) {
      const definition = WEAPONS[mount.id];
      this.explodeWireframe(
        mount.worldPosition,
        mount.facingAngle,
        definition.shape,
        definition.details,
        definition.color,
        player.velocity,
        impulse,
        165,
        1.55,
        1.7,
      );
      this.createBurst(mount.worldPosition, definition.color, 7);
    }
    this.explodeWireframe(
      player.position,
      player.angle,
      player.ship.shape,
      player.ship.details,
      "#3de3ff",
      player.velocity,
      impulse,
      185,
      1.75,
      2,
    );
    this.createBurst(player.position, "#3de3ff", 38);
    this.screenFlash = 1;
    this.destructionCountdown = DESTRUCTION_DURATION;
    this.pendingRespawn = this.credits >= RESPAWN_COST;
    this.showBanner(
      this.pendingRespawn ? "BACKUP FRAME DEPLOYING" : "SIGNAL LOST",
      this.pendingRespawn ? `−${RESPAWN_COST.toLocaleString()} CR` : null,
      this.pendingRespawn ? "#3de3ff" : "#ff5c75",
      DESTRUCTION_DURATION,
    );
    this.setState("destroyed");
  }

  private damageWeapon(mount: WeaponMount, damage: number): void {
    const player = this.player;
    if (!player) {
      return;
    }
    const position = mount.worldPosition;
    const definition = WEAPONS[mount.id];
    mount.health = Math.max(0, mount.health - damage);
    mount.hitFlash = 1;
    this.createBurst(position, definition.color, 5);
    if (mount.health <= 0) {
      this.audio.playMountDestroy();
      this.addScreenShake(4);
      const index = player.weapons.indexOf(mount);
      if (index >= 0) {
        player.weapons.splice(index, 1);
      }
      this.explodeWireframe(
        position,
        mount.facingAngle,
        definition.shape,
        definition.details,
        definition.color,
        player.velocity,
        undefined,
        145,
        1.25,
        1.7,
      );
      this.createBurst(position, "#f7fbff", 18);
    } else {
      this.audio.playMountHit();
    }
  }

  private playerCollisionRadius(player: Player): number {
    return player.ship.collisionRadius;
  }

  private enemyOverlapsCircle(enemy: Enemy, center: Point, radius: number): boolean {
    const collision = ENEMIES[enemy.kind].collision;
    if (collision.type === "box") {
      return rectangleCircleOverlap(
        enemy.position,
        collision.halfWidth,
        collision.halfHeight,
        center,
        radius,
      );
    }
    return circlesOverlap(enemy.position, collision.radius, center, radius);
  }

  private enemyProjectileImpact(
    enemy: Enemy,
    start: Point,
    end: Point,
    projectileRadius: number,
  ): SegmentHit | null {
    const collision = ENEMIES[enemy.kind].collision;
    if (collision.type === "box") {
      return segmentRectangleHit(
        start,
        end,
        enemy.position,
        collision.halfWidth + projectileRadius,
        collision.halfHeight + projectileRadius,
      );
    }
    return segmentCircleHit(start, end, enemy.position, projectileRadius + collision.radius);
  }

  private addParticle(particle: EffectParticle): void {
    if (this.particles.length < MAX_PARTICLES) {
      this.particles.push(particle);
      return;
    }
    this.particles[this.particleCursor] = particle;
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
  }

  private explodeWireframe(
    origin: Point,
    rotation: number,
    shape: readonly Point[],
    details: readonly WireframeSegment[],
    color: string,
    inheritedVelocity?: Point,
    impulse?: Point,
    outwardSpeed?: number,
    lifetime?: number,
    lineWidth?: number,
  ): void {
    const fragments = createWireExplosion({
      origin,
      rotation,
      shape,
      details,
      color,
      inheritedVelocity,
      impulse,
      outwardSpeed,
      lifetime,
      lineWidth,
    });
    for (const fragment of fragments) {
      if (this.wireFragments.length < MAX_WIRE_FRAGMENTS) {
        this.wireFragments.push(fragment);
      } else {
        this.wireFragments[this.wireFragmentCursor] = fragment;
        this.wireFragmentCursor = (this.wireFragmentCursor + 1) % MAX_WIRE_FRAGMENTS;
      }
    }
  }

  private createBurst(position: Point, color: string, count: number): void {
    for (let index = 0; index < count; index += 1) {
      const smoke = index % 5 === 0;
      const life = smoke ? 0.55 + Math.random() * 0.5 : 0.25 + Math.random() * 0.6;
      this.addParticle({
        position: new Vector(position.x, position.y),
        velocity: Vector.fromAngle(
          Math.random() * Math.PI * 2,
          smoke ? 18 + Math.random() * 55 : 45 + Math.random() * 210,
        ),
        life,
        maxLife: life,
        color,
        kind: smoke ? "smoke" : "spark",
        size: smoke ? 3 + Math.random() * 4 : 1 + Math.random() * 2.2,
        growth: smoke ? 9 + Math.random() * 12 : -0.6,
        drag: smoke ? 0.35 : 0.16,
        rotation: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 9,
      });
    }
    if (count >= 10) {
      const ringLife = 0.38 + Math.min(0.3, count / 160);
      this.addParticle({
        position: new Vector(position.x, position.y),
        velocity: new Vector(),
        life: ringLife,
        maxLife: ringLife,
        color,
        kind: "ring",
        size: 4,
        growth: 72 + count * 1.7,
        drag: 1,
        rotation: 0,
        spin: 0,
      });
      this.addParticle({
        position: new Vector(position.x, position.y),
        velocity: new Vector(),
        life: 0.18,
        maxLife: 0.18,
        color,
        kind: "glow",
        size: 8 + Math.min(28, count * 0.6),
        growth: 34,
        drag: 1,
        rotation: 0,
        spin: 0,
      });
    }
  }

  private createImpact(
    position: Point,
    color: string,
    direction: Point,
    count: number,
  ): void {
    const baseAngle = Math.atan2(direction.y, direction.x);
    for (let index = 0; index < count; index += 1) {
      const life = 0.16 + Math.random() * 0.24;
      const angle = baseAngle + (Math.random() - 0.5) * 1.25;
      this.addParticle({
        position: new Vector(position.x, position.y),
        velocity: Vector.fromAngle(angle, 110 + Math.random() * 210),
        life,
        maxLife: life,
        color: index === 0 ? "#ffffff" : color,
        kind: "spark",
        size: 1 + Math.random() * 1.5,
        growth: -0.8,
        drag: 0.12,
        rotation: angle,
        spin: 0,
      });
    }
  }

  private createMuzzleEffect(
    position: Point,
    color: string,
    angle: number,
    recoilDistance: number,
    weaponId: WeaponId,
  ): void {
    if (weaponId === "laser" || Math.random() > 0.82) {
      return;
    }
    const heavy = recoilDistance >= 7;
    const life = heavy ? 0.3 + Math.random() * 0.2 : 0.12 + Math.random() * 0.12;
    this.addParticle({
      position: new Vector(position.x, position.y),
      velocity: Vector.fromAngle(
        angle + Math.PI + (Math.random() - 0.5) * 0.65,
        18 + recoilDistance * 5 + Math.random() * 35,
      ),
      life,
      maxLife: life,
      color,
      kind: heavy ? "smoke" : "glow",
      size: heavy ? 2.5 + recoilDistance * 0.18 : 2,
      growth: heavy ? 8 : 2,
      drag: 0.28,
      rotation: angle + Math.PI,
      spin: (Math.random() - 0.5) * 2,
    });
  }

  private render(time: number): void {
    if (this.player) {
      if (this.state === "paused") {
        this.syncMountTransforms(this.player);
      } else {
        for (const mount of this.player.weapons) {
          if (mount.id === "drone") {
            mount.facingAngle = this.droneTargetAngle(
              mount.worldPosition,
              this.player.angle,
            );
          }
        }
      }
    }
    this.renderer.render({
      state: this.state,
      time,
      elapsed: this.elapsed,
      worldHeight: this.worldHeight,
      screenFlash: this.screenFlash,
      shakeOffset: this.shakeOffset,
      banner: this.banner,
      player: this.player,
      aim: this.input.aim,
      firing: this.input.firing,
      touchMove: this.input.touchMoveIndicator,
      stars: this.stars,
      nebulas: this.nebulas,
      backdropDebris: this.backdropDebris,
      projectiles: this.projectiles,
      enemies: this.enemies,
      particles: this.particles,
      wireFragments: this.wireFragments,
    });
  }

  private getSnapshot(): GameSnapshot {
    return {
      state: this.state,
      health: this.player?.health ?? 0,
      maxHealth: this.player?.ship.hull ?? 0,
      credits: this.credits,
      wave: this.wave,
      score: this.score,
      elapsed: this.elapsed,
      highScore: this.highScore,
      quickAction: this.input.quickAction,
      muted: this.audio.muted,
    };
  }

  private getShopItems(): readonly ShopItem[] {
    const player = this.player;
    if (!player) {
      return [];
    }
    return player.ship.armory.map((id, hotkeySlot) => {
      const definition = WEAPONS[id];
      const mount = player.weapons.find((weapon) => weapon.id === id);
      const level = mount?.level ?? null;
      const cost = mount ? weaponUpgradeCost(mount.level) : definition.price;
      const maxHealth = mount ? weaponMaxDurability(definition, mount.level) : null;
      const repairCost = mount
        ? calculateWeaponRepairCost(definition, mount.level, mount.health)
        : 0;
      const reloadCost =
        mount?.ammo !== null &&
        mount?.ammo !== undefined &&
        definition.ammoCapacity !== null
          ? (definition.ammoCapacity - mount.ammo) * definition.reloadPrice
          : 0;
      let disabledReason: string | null = null;
      if (!this.canManageLoadout) {
        disabledReason = "Flight unavailable";
      } else if (mount?.level === MAX_WEAPON_LEVEL) {
        disabledReason = "Max level";
      } else if (!mount && player.weapons.length >= MAX_WEAPONS) {
        disabledReason = "Slots full";
      }
      return {
        definition,
        level,
        hotkeySlot,
        cost,
        canAfford: disabledReason === null && this.credits >= cost,
        disabledReason,
        health: mount?.health ?? null,
        maxHealth,
        repairCost,
        canRepair: this.canManageLoadout && repairCost > 0 && this.credits >= repairCost,
        ammo: mount?.ammo ?? null,
        maxAmmo: mount ? definition.ammoCapacity : null,
        clipAmmo: mount?.clipAmmo ?? null,
        clipSize: mount?.id === "pulse" ? pulseClipSize(mount.level) : null,
        reloadCost,
        canReload: this.canManageLoadout && reloadCost > 0 && this.credits >= reloadCost,
      };
    });
  }

  private applyQuickAction(action: QuickAction, slot: number): void {
    const player = this.player;
    if (!this.canManageLoadout || !player) {
      return;
    }
    const resolved = resolveArmoryAction(
      player.ship.armory,
      player.weapons.map((weapon) => weapon.id),
      action,
      slot,
    );
    if (!resolved) {
      return;
    }
    if (resolved.operation === "purchase") {
      this.purchaseWeapon(resolved.id);
    } else if (resolved.operation === "upgrade") {
      this.upgradeWeapon(resolved.id);
    } else if (resolved.operation === "repair") {
      this.repairWeapon(resolved.id);
    } else {
      this.reloadWeapon(resolved.id);
    }
  }

  private setState(state: GameState): void {
    this.state = state;
    this.input.setEnabled(state === "playing");
    this.input.setHotkeysEnabled(this.canManageLoadout);
    this.syncAnimationLoop();
    this.render(performance.now() / 1000);
    this.emitState();
  }

  private get canManageLoadout(): boolean {
    return this.state === "playing" || this.state === "paused";
  }

  private emitState(): void {
    const snapshot = this.getSnapshot();
    this.callbacks.onStateChange(this.state, snapshot);
    this.callbacks.onSnapshot(snapshot, this.getShopItems());
  }

  private emitSnapshot(): void {
    this.callbacks.onSnapshot(this.getSnapshot(), this.getShopItems());
  }

  private get highScore(): number {
    return this.cachedHighScore;
  }

  private readHighScore(): number {
    try {
      return Number.parseInt(localStorage.getItem(HIGH_SCORE_KEY) ?? "0", 10) || 0;
    } catch {
      return 0;
    }
  }

  private saveHighScore(): void {
    if (this.score <= this.cachedHighScore) {
      return;
    }
    this.cachedHighScore = this.score;
    try {
      localStorage.setItem(HIGH_SCORE_KEY, String(this.score));
    } catch {
      // Storage can be unavailable in private browsing; the current flight still works.
    }
  }

  private readonly resizeCanvas = (): void => {
    const bounds = this.canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      return;
    }
    let resized = false;
    const nextWorldHeight = clamp(
      (WORLD_WIDTH * bounds.height) / bounds.width,
      WORLD_HEIGHT,
      WORLD_HEIGHT * 1.4,
    );
    if (Math.abs(nextWorldHeight - this.worldHeight) > 0.5) {
      const ratio = nextWorldHeight / this.worldHeight;
      for (const enemy of this.enemies) enemy.position.y *= ratio;
      for (const projectile of this.projectiles) projectile.position.y *= ratio;
      for (const particle of this.particles) particle.position.y *= ratio;
      for (const fragment of this.wireFragments) fragment.position.y *= ratio;
      for (const star of this.stars) star.y *= ratio;
      for (const debris of this.backdropDebris) debris.y *= ratio;
      for (const formation of this.scheduledFormations) formation.preferredTop *= ratio;
      this.worldHeight = nextWorldHeight;
      this.input.setWorldHeight(nextWorldHeight);
      if (this.player) {
        this.player.position.y *= ratio;
        this.clampPlayerToWorld(this.player);
        this.syncMountTransforms(this.player);
      }
      resized = true;
    }
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(bounds.width * pixelRatio));
    const height = Math.max(1, Math.round(bounds.height * pixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      resized = true;
    }
    if (resized && !this.shouldAnimate) {
      this.render(performance.now() / 1000);
    }
  };
}

export { SHIPS };
