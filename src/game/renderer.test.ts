import { afterEach, describe, expect, it, vi } from "vitest";
import { SHIPS, WEAPONS, type WeaponId } from "./config";
import { createWireExplosion } from "./destruction";
import { ENEMIES, type EnemyKind } from "./enemies";
import { GameRenderer } from "./renderer";
import type { Enemy, Player, Projectile, RenderFrameState, WeaponMount } from "./types";
import { Vector } from "./vector";
import { triggerWeaponFeedback, createWeaponFeedback } from "./weapon-feedback";

function createMockContext() {
  const gradient = { addColorStop: vi.fn() };
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    setLineDash: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 12 })),
    createLinearGradient: vi.fn(() => gradient),
    createRadialGradient: vi.fn(() => gradient),
    fillStyle: "",
    strokeStyle: "",
    shadowColor: "",
    shadowBlur: 0,
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    font: "",
  };
}

function buildFrame(overrides: Partial<RenderFrameState> = {}): RenderFrameState {
  const ship = SHIPS[0]!;
  const allWeaponIds = Object.keys(WEAPONS) as WeaponId[];
  const weapons: WeaponMount[] = allWeaponIds.map((id, index) => ({
    id,
    level: 5,
    cooldown: 0.1,
    phase: index * 0.5,
    motionPhase: index * 0.4,
    feedback: triggerWeaponFeedback(createWeaponFeedback(), 0.1),
    health: WEAPONS[id].durability * 0.5,
    ammo: id === "laser" ? 0 : WEAPONS[id].ammoCapacity,
    burstShots: id === "laser" ? 0 : 12,
    clipAmmo: id === "pulse" ? 10 : null,
    contactCooldown: 0,
    hitFlash: index % 2 === 0 ? 0.5 : 0,
    worldPosition: new Vector(180 + index * 10, 260),
    facingAngle: 0.1,
  }));
  const pulseMount = weapons.find((weapon) => weapon.id === "pulse");
  if (pulseMount) {
    pulseMount.cooldown = 0.8;
  }

  const player: Player = {
    position: new Vector(150, 300),
    velocity: new Vector(40, 0),
    angle: 0.1,
    health: ship.hull,
    invulnerable: 0.3,
    baseCooldown: 0,
    weapons,
    ship,
    tailX: -11,
  };

  const enemyKinds = Object.keys(ENEMIES) as EnemyKind[];
  const enemies: Enemy[] = enemyKinds.map((kind, index) => ({
    id: index + 1,
    kind,
    position: new Vector(500 + index * 90, 120 + index * 60),
    velocity: new Vector(-100, 0),
    radius: ENEMIES[kind].radius,
    health: ENEMIES[kind].health,
    maxHealth: ENEMIES[kind].health,
    reward: ENEMIES[kind].reward,
    contactDamage: ENEMIES[kind].contactDamage,
    age: 1.5,
    phase: 0.5,
    inFormation: false,
    pathOffset: 300,
    shootCooldown: 1,
    hitFlash: index === 0 ? 1 : 0,
  }));

  const projectiles: Projectile[] = [
    {
      position: new Vector(300, 300),
      velocity: new Vector(800, 0),
      radius: 4,
      damage: 10,
      life: 1,
      color: "#79eaff",
      friendly: true,
      pierce: 0,
      hitEnemies: null,
      turnTarget: null,
      beamLength: 0,
      penetration: null,
      blastRadius: 0,
    },
    {
      position: new Vector(360, 280),
      velocity: new Vector(2400, 0),
      radius: 2.5,
      damage: 5,
      life: 1,
      color: "#ff5f84",
      friendly: true,
      pierce: 0,
      hitEnemies: new Set(),
      turnTarget: null,
      beamLength: 115,
      penetration: 20,
      blastRadius: 0,
    },
  ];

  const wireFragments = createWireExplosion({
    origin: { x: 420, y: 300 },
    rotation: 0.2,
    shape: ENEMIES.scout.shape,
    details: ENEMIES.scout.details,
    color: ENEMIES.scout.color,
    random: () => 0.5,
  });

  return {
    state: "playing",
    time: 10,
    elapsed: 10,
    worldHeight: 600,
    screenFlash: 0.4,
    shakeOffset: { x: 3, y: -2 },
    banner: {
      title: "WAVE 05",
      subtitle: "BOSS INCOMING",
      color: "#ffc766",
      life: 1.5,
      maxLife: 2.8,
    },
    player,
    aim: { x: 800, y: 300 },
    firing: true,
    touchMove: { origin: { x: 160, y: 420 }, position: { x: 210, y: 390 }, radius: 76 },
    stars: [
      { x: 100, y: 120, depth: 0.2, size: 1, twinkle: 0.5 },
      { x: 600, y: 400, depth: 0.85, size: 1.6, twinkle: 1.2 },
    ],
    nebulas: [{ x: 200, yRatio: 0.5, radius: 200, depth: 0.2, color: "45, 96, 154" }],
    backdropDebris: [
      {
        x: 350,
        y: 240,
        depth: 0.3,
        size: 18,
        rotation: 0.4,
        spin: 0.1,
        sides: 5,
        vertices: [
          { x: 12, y: 0 },
          { x: 4, y: 11 },
          { x: -10, y: 7 },
          { x: -10, y: -7 },
          { x: 4, y: -11 },
        ],
      },
    ],
    projectiles,
    enemies,
    particles: [
      {
        position: new Vector(220, 220),
        velocity: new Vector(120, -20),
        life: 0.5,
        maxLife: 1,
        color: "#79eaff",
        kind: "spark",
        size: 2,
        growth: -0.5,
        drag: 0.2,
        rotation: 0.2,
        spin: 0,
      },
      {
        position: new Vector(250, 260),
        velocity: new Vector(20, 10),
        life: 0.6,
        maxLife: 1,
        color: "#ffb66e",
        kind: "smoke",
        size: 6,
        growth: 5,
        drag: 0.3,
        rotation: 0,
        spin: 0,
      },
      {
        position: new Vector(280, 300),
        velocity: new Vector(),
        life: 0.5,
        maxLife: 1,
        color: "#3de3ff",
        kind: "glow",
        size: 12,
        growth: 10,
        drag: 1,
        rotation: 0,
        spin: 0,
      },
      {
        position: new Vector(320, 340),
        velocity: new Vector(),
        life: 0.5,
        maxLife: 1,
        color: "#ff5c75",
        kind: "ring",
        size: 24,
        growth: 80,
        drag: 1,
        rotation: 0,
        spin: 0,
      },
    ],
    wireFragments,
    ...overrides,
  };
}

