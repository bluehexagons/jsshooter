import type { ShipDefinition, ShipId, WeaponId } from "./game/config";
import type { QuickAction } from "./game/input";
import type { GameSnapshot, GameState, ShopItem } from "./game/types";

export interface GameUiElements {
  shipGrid: HTMLElement;
  shipDescription: HTMLElement;
  selectionOverlay: HTMLElement;
  statusOverlay: HTMLElement;
  statusKicker: HTMLElement;
  statusTitle: HTMLElement;
  statusCopy: HTMLElement;
  launchButton: HTMLButtonElement;
  resumeButton: HTMLButtonElement;
  newFlightButton: HTMLButtonElement;
  pauseButton: HTMLButtonElement;
  pauseLabel: HTMLElement;
  muteButton: HTMLButtonElement;
  muteLabel: HTMLElement;
  hangar: HTMLElement;
  weaponGrid: HTMLElement;
  repairButton: HTMLButtonElement;
  repairLabel: HTMLElement;
  quickActionValue: HTMLElement;
  quickModeButtons: readonly HTMLButtonElement[];
  healthFill: HTMLElement;
  healthValue: HTMLElement;
  creditsValue: HTMLElement;
  waveValue: HTMLElement;
  scoreValue: HTMLElement;
  timeValue: HTMLElement;
}

export interface GameActions {
  readonly repairCost: number;
  start(shipId: ShipId): void;
  togglePause(): void;
  toggleMute(): boolean;
  resume(): void;
  returnToMenu(): void;
  setQuickAction(action: QuickAction): void;
  repairShip(): boolean;
  purchaseWeapon(id: WeaponId): boolean;
  upgradeWeapon(id: WeaponId): boolean;
  repairWeapon(id: WeaponId): boolean;
  reloadWeapon(id: WeaponId): boolean;
}

export type ShortcutTarget = "primary" | "repair" | "reload" | null;

export interface WeaponShortcutDisplay {
  readonly text: string;
  readonly target: ShortcutTarget;
}

interface WeaponCardRefs {
  id: WeaponId;
  shortcut: HTMLParagraphElement;
  owned: HTMLParagraphElement;
  integrity: HTMLParagraphElement;
  ammo: HTMLParagraphElement;
  primaryAction: HTMLButtonElement;
  repairAction: HTMLButtonElement;
  reloadAction: HTMLButtonElement;
  installed: boolean;
}

