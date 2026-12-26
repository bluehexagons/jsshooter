import { describe, expect, it, vi } from "vitest";
import { SHIPS, WEAPONS } from "./game/config";
import type { GameSnapshot, ShopItem } from "./game/types";
import { formatTime, GameUiController, type GameActions, type GameUiElements } from "./ui";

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
  public readonly listeners = new Map<string, Set<() => void>>();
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

  public addEventListener(type: string, listener: () => void): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  public removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public click(): void {
    for (const listener of [...(this.listeners.get("click") ?? [])]) {
      listener();
    }
  }
}

function createMockDom() {
  const doc = {
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
  } as unknown as Document;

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
    hangar: new MockElement("section"),
    weaponGrid: new MockElement("div"),
    repairButton: new MockElement("button"),
    quickActionValue: new MockElement("strong"),
    healthFill: new MockElement("div"),
    healthValue: new MockElement("strong"),
    creditsValue: new MockElement("strong"),
    waveValue: new MockElement("strong"),
    scoreValue: new MockElement("strong"),
    timeValue: new MockElement("strong"),
  };

  return { doc, raw: elements, elements: elements as unknown as GameUiElements };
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

describe("GameUiController", () => {
  it("builds ship selection cards, updates pressed state, and launches the selected frame", () => {
    const { doc, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc);
    const actions: GameActions = {
      repairCost: 0,
      start: vi.fn(),
      togglePause: vi.fn(),
      resume: vi.fn(),
      returnToMenu: vi.fn(),
      repairShip: vi.fn(() => true),
      purchaseWeapon: vi.fn(() => true),
      upgradeWeapon: vi.fn(() => true),
      repairWeapon: vi.fn(() => true),
      reloadWeapon: vi.fn(() => true),
    };
    ui.attach(actions);

    expect(raw.shipGrid.children).toHaveLength(SHIPS.length);
    expect(ui.selectedShip).toBe("rounded");

    raw.shipGrid.children[1]!.click();
    expect(ui.selectedShip).toBe("sprayer");
    expect(raw.shipGrid.children[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(raw.shipGrid.children[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(raw.shipDescription.textContent).toContain("Hull 90");

    raw.launchButton.click();
    expect(actions.start).toHaveBeenCalledWith("sprayer");

    ui.dispose();
  });

  it("reconciles hangar weapon cards in place and dispatches buy, upgrade, repair, and reload", () => {
    const { doc, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc);
    const actions: GameActions = {
      repairCost: 30,
      start: vi.fn(),
      togglePause: vi.fn(),
      resume: vi.fn(),
      returnToMenu: vi.fn(),
      repairShip: vi.fn(() => true),
      purchaseWeapon: vi.fn(() => true),
      upgradeWeapon: vi.fn(() => true),
      repairWeapon: vi.fn(() => true),
      reloadWeapon: vi.fn(() => true),
    };
    ui.attach(actions);

    ui.updateSnapshot(makeSnapshot({ health: 20, maxHealth: 100 }), [makeShopItem()]);
    expect(raw.healthFill.style.background).toBe("var(--red)");
    expect(raw.repairButton.textContent).toBe("Repair hull · 30 cr");
    expect(raw.repairButton.classList.contains("affordable")).toBe(true);

    const card = raw.weaponGrid.children[0]!;
    const actionsDiv = card.children[1]!;
    const primaryBtn = actionsDiv.children[0]!;
    const repairBtn = actionsDiv.children[1]!;
    const reloadBtn = actionsDiv.children[2]!;

    expect(primaryBtn.textContent).toBe("Buy · 25 cr");
    expect(repairBtn.hidden).toBe(true);
    expect(reloadBtn.hidden).toBe(true);

    primaryBtn.click();
    expect(actions.purchaseWeapon).toHaveBeenCalledWith("pulse");

    // After installing, the exact same DOM button instances must be updated in place.
    ui.updateSnapshot(makeSnapshot(), [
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
    expect(primaryBtn.textContent).toBe("Upgrade · 50 cr");
    expect(repairBtn.hidden).toBe(false);
    expect(reloadBtn.hidden).toBe(false);

    primaryBtn.click();
    repairBtn.click();
    reloadBtn.click();
    expect(actions.upgradeWeapon).toHaveBeenCalledWith("pulse");
    expect(actions.repairWeapon).toHaveBeenCalledWith("pulse");
    expect(actions.reloadWeapon).toHaveBeenCalledWith("pulse");

    ui.dispose();
  });

  it("manages overlays, pause label, and gameover focus cleanly", () => {
    const { doc, raw, elements } = createMockDom();
    const ui = new GameUiController(elements, SHIPS, doc);
    const actions: GameActions = {
      repairCost: 0,
      start: vi.fn(),
      togglePause: vi.fn(),
      resume: vi.fn(),
      returnToMenu: vi.fn(),
      repairShip: vi.fn(() => true),
      purchaseWeapon: vi.fn(() => true),
      upgradeWeapon: vi.fn(() => true),
      repairWeapon: vi.fn(() => true),
      reloadWeapon: vi.fn(() => true),
    };
    ui.attach(actions);

    ui.updateState("paused", makeSnapshot({ state: "paused" }));
    expect(raw.statusOverlay.hidden).toBe(false);
    expect(raw.pauseLabel.textContent).toBe("Resume");
    expect(raw.resumeButton.focus).not.toHaveBeenCalled();

    raw.resumeButton.click();
    expect(actions.resume).toHaveBeenCalledTimes(1);

    ui.updateState("gameover", makeSnapshot({ state: "gameover", score: 500, highScore: 1200 }));
    expect(raw.statusTitle.textContent).toBe("Ship destroyed");
    expect(raw.resumeButton.textContent).toBe("Fly again");
    expect(raw.resumeButton.focus).toHaveBeenCalledTimes(1);

    raw.resumeButton.click();
    expect(actions.start).toHaveBeenCalledWith("rounded");

    raw.newFlightButton.click();
    expect(actions.returnToMenu).toHaveBeenCalledTimes(1);

    ui.dispose();
  });
});
