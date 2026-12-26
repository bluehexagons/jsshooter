import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InputController, type QuickAction } from "./input";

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

  public dispatch(type: string, event: Record<string, unknown>): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  public listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function createKeyEvent(overrides: Partial<KeyboardEvent> & { code: string }) {
  return {
    code: overrides.code,
    repeat: overrides.repeat ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    preventDefault: vi.fn(),
  };
}

describe("InputController", () => {
  let mockWindow: MockEventTarget;
  let mockCanvas: MockEventTarget & {
    getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
    focus: ReturnType<typeof vi.fn>;
    setPointerCapture: ReturnType<typeof vi.fn>;
  };
  let rect = { left: 0, top: 0, width: 1200, height: 600 };

  beforeEach(() => {
    rect = { left: 0, top: 0, width: 1200, height: 600 };
    mockWindow = new MockEventTarget();
    mockCanvas = Object.assign(new MockEventTarget(), {
      getBoundingClientRect: () => rect,
      focus: vi.fn(),
      setPointerCapture: vi.fn(),
    });
    vi.stubGlobal("window", mockWindow);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ignores modifier-key shortcuts and only handles hotkeys when enabled", () => {
    const onPause = vi.fn();
    const onQuickAction = vi.fn();
    const onQuickActionChange = vi.fn();
    const input = new InputController(
      mockCanvas as unknown as HTMLCanvasElement,
      onPause,
      onQuickAction,
      onQuickActionChange,
    );

    const menuPause = createKeyEvent({ code: "KeyP" });
    mockWindow.dispatch("keydown", menuPause);
    expect(onPause).not.toHaveBeenCalled();
    expect(menuPause.preventDefault).not.toHaveBeenCalled();

    input.setHotkeysEnabled(true);

    const ctrlCopy = createKeyEvent({ code: "KeyC", ctrlKey: true });
    mockWindow.dispatch("keydown", ctrlCopy);
    expect(onQuickActionChange).not.toHaveBeenCalled();
    expect(ctrlCopy.preventDefault).not.toHaveBeenCalled();

    const metaTab = createKeyEvent({ code: "Digit1", metaKey: true });
    mockWindow.dispatch("keydown", metaTab);
    expect(onQuickAction).not.toHaveBeenCalled();
    expect(metaTab.preventDefault).not.toHaveBeenCalled();

    const repairKey = createKeyEvent({ code: "KeyX" });
    mockWindow.dispatch("keydown", repairKey);
    expect(input.quickAction).toBe<QuickAction>("repair");
    expect(onQuickActionChange).toHaveBeenCalledTimes(1);
    expect(repairKey.preventDefault).toHaveBeenCalledTimes(1);

    const repeatRepairKey = createKeyEvent({ code: "KeyX", repeat: true });
    mockWindow.dispatch("keydown", repeatRepairKey);
    expect(onQuickActionChange).toHaveBeenCalledTimes(1);

    const slotTwo = createKeyEvent({ code: "Digit2" });
    mockWindow.dispatch("keydown", slotTwo);
    expect(onQuickAction).toHaveBeenCalledWith("repair", 1);

    const pauseKey = createKeyEvent({ code: "Escape" });
    mockWindow.dispatch("keydown", pauseKey);
    expect(onPause).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it("guards against zero-sized canvas bounds and scales active touch pointers on resize", () => {
    const input = new InputController(
      mockCanvas as unknown as HTMLCanvasElement,
      vi.fn(),
      vi.fn(),
      vi.fn(),
    );
    input.setEnabled(true);

    rect = { left: 0, top: 0, width: 0, height: 0 };
    mockCanvas.dispatch("pointerdown", {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 100,
      clientY: 100,
      preventDefault: vi.fn(),
    });
    expect(Number.isFinite(input.aim.x)).toBe(true);
    expect(Number.isFinite(input.aim.y)).toBe(true);

    rect = { left: 0, top: 0, width: 1200, height: 600 };
    mockCanvas.dispatch("pointerdown", {
      button: 0,
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      preventDefault: vi.fn(),
    });
    mockCanvas.dispatch("pointermove", {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 370,
    });
    expect(input.movement.y).toBeCloseTo(1);

    input.setWorldHeight(720);
    expect(input.aim.y).toBeCloseTo(360);
    expect(input.movement.y).toBeCloseTo(1);

    input.dispose();
  });

  it("removes all listeners on dispose", () => {
    const input = new InputController(
      mockCanvas as unknown as HTMLCanvasElement,
      vi.fn(),
      vi.fn(),
      vi.fn(),
    );
    expect(mockWindow.listenerCount("keydown")).toBe(1);
    expect(mockCanvas.listenerCount("pointerdown")).toBe(1);

    input.dispose();

    expect(mockWindow.listenerCount("keydown")).toBe(0);
    expect(mockWindow.listenerCount("keyup")).toBe(0);
    expect(mockWindow.listenerCount("blur")).toBe(0);
    expect(mockCanvas.listenerCount("pointerdown")).toBe(0);
    expect(mockCanvas.listenerCount("pointermove")).toBe(0);
    expect(mockCanvas.listenerCount("pointerup")).toBe(0);
    expect(mockCanvas.listenerCount("pointercancel")).toBe(0);
    expect(mockCanvas.listenerCount("contextmenu")).toBe(0);
  });

  it("does not prevent Space keyup on UI buttons when gameplay input is disabled", () => {
    const input = new InputController(
      mockCanvas as unknown as HTMLCanvasElement,
      vi.fn(),
      vi.fn(),
      vi.fn(),
    );

    const menuSpaceUp = createKeyEvent({ code: "Space" });
    mockWindow.dispatch("keyup", menuSpaceUp);
    expect(menuSpaceUp.preventDefault).not.toHaveBeenCalled();

    input.setEnabled(true);
    const flightSpaceDown = createKeyEvent({ code: "Space" });
    mockWindow.dispatch("keydown", flightSpaceDown);
    expect(input.firing).toBe(true);
    expect(flightSpaceDown.preventDefault).toHaveBeenCalledTimes(1);

    const flightSpaceUp = createKeyEvent({ code: "Space" });
    mockWindow.dispatch("keyup", flightSpaceUp);
    expect(input.firing).toBe(false);
    expect(flightSpaceUp.preventDefault).toHaveBeenCalledTimes(1);

    input.dispose();
  });

  it("clears stuck mouse firing if pointermove reports no primary button pressed", () => {
    const input = new InputController(
      mockCanvas as unknown as HTMLCanvasElement,
      vi.fn(),
      vi.fn(),
      vi.fn(),
    );
    input.setEnabled(true);

    mockCanvas.dispatch("pointerdown", {
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 400,
      clientY: 300,
      preventDefault: vi.fn(),
    });
    expect(input.firing).toBe(true);

    // Simulate a missed pointerup where a subsequent pointermove shows buttons === 0.
    mockCanvas.dispatch("pointermove", {
      buttons: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 420,
      clientY: 310,
    });
    expect(input.firing).toBe(false);

    input.dispose();
  });
});
