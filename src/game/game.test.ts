import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Game, type GameSnapshot, type GameState } from "./game";
import { Vector } from "./vector";

type Listener = (event: unknown) => void;

class MockEventTarget {
  private readonly listeners = new Map<string, Set<Listener>>();

  public addEventListener(type: string, listener: Listener): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  public removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  public listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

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

describe("Game lifecycle and state integrity", () => {
  let mockWindow: MockEventTarget & { devicePixelRatio: number };
  let mockDocument: MockEventTarget & { hidden: boolean };
  let mockCanvas: MockEventTarget & {
    width: number;
    height: number;
    getContext: () => ReturnType<typeof createMockContext>;
    getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
    focus: ReturnType<typeof vi.fn>;
    setPointerCapture: ReturnType<typeof vi.fn>;
  };
  let mockContext: ReturnType<typeof createMockContext>;
  let resizeCallback: (() => void) | null = null;
  let disconnectSpy: ReturnType<typeof vi.fn>;
  let rafCallbacks: Map<number, FrameRequestCallback>;
  let nextRafId = 1;
  let now = 1000;
  let storage: Map<string, string>;
  let getItemSpy: ReturnType<typeof vi.fn>;
  let setItemSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    now = 1000;
    nextRafId = 1;
    rafCallbacks = new Map();
    resizeCallback = null;
    disconnectSpy = vi.fn();
    storage = new Map();
    getItemSpy = vi.fn((key: string) => storage.get(key) ?? null);
    setItemSpy = vi.fn((key: string, value: string) => {
      storage.set(key, value);
    });

    mockContext = createMockContext();
    mockWindow = Object.assign(new MockEventTarget(), { devicePixelRatio: 1 });
    mockDocument = Object.assign(new MockEventTarget(), { hidden: false });
    mockCanvas = Object.assign(new MockEventTarget(), {
      width: 1200,
      height: 600,
      getContext: () => mockContext,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 600 }),
      focus: vi.fn(),
      setPointerCapture: vi.fn(),
    });

    class MockResizeObserver {
      public constructor(callback: () => void) {
        resizeCallback = callback;
      }
      public observe = vi.fn();
      public disconnect = disconnectSpy;
    }

