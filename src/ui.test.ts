import { describe, expect, it, vi } from "vitest";
import { SHIPS, WEAPONS } from "./game/config";
import type { GameSnapshot, ShopItem } from "./game/types";
import {
  formatTime,
  GameUiController,
  type GameActions,
  type GameUiElements,
  weaponShortcutDisplay,
} from "./ui";

class MockClassList {
  private readonly classes = new Set<string>();

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    }
    if (force) {
      this.classes.add(token);
      return true;
    }
    this.classes.delete(token);
    return false;
  }

  public contains(token: string): boolean {
    return this.classes.has(token);
  }
}

class MockElement {
  public readonly children: MockElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList = new MockClassList();
  public readonly listeners = new Map<string, Set<(event?: unknown) => void>>();
  public className = "";
  public type = "";
  public textContent = "";
  public hidden = false;
  public disabled = false;
  public scrollTop = 0;
  public focus = vi.fn();

  public constructor(public readonly tagName: string) {}

  public append(...nodes: MockElement[]): void {
    this.children.push(...nodes);
  }

  public replaceChildren(...nodes: MockElement[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(type: string, listener: (event?: unknown) => void): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  public removeEventListener(type: string, listener: (event?: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string, event?: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  public click(): void {
    this.dispatch("click");
  }
}

function createMockDom() {
  const doc = {
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
  } as unknown as Document;

  const winTarget = new MockElement("window");
  const quickModeButtons = (["upgrade", "repair", "reload"] as const).map((action) => {
    const btn = new MockElement("button");
    btn.dataset.quickAction = action;
    btn.setAttribute("aria-pressed", String(action === "upgrade"));
    return btn;
  });

  const elements = {
    shipGrid: new MockElement("div"),
    shipDescription: new MockElement("p"),
    selectionOverlay: new MockElement("section"),
    statusOverlay: new MockElement("section"),
    statusKicker: new MockElement("p"),
    statusTitle: new MockElement("h2"),
    statusCopy: new MockElement("p"),
    launchButton: new MockElement("button"),
    resumeButton: new MockElement("button"),
    newFlightButton: new MockElement("button"),
    pauseButton: new MockElement("button"),
    pauseLabel: new MockElement("span"),
    muteButton: new MockElement("button"),
    muteLabel: new MockElement("span"),
    hangar: new MockElement("section"),
    weaponGrid: new MockElement("div"),
    repairButton: new MockElement("button"),
    repairLabel: new MockElement("span"),
    quickActionValue: new MockElement("strong"),
    quickModeButtons,
    healthFill: new MockElement("div"),
    healthValue: new MockElement("strong"),
    creditsValue: new MockElement("strong"),
    waveValue: new MockElement("strong"),
    scoreValue: new MockElement("strong"),
    timeValue: new MockElement("strong"),
  };

  return {
    doc,
    win: winTarget,
    raw: elements,
    elements: elements as unknown as GameUiElements,
  };
}

function makeActions(repairCost = 0): GameActions {
  return {
    repairCost,
    start: vi.fn(),
    togglePause: vi.fn(),
    toggleMute: vi.fn(() => true),
    resume: vi.fn(),
    returnToMenu: vi.fn(),
    setQuickAction: vi.fn(),
    repairShip: vi.fn(() => true),
    purchaseWeapon: vi.fn(() => true),
    upgradeWeapon: vi.fn(() => true),
    repairWeapon: vi.fn(() => true),
    reloadWeapon: vi.fn(() => true),
  };
}

function makeSnapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return {
    state: "playing",
    health: 80,
    maxHealth: 100,
    credits: 200,
    wave: 2,
    score: 1250,
    elapsed: 65,
    highScore: 3400,
    quickAction: "upgrade",
    muted: false,
    ...overrides,
  };
}

function makeShopItem(overrides: Partial<ShopItem> = {}): ShopItem {
  return {
    definition: WEAPONS.pulse,
    level: null,
    hotkeySlot: 0,
    cost: 25,
    canAfford: true,
    disabledReason: null,
    health: null,
    maxHealth: null,
    repairCost: 0,
    canRepair: false,
    ammo: null,
    maxAmmo: null,
    clipAmmo: null,
    clipSize: null,
    reloadCost: 0,
    canReload: false,
    ...overrides,
  };
}

describe("formatTime", () => {
  it("formats elapsed seconds as zero-padded minutes and seconds", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65.9)).toBe("1:05");
    expect(formatTime(-5)).toBe("0:00");
  });
});