interface HudCache {
  healthWidth: string;
  healthColor: string;
  healthText: string;
  credits: string;
  wave: string;
  score: string;
  time: string;
  quickAction: QuickAction | null;
  muted: boolean | null;
  repairText: string;
  repairDisabled: boolean | null;
  repairAffordable: boolean | null;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function formatTime(secondsTotal: number): string {
  const safeSeconds = Math.max(0, Number.isFinite(secondsTotal) ? secondsTotal : 0);
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = Math.floor(safeSeconds % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function weaponShortcutDisplay(
  item: ShopItem,
  quickAction: QuickAction,
): WeaponShortcutDisplay {
  const slot = item.hotkeySlot + 1;
  const installed = item.level !== null;

  if (quickAction === "upgrade") {
    if (!installed) {
      return { text: `Z + ${slot} · buy`, target: item.disabledReason === null ? "primary" : null };
    }
    if (item.disabledReason !== null) {
      return { text: `Z + ${slot} · ${item.disabledReason.toLowerCase()}`, target: null };
    }
    return { text: `Z + ${slot} · upgrade`, target: "primary" };
  }

  if (quickAction === "repair") {
    if (!installed) {
      return { text: `X + ${slot} · not installed`, target: null };
    }
    if (item.repairCost > 0) {
      return { text: `X + ${slot} · repair`, target: "repair" };
    }
    return { text: `X + ${slot} · integrity full`, target: null };
  }

  if (!installed) {
    return { text: `C + ${slot} · not installed`, target: null };
  }
  if (item.maxAmmo === null) {
    return { text: `C + ${slot} · unlimited`, target: null };
  }
  if (item.reloadCost > 0) {
    return { text: `C + ${slot} · reload`, target: "reload" };
  }
  return { text: `C + ${slot} · ammo full`, target: null };
}

function setTextIfChanged(element: HTMLElement, next: string): void {
  if (element.textContent !== next) {
    element.textContent = next;
  }
}

function isInteractiveElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  const tag = (target as { tagName?: string }).tagName?.toUpperCase();
  return (
    tag === "BUTTON" ||
    tag === "A" ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT"
  );
}

export class GameUiController {
  private currentSelectedShip: ShipId;
  private currentState: GameState = "menu";
  private actions: GameActions | undefined;
  private renderedArmoryKey = "";
  private readonly weaponCards = new Map<WeaponId, WeaponCardRefs>();
  private readonly shipCards: HTMLButtonElement[] = [];
  private readonly quickModeListeners: Array<{
    button: HTMLButtonElement;
    listener: () => void;
  }> = [];
  private readonly hudCache: HudCache = {
    healthWidth: "",
    healthColor: "",
    healthText: "",
    credits: "",
    wave: "",
    score: "",
    time: "",
    quickAction: null,
    muted: null,
    repairText: "",
    repairDisabled: null,
    repairAffordable: null,
  };

  public constructor(
    private readonly elements: GameUiElements,
    private readonly ships: readonly ShipDefinition[],
    private readonly doc: Document = document,
    private readonly win: Pick<Window, "addEventListener" | "removeEventListener"> | null =
      typeof window !== "undefined" ? window : null,
  ) {
    this.currentSelectedShip = ships[0]?.id ?? "rounded";
    for (const ship of ships) {
      const card = this.createShipCard(ship);
      this.shipCards.push(card);
      this.elements.shipGrid.append(card);
    }
    this.selectShip(this.currentSelectedShip);

    this.elements.launchButton.addEventListener("click", this.handleLaunchClick);
    this.elements.pauseButton.addEventListener("click", this.handlePauseClick);
    this.elements.muteButton.addEventListener("click", this.handleMuteClick);
    this.elements.resumeButton.addEventListener("click", this.handleResumeClick);
    this.elements.newFlightButton.addEventListener("click", this.handleNewFlightClick);
    this.elements.repairButton.addEventListener("click", this.handleRepairShipClick);
    this.elements.shipGrid.addEventListener("keydown", this.handleShipGridKeyDown);
    this.win?.addEventListener("keydown", this.handleWindowKeyDown);

    for (const button of this.elements.quickModeButtons) {
      const action = button.dataset.quickAction as QuickAction | undefined;
      if (!action) {
        continue;
      }
      const listener = (): void => {
        this.actions?.setQuickAction(action);
      };
      button.addEventListener("click", listener);
      this.quickModeListeners.push({ button, listener });
    }
  }

  public get selectedShip(): ShipId {
    return this.currentSelectedShip;
  }

  public attach(actions: GameActions): void {
    this.actions = actions;
  }

  public dispose(): void {
    this.elements.launchButton.removeEventListener("click", this.handleLaunchClick);
    this.elements.pauseButton.removeEventListener("click", this.handlePauseClick);
    this.elements.muteButton.removeEventListener("click", this.handleMuteClick);
    this.elements.resumeButton.removeEventListener("click", this.handleResumeClick);
    this.elements.newFlightButton.removeEventListener("click", this.handleNewFlightClick);
    this.elements.repairButton.removeEventListener("click", this.handleRepairShipClick);
    this.elements.shipGrid.removeEventListener("keydown", this.handleShipGridKeyDown);
    this.win?.removeEventListener("keydown", this.handleWindowKeyDown);
    for (const { button, listener } of this.quickModeListeners) {
      button.removeEventListener("click", listener);
    }
    this.quickModeListeners.length = 0;
    this.weaponCards.clear();
    this.renderedArmoryKey = "";
    this.actions = undefined;
  }

  public selectShip(id: ShipId, moveFocus = false): void {
    const ship = this.ships.find((candidate) => candidate.id === id);
    if (!ship) {
      return;
    }
    this.currentSelectedShip = ship.id;
    for (const card of this.shipCards) {
      const selected = card.dataset.shipId === ship.id;
      card.setAttribute("aria-pressed", String(selected));
      if (selected && moveFocus) {
        card.focus?.({ preventScroll: true });
      }
    }
    this.elements.shipDescription.textContent = `${ship.description} Hull ${ship.hull} · Speed ${ship.speed} · ${ship.armory.length} compatible weapons.`;
  }

  public updateState(state: GameState, snapshot: GameSnapshot): void {
    this.currentState = state;
    this.elements.selectionOverlay.hidden = state !== "menu";
    this.elements.statusOverlay.hidden = state !== "paused" && state !== "gameover";
    this.elements.hangar.hidden = state !== "playing" && state !== "paused";
    this.elements.pauseButton.disabled = state !== "playing" && state !== "paused";
    setTextIfChanged(this.elements.pauseLabel, state === "paused" ? "Resume" : "Pause");

    if (state === "menu") {
      this.elements.selectionOverlay.scrollTop = 0;
    } else if (state === "paused") {
      this.elements.statusKicker.textContent = "Flight suspended";
      this.elements.statusTitle.textContent = "Paused";
      this.elements.statusCopy.textContent =
        "The simulation is frozen. Press P or Esc to resume, or tune your loadout below.";
      this.elements.resumeButton.textContent = "Resume";
    } else if (state === "gameover") {
      const newBest = snapshot.score > 0 && snapshot.score >= snapshot.highScore;
      const bestLabel = newBest
        ? `Best ${snapshot.highScore.toLocaleString()} (new best!)`
        : `Best ${snapshot.highScore.toLocaleString()}`;
      this.elements.statusKicker.textContent = "Signal lost";
      this.elements.statusTitle.textContent = "Ship destroyed";
      this.elements.statusCopy.textContent = `Wave ${String(snapshot.wave).padStart(2, "0")} · ${formatTime(snapshot.elapsed)} · Score ${snapshot.score.toLocaleString()} · ${bestLabel}. Ready another copy of this frame?`;
      this.elements.resumeButton.textContent = "Fly again";
      this.elements.resumeButton.focus?.({ preventScroll: true });
    }
  }

  public updateSnapshot(
    snapshot: GameSnapshot,
    shop: readonly ShopItem[],
    repairCost = this.actions?.repairCost ?? 0,
  ): void {
    const healthRatio = snapshot.maxHealth > 0 ? snapshot.health / snapshot.maxHealth : 0;
    const healthWidth = `${Math.max(0, healthRatio) * 100}%`;
    const healthColor = healthRatio < 0.3 ? "var(--red)" : "var(--green)";
    const healthText = snapshot.maxHealth
      ? `${Math.ceil(snapshot.health)}/${snapshot.maxHealth}`
      : "—";
    const creditsText = snapshot.credits.toLocaleString();
    const waveText = snapshot.state === "menu" ? "—" : String(snapshot.wave).padStart(2, "0");
    const scoreText = snapshot.score.toLocaleString();
    const timeText = formatTime(snapshot.elapsed);

    const cache = this.hudCache;
    if (cache.healthWidth !== healthWidth) {
      cache.healthWidth = healthWidth;
      this.elements.healthFill.style.width = healthWidth;
    }
    if (cache.healthColor !== healthColor) {
      cache.healthColor = healthColor;
      this.elements.healthFill.style.background = healthColor;
    }
    if (cache.healthText !== healthText) {
      cache.healthText = healthText;
      this.elements.healthValue.textContent = healthText;
    }
    if (cache.credits !== creditsText) {
      cache.credits = creditsText;
      this.elements.creditsValue.textContent = creditsText;
    }
    if (cache.wave !== waveText) {
      cache.wave = waveText;
      this.elements.waveValue.textContent = waveText;
    }
    if (cache.score !== scoreText) {
      cache.score = scoreText;
      this.elements.scoreValue.textContent = scoreText;
    }
    if (cache.time !== timeText) {
      cache.time = timeText;
      this.elements.timeValue.textContent = timeText;
    }
    if (cache.quickAction !== snapshot.quickAction) {
      cache.quickAction = snapshot.quickAction;
      this.elements.quickActionValue.textContent =
        snapshot.quickAction === "upgrade" ? "buy / upgrade" : snapshot.quickAction;
      for (const button of this.elements.quickModeButtons) {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.quickAction === snapshot.quickAction),
        );
      }
    }
    if (cache.muted !== snapshot.muted) {
      cache.muted = snapshot.muted;
      this.elements.muteButton.setAttribute("aria-pressed", String(snapshot.muted));
      this.elements.muteLabel.textContent = snapshot.muted ? "Sound off" : "Sound on";
    }

    const repairText =
      repairCost > 0 ? `Repair hull · ${repairCost} cr` : "Hull at full integrity";
    const repairDisabled = repairCost <= 0 || snapshot.credits < repairCost;
    const repairAffordable = repairCost > 0 && snapshot.credits >= repairCost;

    if (cache.repairText !== repairText) {
      cache.repairText = repairText;
      this.elements.repairLabel.textContent = repairText;
    }
    if (cache.repairDisabled !== repairDisabled) {
      cache.repairDisabled = repairDisabled;
      this.elements.repairButton.disabled = repairDisabled;
    }
    if (cache.repairAffordable !== repairAffordable) {
      cache.repairAffordable = repairAffordable;
      this.elements.repairButton.classList.toggle("affordable", repairAffordable);
    }

    this.syncShop(shop, snapshot.quickAction);
  }

