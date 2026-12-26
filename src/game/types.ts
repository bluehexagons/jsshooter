import type { ShipDefinition, WeaponDefinition, WeaponId } from "./config";
import type { WireFragment } from "./destruction";
import type { EffectParticle } from "./effects";
import type { EnemyKind, FormationId } from "./enemies";
import type { QuickAction, TouchMoveIndicator } from "./input";
import type { Point, Vector } from "./vector";
import type { WeaponFeedback } from "./weapon-feedback";

export type GameState = "menu" | "playing" | "paused" | "destroyed" | "gameover";

export interface GameSnapshot {
  state: GameState;
  health: number;
  maxHealth: number;
  credits: number;
  wave: number;
  score: number;
  elapsed: number;
  highScore: number;
  quickAction: QuickAction;
  muted: boolean;
}

export interface ShopItem {
  definition: WeaponDefinition;
  level: number | null;
  hotkeySlot: number;
  cost: number;
  canAfford: boolean;
  disabledReason: string | null;
  health: number | null;
  maxHealth: number | null;
  repairCost: number;
  canRepair: boolean;
  ammo: number | null;
  maxAmmo: number | null;
  clipAmmo: number | null;
  clipSize: number | null;
  reloadCost: number;
  canReload: boolean;
}

export interface GameCallbacks {
  onStateChange: (state: GameState, snapshot: GameSnapshot) => void;
  onSnapshot: (snapshot: GameSnapshot, shop: readonly ShopItem[]) => void;
}

export interface WeaponMount {
  id: WeaponId;
  level: number;
  cooldown: number;
  phase: number;
  motionPhase: number;
  feedback: WeaponFeedback;
  health: number;
  ammo: number | null;
  burstShots: number;
  clipAmmo: number | null;
  contactCooldown: number;
  hitFlash: number;
  worldPosition: Vector;
  facingAngle: number;
}

export interface Player {
  position: Vector;
  velocity: Vector;
  angle: number;
  health: number;
  invulnerable: number;
  baseCooldown: number;
  weapons: WeaponMount[];
  ship: ShipDefinition;
  tailX: number;
}

export interface Projectile {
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
}

export interface Enemy {
  id: number;
  kind: EnemyKind;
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
}

export interface Star {
  x: number;
  y: number;
  depth: number;
  size: number;
  twinkle: number;
}

export interface Nebula {
  x: number;
  yRatio: number;
  radius: number;
  depth: number;
  color: string;
}

export interface BackdropDebris {
  x: number;
  y: number;
  depth: number;
  size: number;
  rotation: number;
  spin: number;
  sides: number;
  vertices: readonly Point[];
}

export interface ScheduledFormation {
  at: number;
  id: FormationId;
  preferredTop: number;
}

export interface CombatBanner {
  title: string;
  subtitle: string | null;
  color: string;
  life: number;
  maxLife: number;
}

export interface RenderFrameState {
  state: GameState;
  time: number;
  elapsed: number;
  worldHeight: number;
  screenFlash: number;
  shakeOffset: Point;
  banner: CombatBanner | null;
  player: Player | null;
  aim: Point;
  firing: boolean;
  touchMove: TouchMoveIndicator | null;
  stars: readonly Star[];
  nebulas: readonly Nebula[];
  backdropDebris: readonly BackdropDebris[];
  projectiles: readonly Projectile[];
  enemies: readonly Enemy[];
  particles: readonly EffectParticle[];
  wireFragments: readonly WireFragment[];
}
