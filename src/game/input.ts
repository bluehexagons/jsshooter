import { WORLD_HEIGHT, WORLD_WIDTH } from "./config";
import { Vector } from "./vector";

type PointerRole = "move" | "fire";
export type QuickAction = "upgrade" | "repair" | "reload";

interface ActivePointer {
  role: PointerRole;
  origin: Vector;
  position: Vector;
}

const MOVEMENT_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
]);

const ACTION_BY_KEY: Readonly<Partial<Record<string, QuickAction>>> = {
  KeyZ: "upgrade",
  KeyX: "repair",
  KeyC: "reload",
};

export class InputController {
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, ActivePointer>();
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
  ) {
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerEnd);
    canvas.addEventListener("pointercancel", this.handlePointerEnd);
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

  public setWorldHeight(height: number): void {
    if (height <= 0 || this.worldHeight <= 0) {
      return;
    }
    const ratio = height / this.worldHeight;
    this.aim.y *= ratio;
    for (const pointer of this.pointers.values()) {
      pointer.origin.y *= ratio;
      pointer.position.y *= ratio;
    }
    this.worldHeight = height;
  }

  public get movement(): Vector {
    const keyboard = new Vector(
      Number(this.keys.has("KeyD") || this.keys.has("ArrowRight")) -
        Number(this.keys.has("KeyA") || this.keys.has("ArrowLeft")),
      Number(this.keys.has("KeyS") || this.keys.has("ArrowDown")) -
        Number(this.keys.has("KeyW") || this.keys.has("ArrowUp")),
    ).limit(1);

    const touch = [...this.pointers.values()].find((pointer) => pointer.role === "move");
    if (touch) {
      keyboard.add(Vector.between(touch.origin, touch.position).scale(1 / 70).limit(1));
    }

    return keyboard.limit(1);
  }

  public get firing(): boolean {
    const touchFiring = [...this.pointers.values()].some((pointer) => pointer.role === "fire");
    return this.enabled && (this.mouseFiring || this.keyboardFiring || touchFiring);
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

    const role: PointerRole = position.x < WORLD_WIDTH * 0.46 ? "move" : "fire";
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
      if (pointer.role === "fire") {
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
      this.mouseFiring = false;
    }
    this.pointers.delete(event.pointerId);
  };

  private readonly handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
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
      const nextAction = ACTION_BY_KEY[event.code];
      if (nextAction) {
        if (this.quickAction !== nextAction) {
          this.quickAction = nextAction;
          this.onQuickActionChange();
        }
        event.preventDefault();
        return;
      }
      if (event.code.length === 6 && event.code.startsWith("Digit")) {
        const slot = event.code.charCodeAt(5) - 49;
        if (slot >= 0 && slot <= 4) {
          if (!event.repeat) {
            this.onQuickAction(this.quickAction, slot);
          }
          event.preventDefault();
          return;
        }
      }
    }
    if (!this.enabled) {
      return;
    }
    if (MOVEMENT_KEYS.has(event.code)) {
      this.keys.add(event.code);
      event.preventDefault();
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
      ((event.clientX - bounds.left) / bounds.width) * WORLD_WIDTH,
      ((event.clientY - bounds.top) / bounds.height) * this.worldHeight,
    );
  }
}