  private readonly handleLaunchClick = (): void => {
    this.actions?.start(this.currentSelectedShip);
  };

  private readonly handlePauseClick = (): void => {
    this.actions?.togglePause();
  };

  private readonly handleMuteClick = (): void => {
    this.actions?.toggleMute();
  };

  private readonly handleResumeClick = (): void => {
    if (this.currentState === "gameover") {
      this.actions?.start(this.currentSelectedShip);
    } else {
      this.actions?.resume();
    }
  };

  private readonly handleNewFlightClick = (): void => {
    this.actions?.returnToMenu();
  };

  private readonly handleRepairShipClick = (): void => {
    this.actions?.repairShip();
  };

  private readonly handleShipGridKeyDown = (event: KeyboardEvent): void => {
    if (this.currentState !== "menu" || this.ships.length === 0) {
      return;
    }
    if (
      (event.code === "Enter" || event.code === "NumpadEnter") &&
      !event.repeat &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const targetShipId = (event.target as { dataset?: { shipId?: string } } | null)?.dataset
        ?.shipId as ShipId | undefined;
      if (targetShipId && targetShipId !== this.currentSelectedShip) {
        this.selectShip(targetShipId);
        return;
      }
      this.actions?.start(this.currentSelectedShip);
      return;
    }
    const currentIndex = this.ships.findIndex((ship) => ship.id === this.currentSelectedShip);
    if (currentIndex < 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.code === "ArrowRight" || event.code === "ArrowDown") {
      nextIndex = (currentIndex + 1) % this.ships.length;
    } else if (event.code === "ArrowLeft" || event.code === "ArrowUp") {
      nextIndex = (currentIndex - 1 + this.ships.length) % this.ships.length;
    } else if (event.code === "Home") {
      nextIndex = 0;
    } else if (event.code === "End") {
      nextIndex = this.ships.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      const targetShip = this.ships[nextIndex];
      if (targetShip) {
        this.selectShip(targetShip.id, true);
      }
    }
  };