describe("weaponShortcutDisplay", () => {
  it("reflects the active quick-action mode and target button state", () => {
    const empty = makeShopItem({ hotkeySlot: 0 });
    expect(weaponShortcutDisplay(empty, "upgrade")).toEqual({
      text: "Z + 1 · buy",
      target: "primary",
    });
    expect(weaponShortcutDisplay(empty, "repair")).toEqual({
      text: "X + 1 · not installed",
      target: null,
    });

    const damagedWithAmmo = makeShopItem({
      hotkeySlot: 2,
      level: 2,
      repairCost: 18,
      maxAmmo: 25,
      reloadCost: 40,
    });
    expect(weaponShortcutDisplay(damagedWithAmmo, "repair")).toEqual({
      text: "X + 3 · repair",
      target: "repair",
    });
    expect(weaponShortcutDisplay(damagedWithAmmo, "reload")).toEqual({
      text: "C + 3 · reload",
      target: "reload",
    });

    const unlimited = makeShopItem({
      definition: WEAPONS.rapid,
      hotkeySlot: 1,
      level: 1,
      maxAmmo: null,
    });
    expect(weaponShortcutDisplay(unlimited, "reload")).toEqual({
      text: "C + 2 · unlimited",
      target: null,
    });
  });
});

describe("GameUiController", () => {
  it("supports ship arrow navigation, double-click launch, and menu Enter launch", () => {
    const { doc, win, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc, win as unknown as Window);
    const actions = makeActions();
    ui.attach(actions);

    expect(raw.shipGrid.children).toHaveLength(SHIPS.length);
    expect(ui.selectedShip).toBe("rounded");

    const rightKey = { code: "ArrowRight", preventDefault: vi.fn() };
    raw.shipGrid.dispatch("keydown", rightKey);
    expect(ui.selectedShip).toBe("sprayer");
    expect(rightKey.preventDefault).toHaveBeenCalledTimes(1);
    expect(raw.shipGrid.children[1]!.focus).toHaveBeenCalledTimes(1);
    expect(raw.shipDescription.textContent).toContain("Hull 90");

    const endKey = { code: "End", preventDefault: vi.fn() };
    raw.shipGrid.dispatch("keydown", endKey);
    expect(ui.selectedShip).toBe(SHIPS.at(-1)!.id);

    // Pressing Enter on the already-selected ship card inside ship-grid launches immediately.
    const selectedCardEnter = {
      code: "Enter",
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: raw.shipGrid.children.at(-1),
      preventDefault: vi.fn(),
    };
    raw.shipGrid.dispatch("keydown", selectedCardEnter);
    expect(selectedCardEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(actions.start).toHaveBeenCalledWith(SHIPS.at(-1)!.id);

    // Pressing Enter on a different Tab-focused card selects it first rather than launching the wrong frame.
    const unselectedCardEnter = {
      code: "Enter",
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: raw.shipGrid.children[0],
      preventDefault: vi.fn(),
    };
    raw.shipGrid.dispatch("keydown", unselectedCardEnter);
    expect(unselectedCardEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(ui.selectedShip).toBe("rounded");
    expect(actions.start).toHaveBeenCalledTimes(1);

    // Double-clicking a ship card selects and launches immediately.
    raw.shipGrid.children[2]!.dispatch("dblclick");
    expect(ui.selectedShip).toBe("tank");
    expect(actions.start).toHaveBeenCalledWith("tank");

    // Enter on body launches, while Enter on an interactive button/link is left alone.
    const linkEnter = {
      code: "Enter",
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: "A" },
      preventDefault: vi.fn(),
    };
    win.dispatch("keydown", linkEnter);
    expect(linkEnter.preventDefault).not.toHaveBeenCalled();

    const bodyEnter = {
      code: "Enter",
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: { tagName: "BODY" },
      preventDefault: vi.fn(),
    };
    win.dispatch("keydown", bodyEnter);
    expect(bodyEnter.preventDefault).toHaveBeenCalledTimes(1);
    expect(actions.start).toHaveBeenCalledTimes(3);

    ui.dispose();
  });

  it("reconciles hangar cards in place, syncs quick-mode pills, and highlights active targets", () => {
    const { doc, win, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc, win as unknown as Window);
    const actions = makeActions(30);
    ui.attach(actions);

    ui.updateSnapshot(makeSnapshot({ health: 20, maxHealth: 100 }), [makeShopItem()]);
    expect(raw.healthFill.style.background).toBe("var(--red)");
    expect(raw.repairLabel.textContent).toBe("Repair hull · 30 cr");
    expect(raw.repairButton.classList.contains("affordable")).toBe(true);

    // Clicking the Repair mode button requests quick-action change.
    raw.quickModeButtons[1]!.click();
    expect(actions.setQuickAction).toHaveBeenCalledWith("repair");

    const card = raw.weaponGrid.children[0]!;
    const detailsDiv = card.children[0]!;
    const shortcutEl = detailsDiv.children[2]!;
    const actionsDiv = card.children[1]!;
    const primaryBtn = actionsDiv.children[0]!;
    const repairBtn = actionsDiv.children[1]!;
    const reloadBtn = actionsDiv.children[2]!;

    expect(primaryBtn.textContent).toBe("Buy · 25 cr");
    expect(primaryBtn.classList.contains("quick-target")).toBe(true);
    expect(repairBtn.hidden).toBe(true);
    expect(reloadBtn.hidden).toBe(true);

    primaryBtn.click();
    expect(actions.purchaseWeapon).toHaveBeenCalledWith("pulse");

    // Switching snapshot to repair mode highlights the repair button in place.
    ui.updateSnapshot(makeSnapshot({ quickAction: "repair" }), [
      makeShopItem({
        level: 1,
        cost: 50,
        health: 36,
        maxHealth: 48,
        repairCost: 15,
        canRepair: true,
        ammo: 20,
        maxAmmo: 25,
        clipAmmo: 12,
        clipSize: 15,
        reloadCost: 50,
        canReload: true,
      }),
    ]);

    expect(raw.weaponGrid.children[0]).toBe(card);
    expect(actionsDiv.children[0]).toBe(primaryBtn);
    expect(raw.quickModeButtons[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(raw.quickModeButtons[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(shortcutEl.textContent).toBe("X + 1 · repair");
    expect(primaryBtn.classList.contains("quick-target")).toBe(false);
    expect(repairBtn.classList.contains("quick-target")).toBe(true);

    primaryBtn.click();
    repairBtn.click();
    reloadBtn.click();
    expect(actions.upgradeWeapon).toHaveBeenCalledWith("pulse");
    expect(actions.repairWeapon).toHaveBeenCalledWith("pulse");
    expect(actions.reloadWeapon).toHaveBeenCalledWith("pulse");

    ui.dispose();
  });

  it("manages overlays, pause label, and gameover focus cleanly", () => {
    const { doc, win, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc, win as unknown as Window);
    const actions = makeActions();
    ui.attach(actions);

    ui.updateState("paused", makeSnapshot({ state: "paused" }));
    expect(raw.statusOverlay.hidden).toBe(false);
    expect(raw.pauseLabel.textContent).toBe("Resume");
    expect(raw.resumeButton.focus).not.toHaveBeenCalled();

    raw.resumeButton.click();
    expect(actions.resume).toHaveBeenCalledTimes(1);

    ui.updateState(
      "gameover",
      makeSnapshot({ state: "gameover", wave: 4, elapsed: 95, score: 1500, highScore: 1500 }),
    );
    expect(raw.statusTitle.textContent).toBe("Ship destroyed");
    expect(raw.statusCopy.textContent).toContain("Wave 04 · 1:35 · Score 1,500");
    expect(raw.statusCopy.textContent).toContain("(new best!)");
    expect(raw.resumeButton.textContent).toBe("Fly again");
    expect(raw.resumeButton.focus).toHaveBeenCalledTimes(1);

    raw.resumeButton.click();
    expect(actions.start).toHaveBeenCalledWith("rounded");

    raw.newFlightButton.click();
    expect(actions.returnToMenu).toHaveBeenCalledTimes(1);

    raw.muteButton.click();
    expect(actions.toggleMute).toHaveBeenCalledTimes(1);

    ui.updateSnapshot(makeSnapshot({ muted: true }), []);
    expect(raw.muteButton.getAttribute("aria-pressed")).toBe("true");
    expect(raw.muteLabel.textContent).toBe("Sound off");

    ui.dispose();
  });
});