    vi.stubGlobal("window", mockWindow);
    vi.stubGlobal("document", mockDocument);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    vi.stubGlobal("localStorage", { getItem: getItemSpy, setItem: setItemSpy });
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafCallbacks.delete(id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stepFrame(deltaMs = 16): void {
    now += deltaMs;
    const entries = [...rafCallbacks.entries()];
    rafCallbacks.clear();
    for (const [, callback] of entries) {
      callback(now);
    }
  }

  it("stops the animation loop while paused, resumes cleanly, and redraws on resize", () => {
    const states: GameState[] = [];
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: (state) => states.push(state),
      onSnapshot: () => {},
    });

    expect(states).toEqual(["menu"]);
    expect(rafCallbacks.size).toBe(1);

    game.start("rounded");
    expect(states.at(-1)).toBe("playing");
    expect(rafCallbacks.size).toBe(1);

    game.pause();
    expect(states.at(-1)).toBe("paused");
    expect(rafCallbacks.size).toBe(0);

    const renderCallsBeforeResize = mockContext.setTransform.mock.calls.length;
    mockCanvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600 });
    resizeCallback?.();
    expect(mockContext.setTransform.mock.calls.length).toBe(renderCallsBeforeResize + 1);
    expect(rafCallbacks.size).toBe(0);

    game.resume();
    expect(states.at(-1)).toBe("playing");
    expect(rafCallbacks.size).toBe(1);

    game.dispose();
    expect(rafCallbacks.size).toBe(0);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(mockDocument.listenerCount("visibilitychange")).toBe(0);
    expect(mockWindow.listenerCount("blur")).toBe(0);
  });

  it("caches highScore reads instead of hitting localStorage on every snapshot", () => {
    storage.set("corvus-high-score", "420");
    let latestSnapshot: GameSnapshot | null = null;
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: (snapshot) => {
        latestSnapshot = snapshot;
      },
    });

    game.start("rounded");
    for (let frame = 0; frame < 30; frame += 1) {
      stepFrame(20);
    }

    expect(latestSnapshot).not.toBeNull();
    expect(latestSnapshot!.highScore).toBe(420);
    const highScoreReads = getItemSpy.mock.calls.filter(
      ([key]) => key === "corvus-high-score",
    );
    expect(highScoreReads).toHaveLength(1);

    game.dispose();
  });

  it("clears screen flash and pending formations when returning to menu", () => {
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: () => {},
    });
    game.start("rounded");

    const internals = game as unknown as {
      screenFlash: number;
      scheduledFormations: unknown[];
    };
    internals.screenFlash = 0.8;
    expect(internals.scheduledFormations.length).toBeGreaterThan(0);

    game.returnToMenu();
    expect(internals.screenFlash).toBe(0);
    expect(internals.scheduledFormations).toHaveLength(0);

    game.dispose();
  });

  it("stops processing enemy collisions on the same frame after player destruction", () => {
    const states: GameState[] = [];
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: (state) => states.push(state),
      onSnapshot: () => {},
    });
    game.start("rounded");
    expect(game.purchaseWeapon("rapid")).toBe(true);

    const internals = game as unknown as {
      player: {
        position: Vector;
        health: number;
        invulnerable: number;
        weapons: { health: number }[];
      };
      enemies: {
        id: number;
        kind: "scout";
        position: Vector;
        velocity: Vector;
        radius: number;
        health: number;
        maxHealth: number;
        reward: number;
        contactDamage: number;
        age: number;
        phase: number;
        inFormation: boolean;
        pathOffset: number;
        shootCooldown: number;
        hitFlash: number;
      }[];
      wireFragments: unknown[];
    };

    internals.player.health = 5;
    internals.player.invulnerable = 0;
    const playerPos = internals.player.position;
    // Place two lethal enemies overlapping the hull and weapon mount simultaneously.
    internals.enemies.push(
      {
        id: 100,
        kind: "scout",
        position: new Vector(playerPos.x + 8, playerPos.y - 30),
        velocity: new Vector(-100, 0),
        radius: 14,
        health: 22,
        maxHealth: 22,
        reward: 12,
        contactDamage: 500,
        age: 0,
        phase: 0,
        inFormation: false,
        pathOffset: playerPos.y,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
      {
        id: 101,
        kind: "scout",
        position: new Vector(playerPos.x, playerPos.y),
        velocity: new Vector(-100, 0),
        radius: 14,
        health: 22,
        maxHealth: 22,
        reward: 12,
        contactDamage: 50,
        age: 0,
        phase: 0,
        inFormation: false,
        pathOffset: playerPos.y,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
    );

    stepFrame(16);

    expect(states.at(-1)).toBe("destroyed");
    // The mount must not be damaged/destroyed a second time after beginPlayerDestruction.
    expect(internals.player.weapons).toHaveLength(1);

    game.dispose();
  });

  it("keeps weapon mounts clamped inside the world immediately on purchase", () => {
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: () => {},
    });
    game.start("sprayer");
    const internals = game as unknown as {
      player: { position: Vector };
    };
    internals.player.position.x = 35;
    internals.player.position.y = 35;
    game.pause();

    expect(game.purchaseWeapon("orbit")).toBe(true);
    // Orbit reach is 76 + 14 = 90 plus 8px padding = 98.
    expect(internals.player.position.x).toBeGreaterThanOrEqual(98);
    expect(internals.player.position.y).toBeGreaterThanOrEqual(98);

    game.dispose();
  });

  it("transitions to gameover, persists high score, and stops the loop after destruction", () => {
    const states: GameState[] = [];
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: (state) => states.push(state),
      onSnapshot: () => {},
    });
    game.start("rounded");

    const internals = game as unknown as {
      player: { health: number; invulnerable: number };
      score: number;
      credits: number;
      shakeIntensity: number;
      shakeOffset: { x: number; y: number };
      banner: { title: string } | null;
      damagePlayer: (damage: number) => void;
    };
    internals.score = 950;
    internals.credits = 100;
    internals.player.invulnerable = 0;
    internals.damagePlayer(999);

    expect(states.at(-1)).toBe("destroyed");
    expect(rafCallbacks.size).toBe(1);
    expect(internals.banner?.title).toBe("SIGNAL LOST");

    // Screen shake oscillates across frames even though elapsed flight time is frozen during destruction.
    stepFrame(25);
    const firstShakeX = internals.shakeOffset.x;
    const firstShakeY = internals.shakeOffset.y;
    stepFrame(25);
    expect(internals.shakeOffset.x).not.toBeCloseTo(firstShakeX, 4);
    expect(internals.shakeOffset.y).not.toBeCloseTo(firstShakeY, 4);

    for (let step = 0; step < 60 && states.at(-1) !== "gameover"; step += 1) {
      stepFrame(40);
    }

    expect(states.at(-1)).toBe("gameover");
    expect(rafCallbacks.size).toBe(0);
    expect(internals.shakeIntensity).toBe(0);
    expect(internals.shakeOffset.x).toBe(0);
    expect(internals.shakeOffset.y).toBe(0);
    expect(internals.banner).toBeNull();
    expect(setItemSpy).toHaveBeenCalledWith("corvus-high-score", "950");

    game.dispose();
  });

  it("respawns automatically after destruction when credits cover the respawn cost", () => {
    const states: GameState[] = [];
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: (state) => states.push(state),
      onSnapshot: () => {},
    });
    game.start("rounded");

    const internals = game as unknown as {
      player: { health: number; invulnerable: number };
      credits: number;
      damagePlayer: (damage: number) => void;
    };
    internals.credits = 3000;
    internals.player.invulnerable = 0;
    internals.damagePlayer(999);
    expect(states.at(-1)).toBe("destroyed");

    for (let step = 0; step < 60 && states.at(-1) === "destroyed"; step += 1) {
      stepFrame(40);
    }

    expect(states.at(-1)).toBe("playing");
    expect(internals.credits).toBe(500);
    expect(rafCallbacks.size).toBe(1);

    game.dispose();
  });

  it("despawns non-boss enemies knocked off the right edge instead of leaking threat", () => {
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: () => {},
    });
    game.start("rounded");
    const internals = game as unknown as {
      enemies: {
        id: number;
        kind: "zipper" | "scout";
        position: Vector;
        velocity: Vector;
        radius: number;
        health: number;
        maxHealth: number;
        reward: number;
        contactDamage: number;
        age: number;
        phase: number;
        inFormation: boolean;
        pathOffset: number;
        shootCooldown: number;
        hitFlash: number;
      }[];
      scheduledFormations: unknown[];
      spawnCooldown: number;
    };
    internals.scheduledFormations.length = 0;
    internals.spawnCooldown = 99;
    internals.enemies.push(
      // Knocked-back zipper escaping eastward off-screen
      {
        id: 201,
        kind: "zipper",
        position: new Vector(1340, 260),
        velocity: new Vector(450, 0),
        radius: 14,
        health: 20,
        maxHealth: 28,
        reward: 18,
        contactDamage: 17,
        age: 1,
        phase: 0,
        inFormation: false,
        pathOffset: 260,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
      // Freshly spawned scout entering westward from off-screen (must NOT despawn!)
      {
        id: 202,
        kind: "scout",
        position: new Vector(1360, 320),
        velocity: new Vector(-175, 0),
        radius: 14,
        health: 22,
        maxHealth: 22,
        reward: 12,
        contactDamage: 14,
        age: 0,
        phase: 0,
        inFormation: true,
        pathOffset: 320,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
    );

    stepFrame(20);

    expect(internals.enemies.map((e) => e.id)).toEqual([202]);

    game.dispose();
  });

  it("handles rail piercing, flak splash, laser wall reflection, and mount interception", () => {
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: () => {},
    });
    game.start("rounded");
    expect(game.purchaseWeapon("rapid")).toBe(true);

    const internals = game as unknown as {
      player: {
        position: Vector;
        health: number;
        invulnerable: number;
        weapons: { id: string; health: number; worldPosition: Vector }[];
      };
      enemies: {
        id: number;
        kind: "scout" | "wall";
        position: Vector;
        velocity: Vector;
        radius: number;
        health: number;
        maxHealth: number;
        reward: number;
        contactDamage: number;
        age: number;
        phase: number;
        inFormation: boolean;
        pathOffset: number;
        shootCooldown: number;
        hitFlash: number;
      }[];
      projectiles: {
        position: Vector;
        velocity: Vector;
        radius: number;
        damage: number;
        life: number;
        color: string;
        friendly: boolean;
        pierce: number;
        hitEnemies: Set<number> | null;
        turnTarget: number | null;
        beamLength: number;
        penetration: number | null;
        blastRadius: number;
      }[];
      scheduledFormations: unknown[];
      spawnCooldown: number;
    };
    internals.scheduledFormations.length = 0;
    internals.spawnCooldown = 99;
    internals.player.invulnerable = 0;
    const initialHull = internals.player.health;
    const rapidMount = internals.player.weapons[0]!;
    const initialMountHealth = rapidMount.health;

    // 1. Rail piercing two aligned scouts in a single step
    internals.enemies.push(
      {
        id: 301,
        kind: "scout",
        position: new Vector(420, 120),
        velocity: new Vector(0, 0),
        radius: 14,
        health: 30,
        maxHealth: 30,
        reward: 12,
        contactDamage: 14,
        age: 0,
        phase: 0,
        inFormation: true,
        pathOffset: 120,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
      {
        id: 302,
        kind: "scout",
        position: new Vector(445, 120),
        velocity: new Vector(0, 0),
        radius: 14,
        health: 30,
        maxHealth: 30,
        reward: 12,
        contactDamage: 14,
        age: 0,
        phase: 0,
        inFormation: true,
        pathOffset: 120,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
    );
    internals.projectiles.push({
      position: new Vector(400, 120),
      velocity: new Vector(1800, 0),
      radius: 4,
      damage: 40,
      life: 1,
      color: "#70f0b1",
      friendly: true,
      pierce: 2,
      hitEnemies: new Set(),
      turnTarget: null,
      beamLength: 0,
      penetration: null,
      blastRadius: 0,
    });

    // 2. Flak detonating on primary target and splashing a nearby scout
    internals.enemies.push(
      {
        id: 303,
        kind: "scout",
        position: new Vector(620, 260),
        velocity: new Vector(0, 0),
        radius: 14,
        health: 20,
        maxHealth: 20,
        reward: 12,
        contactDamage: 14,
        age: 0,
        phase: 0,
        inFormation: true,
        pathOffset: 260,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
      {
        id: 304,
        kind: "scout",
        position: new Vector(655, 260),
        velocity: new Vector(0, 0),
        radius: 14,
        health: 50,
        maxHealth: 50,
        reward: 12,
        contactDamage: 14,
        age: 0,
        phase: 0,
        inFormation: true,
        pathOffset: 260,
        shootCooldown: Number.POSITIVE_INFINITY,
        hitFlash: 0,
      },
    );
    internals.projectiles.push({
      position: new Vector(600, 260),
      velocity: new Vector(900, 0),
      radius: 6,
      damage: 30,
      life: 1,
      color: "#ffb66e",
      friendly: true,
      pierce: 0,
      hitEnemies: null,
      turnTarget: null,
      beamLength: 0,
      penetration: null,
      blastRadius: 70,
    });

    // 3. Underpowered laser reflecting off an armored wall
    internals.enemies.push({
      id: 305,
      kind: "wall",
      position: new Vector(800, 440),
      velocity: new Vector(0, 0),
      radius: 60,
      health: 175,
      maxHealth: 175,
      reward: 85,
      contactDamage: 28,
      age: 0,
      phase: 0,
      inFormation: true,
      pathOffset: 440,
      shootCooldown: Number.POSITIVE_INFINITY,
      hitFlash: 0,
    });
    const laser = {
      position: new Vector(760, 440),
      velocity: new Vector(2400, 0),
      radius: 2.5,
      damage: 15,
      life: 1,
      color: "#ff5f84",
      friendly: true,
      pierce: 0,
      hitEnemies: new Set<number>(),
      turnTarget: null,
      beamLength: 115,
      penetration: 2,
      blastRadius: 0,
    };
    internals.projectiles.push(laser);

    // 4. Enemy projectile intercepted by the physical rapid mount before reaching the hull
    internals.projectiles.push({
      position: new Vector(rapidMount.worldPosition.x + 18, rapidMount.worldPosition.y),
      velocity: new Vector(-600, 0),
      radius: 5,
      damage: 10,
      life: 2,
      color: "#ffbf66",
      friendly: false,
      pierce: 0,
      hitEnemies: null,
      turnTarget: null,
      beamLength: 0,
      penetration: null,
      blastRadius: 0,
    });

    stepFrame(30);

    // Both rail targets died, flak primary died and nearby target took splash damage
    expect(internals.enemies.find((e) => e.id === 301)).toBeUndefined();
    expect(internals.enemies.find((e) => e.id === 302)).toBeUndefined();
    expect(internals.enemies.find((e) => e.id === 303)).toBeUndefined();
    const splashed = internals.enemies.find((e) => e.id === 304);
    expect(splashed).toBeDefined();
    expect(splashed!.health).toBeLessThan(50);

    // Laser reflected off the armored wall (became hostile & reversed X velocity)
    expect(laser.friendly).toBe(false);
    expect(laser.velocity.x).toBeLessThan(0);

    // Rapid mount absorbed the enemy shot; hull stayed intact
    expect(rapidMount.health).toBe(initialMountHealth - 10);
    expect(internals.player.health).toBe(initialHull);

    // Repairing the mount restores full integrity
    expect(game.repairWeapon("rapid")).toBe(true);
    expect(rapidMount.health).toBe(initialMountHealth);

    // Quick-action mode switching via public API updates snapshots
    let latestAction: string | null = null;
    const game2 = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: (snapshot) => {
        latestAction = snapshot.quickAction;
      },
    });
    game2.start("rounded");
    game2.setQuickAction("repair");
    expect(latestAction).toBe("repair");
    game2.dispose();

    game.dispose();
  });

  it("emits wave and boss banners and respects prefers-reduced-motion for screen shake", () => {
    const game = new Game(mockCanvas as unknown as HTMLCanvasElement, {
      onStateChange: () => {},
      onSnapshot: () => {},
    });
    game.start("rounded");

    const internals = game as unknown as {
      elapsed: number;
      wave: number;
      banner: { title: string; subtitle: string | null; life: number } | null;
      shakeIntensity: number;
      player: { invulnerable: number; health: number };
      damagePlayer: (damage: number) => void;
    };

    // Advancing past wave 5 threshold triggers a boss wave banner.
    internals.wave = 4;
    internals.elapsed = 72;
    stepFrame(20);
    expect(internals.wave).toBe(5);
    expect(internals.banner?.title).toBe("WAVE 05");
    expect(internals.banner?.subtitle).toBe("BOSS INCOMING");

    // Screen shake activates on player hit by default...
    internals.player.invulnerable = 0;
    internals.damagePlayer(10);
    expect(internals.shakeIntensity).toBeGreaterThan(0);

    // ...and is suppressed when prefers-reduced-motion: reduce is active.
    internals.shakeIntensity = 0;
    internals.player.invulnerable = 0;
    (mockWindow as unknown as { matchMedia: (query: string) => { matches: boolean } }).matchMedia =
      (query: string) => ({ matches: query.includes("prefers-reduced-motion") });
    internals.damagePlayer(10);
    expect(internals.shakeIntensity).toBe(0);

    game.dispose();
  });
});