  private readonly handleWindowKeyDown = (event: KeyboardEvent): void => {
    if (
      this.currentState !== "menu" ||
      event.defaultPrevented ||
      event.repeat ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (event.code !== "Enter" && event.code !== "NumpadEnter") ||
      isInteractiveElement(event.target)
    ) {
      return;
    }
    event.preventDefault();
    this.actions?.start(this.currentSelectedShip);
  };

  private createShipCard(ship: ShipDefinition): HTMLButtonElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "ship-card";
    button.dataset.shipId = ship.id;
    button.setAttribute("aria-pressed", String(ship.id === this.currentSelectedShip));
    button.setAttribute("aria-label", `${ship.name}, ${ship.role}`);

    const svg = this.doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "-45 -35 90 70");
    svg.setAttribute("aria-hidden", "true");
    const polygon = this.doc.createElementNS(SVG_NS, "polygon");
    polygon.setAttribute("points", ship.shape.map((point) => `${point.x},${point.y}`).join(" "));
    polygon.setAttribute("fill", "rgba(61, 227, 255, 0.08)");
    polygon.setAttribute("stroke", "currentColor");
    polygon.setAttribute("stroke-width", "1.5");
    svg.append(polygon);
    for (const [start, end] of ship.details) {
      const line = this.doc.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", String(start.x));
      line.setAttribute("y1", String(start.y));
      line.setAttribute("x2", String(end.x));
      line.setAttribute("y2", String(end.y));
      line.setAttribute("stroke", "currentColor");
      line.setAttribute("stroke-width", "1");
      line.setAttribute("opacity", "0.72");
      svg.append(line);
    }

    const name = this.doc.createElement("strong");
    name.textContent = ship.name;
    const role = this.doc.createElement("span");
    role.textContent = ship.role;
    button.append(svg, name, role);
    button.addEventListener("click", () => this.selectShip(ship.id));
    button.addEventListener("dblclick", () => {
      this.selectShip(ship.id);
      this.actions?.start(ship.id);
    });
    return button;
  }

  private createWeaponCard(item: ShopItem): { element: HTMLElement; refs: WeaponCardRefs } {
    const id = item.definition.id;
    const card = this.doc.createElement("article");
    card.className = "weapon-card";

    const details = this.doc.createElement("div");
    const title = this.doc.createElement("h3");
    title.textContent = item.definition.name;
    const copy = this.doc.createElement("p");
    copy.textContent = item.definition.description;
    const shortcut = this.doc.createElement("p");
    shortcut.className = "weapon-shortcut";

    const owned = this.doc.createElement("p");
    owned.className = "owned";
    owned.hidden = true;
    const integrity = this.doc.createElement("p");
    integrity.hidden = true;
    const ammo = this.doc.createElement("p");
    ammo.hidden = true;
    details.append(title, copy, shortcut, owned, integrity, ammo);

    const actions = this.doc.createElement("div");
    actions.className = "weapon-actions";
    const primaryAction = this.doc.createElement("button");
    primaryAction.type = "button";
    primaryAction.className = "weapon-action";

    const repairAction = this.doc.createElement("button");
    repairAction.type = "button";
    repairAction.className = "weapon-action";
    repairAction.hidden = true;

    const reloadAction = this.doc.createElement("button");
    reloadAction.type = "button";
    reloadAction.className = "weapon-action";
    reloadAction.hidden = true;

    const refs: WeaponCardRefs = {
      id,
      shortcut,
      owned,
      integrity,
      ammo,
      primaryAction,
      repairAction,
      reloadAction,
      installed: false,
    };

    primaryAction.addEventListener("click", () => {
      if (refs.installed) {
        this.actions?.upgradeWeapon(id);
      } else {
        this.actions?.purchaseWeapon(id);
      }
    });
    repairAction.addEventListener("click", () => this.actions?.repairWeapon(id));
    reloadAction.addEventListener("click", () => this.actions?.reloadWeapon(id));

    actions.append(primaryAction, repairAction, reloadAction);
    card.append(details, actions);
    return { element: card, refs };
  }

  private syncShop(items: readonly ShopItem[], quickAction: QuickAction): void {
    const armoryKey = items.map((item) => item.definition.id).join(",");
    if (armoryKey !== this.renderedArmoryKey) {
      this.renderedArmoryKey = armoryKey;
      this.weaponCards.clear();
      this.elements.weaponGrid.replaceChildren();
      for (const item of items) {
        const { element, refs } = this.createWeaponCard(item);
        this.weaponCards.set(item.definition.id, refs);
        this.elements.weaponGrid.append(element);
      }
    }

    for (const item of items) {
      const refs = this.weaponCards.get(item.definition.id);
      if (!refs) {
        continue;
      }
      const installed = item.level !== null;
      refs.installed = installed;

      const shortcutInfo = weaponShortcutDisplay(item, quickAction);
      setTextIfChanged(refs.shortcut, shortcutInfo.text);
      refs.shortcut.classList.toggle("dimmed", shortcutInfo.target === null);
      refs.primaryAction.classList.toggle("quick-target", shortcutInfo.target === "primary");
      refs.repairAction.classList.toggle("quick-target", shortcutInfo.target === "repair");
      refs.reloadAction.classList.toggle("quick-target", shortcutInfo.target === "reload");

      refs.owned.hidden = !installed;
      refs.integrity.hidden = !installed;
      refs.repairAction.hidden = !installed;

      const hasAmmo = installed && item.maxAmmo !== null;
      refs.ammo.hidden = !hasAmmo;
      refs.reloadAction.hidden = !hasAmmo;

      if (installed) {
        setTextIfChanged(refs.owned, `Installed · level ${item.level}`);
        setTextIfChanged(
          refs.integrity,
          `Integrity ${Math.ceil(item.health ?? 0)}/${item.maxHealth}`,
        );
        if (hasAmmo) {
          setTextIfChanged(
            refs.ammo,
            item.clipAmmo === null
              ? `Cells ${item.ammo}/${item.maxAmmo}`
              : `Magazine ${item.clipAmmo}/${item.clipSize} · reserves ${item.ammo}/${item.maxAmmo}`,
          );
          refs.reloadAction.disabled = !item.canReload;
          setTextIfChanged(
            refs.reloadAction,
            item.reloadCost > 0 ? `Reload · ${item.reloadCost} cr` : "Ammo full",
          );
        }
        refs.repairAction.disabled = !item.canRepair;
        setTextIfChanged(
          refs.repairAction,
          item.repairCost > 0 ? `Repair · ${item.repairCost} cr` : "Integrity full",
        );
      }

      refs.primaryAction.disabled = !item.canAfford;
      setTextIfChanged(
        refs.primaryAction,
        item.disabledReason ?? `${installed ? "Upgrade" : "Buy"} · ${item.cost} cr`,
      );
    }
  }
}