describe("GameRenderer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders all entities, weapon mechanisms, and effects without shadowBlur or crashes", () => {
    const offscreenCtx = createMockContext();
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: () => offscreenCtx,
      })),
    });

    const ctx = createMockContext();
    const canvas = { width: 1200, height: 600 } as HTMLCanvasElement;
    const renderer = new GameRenderer(
      canvas,
      ctx as unknown as CanvasRenderingContext2D,
    );

    const frame = buildFrame();
    renderer.render(frame);

    expect(ctx.shadowBlur).toBe(0);
    expect(ctx.drawImage).toHaveBeenCalled();
    expect(ctx.stroke).toHaveBeenCalled();
    expect(ctx.fillRect).toHaveBeenCalled();
    expect(ctx.fillText).toHaveBeenCalledWith("WAVE 05", 600, 72);
    expect(ctx.fillText).toHaveBeenCalledWith("BOSS INCOMING", 600, 92);

    // Backdrop stays cached across minor elapsed increments and small vertical dodges.
    const backdropRefreshesBefore = offscreenCtx.drawImage.mock.calls.length;
    const gradientCreationsBefore = offscreenCtx.createLinearGradient.mock.calls.length;
    renderer.render({
      ...frame,
      elapsed: 10.05,
      time: 10.05,
      player: { ...frame.player!, position: new Vector(150, 312) },
    });
    expect(offscreenCtx.drawImage.mock.calls.length).toBe(backdropRefreshesBefore);

    // Backdrop refreshes once time drift crosses threshold without recreating base linear gradient.
    renderer.render({ ...frame, elapsed: 10.3, time: 10.3 });
    expect(offscreenCtx.drawImage.mock.calls.length).toBeGreaterThan(backdropRefreshesBefore);
    expect(offscreenCtx.createLinearGradient.mock.calls.length).toBe(gradientCreationsBefore);

    renderer.dispose();
  });

  it("falls back cleanly when offscreen canvases are unavailable and skips zero-sized canvases", () => {
    const ctx = createMockContext();
    const zeroCanvas = { width: 0, height: 0 } as HTMLCanvasElement;
    const renderer = new GameRenderer(
      zeroCanvas,
      ctx as unknown as CanvasRenderingContext2D,
    );

    renderer.render(buildFrame());
    expect(ctx.setTransform).not.toHaveBeenCalled();

    zeroCanvas.width = 1200;
    zeroCanvas.height = 600;
    renderer.render(buildFrame());
    expect(ctx.createLinearGradient).toHaveBeenCalledTimes(1);
    expect(ctx.createRadialGradient).toHaveBeenCalled();

    // Linear gradient is cached across frames at the same worldHeight.
    renderer.render(buildFrame());
    expect(ctx.createLinearGradient).toHaveBeenCalledTimes(1);

    renderer.dispose();
  });

  it("sizes combat banner accent rules from measured title width so long titles never strike through", () => {
    const ctx = createMockContext();
    const canvas = { width: 1200, height: 600 } as HTMLCanvasElement;
    const renderer = new GameRenderer(
      canvas,
      ctx as unknown as CanvasRenderingContext2D,
    );

    const longTitle = "BACKUP FRAME DEPLOYING";
    renderer.render(
      buildFrame({
        player: null,
        enemies: [],
        projectiles: [],
        particles: [],
        wireFragments: [],
        touchMove: null,
        banner: {
          title: longTitle,
          subtitle: "−2,500 CR",
          color: "#3de3ff",
          life: 1,
          maxLife: 1.45,
        },
      }),
    );

    const measuredWidth = longTitle.length * 12;
    const expectedGap = measuredWidth / 2 + 18;
    const bannerMoveCalls = ctx.moveTo.mock.calls.filter(([, y]) => y === 72);
    const bannerLineCalls = ctx.lineTo.mock.calls.filter(([, y]) => y === 72);

    expect(ctx.measureText).toHaveBeenCalledWith(longTitle);
    expect(bannerMoveCalls).toHaveLength(2);
    expect(bannerLineCalls).toHaveLength(2);
    // Left inner endpoint is strictly left of the title half-width; right inner endpoint is strictly right.
    expect(bannerLineCalls[0]![0]).toBeCloseTo(600 - expectedGap, 3);
    expect(bannerMoveCalls[1]![0]).toBeCloseTo(600 + expectedGap, 3);

    renderer.dispose();
  });
});
