import { WORLD_HEIGHT, WORLD_WIDTH } from "./config";
import { clamp, type Point, Vector } from "./vector";

type PointerRole = "move" | "fire";
export type QuickAction = "upgrade" | "repair" | "reload";

export interface TouchMoveIndicator {
  readonly origin: Point;
  readonly position: Point;
  readonly radius: number;
}

interface ActivePointer {
  role: PointerRole;
  origin: Vector;
  position: Vector;
}

const TOUCH_DEADZONE = 8;
const TOUCH_MAX_RADIUS = 76;

const HORIZONTAL_KEY_DIRECTION: Readonly<Partial<Record<string, -1 | 1>>> = {
  KeyA: -1,
  ArrowLeft: -1,
  KeyD: 1,
  ArrowRight: 1,
};

const VERTICAL_KEY_DIRECTION: Readonly<Partial<Record<string, -1 | 1>>> = {
  KeyW: -1,
  ArrowUp: -1,
  KeyS: 1,
  ArrowDown: 1,
};

const ACTION_BY_KEY: Readonly<Partial<Record<string, QuickAction>>> = {
  KeyZ: "upgrade",
  KeyX: "repair",
  KeyC: "reload",
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const element = target as { tagName?: string; isContentEditable?: boolean };
  if (element.isContentEditable) {
    return true;
  }
  const tag = element.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function armorySlotFromCode(code: string): number | null {
  if (code.length === 6 && code.startsWith("Digit")) {
    const slot = code.charCodeAt(5) - 49;
    return slot >= 0 && slot <= 4 ? slot : null;
  }
  if (code.length === 7 && code.startsWith("Numpad")) {
    const slot = code.charCodeAt(6) - 49;
    return slot >= 0 && slot <= 4 ? slot : null;
  }
  return null;
}

export class InputController {
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, ActivePointer>();
  private lastHorizontal: -1 | 1 = 1;
  private lastVertical: -1 | 1 = 1;
  private mouseFiring = false;
  private keyboardFiring = false;
  private enabled = false;
  private hotkeysEnabled = false;
  private worldHeight = WORLD_HEIGHT;
  public quickAction: QuickAction = "upgrade";

  public readonly aim = new Vector(WORLD_WIDTH * 0.75, WORLD_HEIGHT / 2);

  public constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onPauseRequest: () => void,
    private readonly onQuickAction: (action: QuickAction, slot: number) => void,
    private readonly onQuickActionChange: () => void,
    private readonly onRepairShip?: () => void,
    private readonly onToggleMute?: () => void,
  ) {
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerEnd);
    canvas.addEventListener("pointercancel", this.handlePointerEnd);
    canvas.addEventListener("lostpointercapture", this.handlePointerLost);
    canvas.addEventListener("contextmenu", this.handleContextMenu);
    window.addEventListener("keydown", this.handleKeyDown, { passive: false });
    window.addEventListener("keyup", this.handleKeyUp, { passive: false });
    window.addEventListener("blur", this.reset);
  }

  public dispose(): void {
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerEnd);
    this.canvas.removeEventListener("pointercancel", this.handlePointerEnd);
    this.canvas.removeEventListener("lostpointercapture", this.handlePointerLost);
    this.canvas.removeEventListener("contextmenu", this.handleContextMenu);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("blur", this.reset);
    this.reset();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.reset();
    }
  }

  public setHotkeysEnabled(enabled: boolean): void {
    this.hotkeysEnabled = enabled;
  }

  public setQuickAction(action: QuickAction): void {
    if (this.quickAction !== action) {
      this.quickAction = action;
      this.onQuickActionChange();
    }
  }

  public setWorldHeight(height: number): void {
    if (height <= 0 || this.worldHeight <= 0) {
      return;
    }
    const ratio = height / this.worldHeight;
    this.aim.y = clamp(this.aim.y * ratio, 0, height);
    for (const pointer of this.pointers.values()) {
      pointer.origin.y = clamp(pointer.origin.y * ratio, 0, height);
      pointer.position.y = clamp(pointer.position.y * ratio, 0, height);
    }
    this.worldHeight = height;
  }

  public get touchMoveIndicator(): TouchMoveIndicator | null {
    if (!this.enabled) {
      return null;
    }
    for (const pointer of this.pointers.values()) {
      if (pointer.role === "move") {
        return {
          origin: pointer.origin,
          position: pointer.position,
          radius: TOUCH_MAX_RADIUS,
        };
      }
    }
    return null;
  }

  public get movement(): Vector {
    const rightHeld = this.keys.has("KeyD") || this.keys.has("ArrowRight");
    const leftHeld = this.keys.has("KeyA") || this.keys.has("ArrowLeft");
    const downHeld = this.keys.has("KeyS") || this.keys.has("ArrowDown");
    const upHeld = this.keys.has("KeyW") || this.keys.has("ArrowUp");

    const keyboardX =
      rightHeld && leftHeld ? this.lastHorizontal : Number(rightHeld) - Number(leftHeld);
    const keyboardY =
      downHeld && upHeld ? this.lastVertical : Number(downHeld) - Number(upHeld);

    const movement = new Vector(keyboardX, keyboardY).limit(1);

    for (const pointer of this.pointers.values()) {
      if (pointer.role !== "move") {
        continue;
      }
      const dx = pointer.position.x - pointer.origin.x;
      const dy = pointer.position.y - pointer.origin.y;
      const distance = Math.hypot(dx, dy);
      if (distance > TOUCH_DEADZONE) {
        const magnitude = Math.min(
          1,
          (distance - TOUCH_DEADZONE) / (TOUCH_MAX_RADIUS - TOUCH_DEADZONE),
        );
        movement.x += (dx / distance) * magnitude;
        movement.y += (dy / distance) * magnitude;
      }
      break;
    }

    return movement.limit(1);
  }

  public get firing(): boolean {
    if (!this.enabled) {
      return false;
    }
    if (this.mouseFiring || this.keyboardFiring) {
      return true;
    }
    for (const pointer of this.pointers.values()) {
      if (pointer.role === "fire") {
        return true;
      }
    }
    return false;
  }

  private hasPointerWithRole(role: PointerRole): boolean {
    for (const pointer of this.pointers.values()) {
      if (pointer.role === role) {
        return true;
      }
    }
    return false;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.enabled || event.button > 0) {
      return;
    }
    event.preventDefault();
    this.canvas.focus({ preventScroll: true });
    try {
      this.canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic or already-ended pointers may reject pointer capture.
    }
    const position = this.toWorldPosition(event);

    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      this.aim.x = position.x;
      this.aim.y = position.y;
      this.mouseFiring = true;
      return;
    }

    const hasMove = this.hasPointerWithRole("move");
    const hasFire = this.hasPointerWithRole("fire");
    let role: PointerRole;
    if (hasMove) {
      role = "fire";
    } else if (hasFire) {
      role = position.x < WORLD_WIDTH * 0.6 ? "move" : "fire";
    } else {
      role = position.x < WORLD_WIDTH * 0.46 ? "move" : "fire";
    }

    this.pointers.set(event.pointerId, {
      role,
      origin: position.clone(),
      position,
    });
    if (role === "fire") {
      this.aim.x = position.x;
      this.aim.y = position.y;
    }
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.enabled) {
      return;
    }
    const position = this.toWorldPosition(event);
    const pointer = this.pointers.get(event.pointerId);
    if (pointer) {
      pointer.position = position;
      if (pointer.role === "move") {
        const dx = position.x - pointer.origin.x;
        const dy = position.y - pointer.origin.y;
        const distance = Math.hypot(dx, dy);
        if (distance > TOUCH_MAX_RADIUS) {
          const pull = (distance - TOUCH_MAX_RADIUS) / distance;
          pointer.origin.x = clamp(pointer.origin.x + dx * pull, 0, WORLD_WIDTH);
          pointer.origin.y = clamp(pointer.origin.y + dy * pull, 0, this.worldHeight);
        }
      } else {
        this.aim.x = position.x;
        this.aim.y = position.y;
      }
      return;
    }
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      if (this.mouseFiring && typeof event.buttons === "number" && (event.buttons & 1) === 0) {
        this.mouseFiring = false;
      }
      this.aim.x = position.x;
      this.aim.y = position.y;
    }
  };

  private readonly handlePointerEnd = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      const primaryReleased =
        event.type === "pointercancel" ||
        event.button === 0 ||
        event.button === undefined ||
        (typeof event.buttons === "number" && (event.buttons & 1) === 0);
      if (primaryReleased) {
        this.mouseFiring = false;
      }
    }
    this.pointers.delete(event.pointerId);
  };

  private readonly handlePointerLost = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      this.mouseFiring = false;
    }
    this.pointers.delete(event.pointerId);
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) {
      return;
    }
    if (event.code === "KeyM") {
      if (!event.repeat) {
        this.onToggleMute?.();
      }
      event.preventDefault();
      return;
    }
    if (this.hotkeysEnabled) {
      if (event.code === "KeyP" || event.code === "Escape") {
        if (!event.repeat) {
          this.onPauseRequest();
        }
        event.preventDefault();
        return;
      }
      if (event.code === "KeyR") {
        if (!event.repeat) {
          this.onRepairShip?.();
        }
        event.preventDefault();
        return;
      }
      const nextAction = ACTION_BY_KEY[event.code];
      if (nextAction) {
        this.setQuickAction(nextAction);
        event.preventDefault();
        return;
      }
      const slot = armorySlotFromCode(event.code);
      if (slot !== null) {
        if (!event.repeat) {
          this.onQuickAction(this.quickAction, slot);
        }
        event.preventDefault();
        return;
      }
    }
    if (!this.enabled) {
      return;
    }
    const horizontal = HORIZONTAL_KEY_DIRECTION[event.code];
    if (horizontal !== undefined) {
      this.keys.add(event.code);
      if (!event.repeat) {
        this.lastHorizontal = horizontal;
      }
      event.preventDefault();
      return;
    }
    const vertical = VERTICAL_KEY_DIRECTION[event.code];
    if (vertical !== undefined) {
      this.keys.add(event.code);
      if (!event.repeat) {
        this.lastVertical = vertical;
      }
      event.preventDefault();
      return;
    }
    if (event.code === "Space") {
      this.keyboardFiring = true;
      event.preventDefault();
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
    if (event.code === "Space") {
      if (this.keyboardFiring || this.enabled) {
        event.preventDefault();
      }
      this.keyboardFiring = false;
    }
  };

  private readonly reset = (): void => {
    this.keys.clear();
    this.pointers.clear();
    this.mouseFiring = false;
    this.keyboardFiring = false;
  };

  private toWorldPosition(event: PointerEvent): Vector {
    const bounds = this.canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      return this.aim.clone();
    }
    return new Vector(
      clamp(((event.clientX - bounds.left) / bounds.width) * WORLD_WIDTH, 0, WORLD_WIDTH),
      clamp(
        ((event.clientY - bounds.top) / bounds.height) * this.worldHeight,
        0,
        this.worldHeight,
      ),
    );
  }
}
