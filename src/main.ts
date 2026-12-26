import "./styles.css";
import { type ShipId, type WeaponId } from "./game/config";
import { Game, SHIPS, type GameSnapshot, type GameState, type ShopItem } from "./game/game";

function requiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element;
}

const canvas = requiredElement<HTMLCanvasElement>("#game-canvas");
const shipGrid = requiredElement<HTMLDivElement>("#ship-grid");
const shipDescription = requiredElement<HTMLParagraphElement>("#ship-description");
const selectionOverlay = requiredElement<HTMLElement>("#selection-overlay");
const statusOverlay = requiredElement<HTMLElement>("#status-overlay");
const statusKicker = requiredElement<HTMLParagraphElement>("#status-kicker");
const statusTitle = requiredElement<HTMLHeadingElement>("#status-title");
const statusCopy = requiredElement<HTMLParagraphElement>("#status-copy");
const launchButton = requiredElement<HTMLButtonElement>("#launch-button");
const resumeButton = requiredElement<HTMLButtonElement>("#resume-button");
const newFlightButton = requiredElement<HTMLButtonElement>("#new-flight-button");
const pauseButton = requiredElement<HTMLButtonElement>("#pause-button");
const pauseLabel = requiredElement<HTMLSpanElement>("#pause-label");
const hangar = requiredElement<HTMLElement>("#hangar");
const weaponGrid = requiredElement<HTMLDivElement>("#weapon-grid");
const repairButton = requiredElement<HTMLButtonElement>("#repair-button");
const quickActionValue = requiredElement<HTMLElement>("#quick-action-value");
const healthFill = requiredElement<HTMLDivElement>("#health-fill");
const healthValue = requiredElement<HTMLElement>("#health-value");
const creditsValue = requiredElement<HTMLElement>("#credits-value");
const waveValue = requiredElement<HTMLElement>("#wave-value");
const scoreValue = requiredElement<HTMLElement>("#score-value");
const timeValue = requiredElement<HTMLElement>("#time-value");

let selectedShip: ShipId = "rounded";
let currentState: GameState = "menu";
let game: Game | undefined;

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

let renderedArmoryKey = "";
const weaponCards = new Map<WeaponId, WeaponCardRefs>();

interface HudCache {
  healthWidth: string;
  healthColor: string;
  healthText: string;
  credits: string;
  wave: string;
  score: string;
  time: string;
  quickAction: string;
  repairText: string;
  repairDisabled: boolean | null;
  repairAffordable: boolean | null;
}

const hudCache: HudCache = {
  healthWidth: "",
  healthColor: "",
  healthText: "",
  credits: "",
  wave: "",
  score: "",
  time: "",
  quickAction: "",
  repairText: "",
  repairDisabled: null,
  repairAffordable: null,
};

function createShipCard(ship: (typeof SHIPS)[number]): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ship-card";
  button.dataset.shipId = ship.id;
  button.setAttribute("aria-pressed", String(ship.id === selectedShip));
  button.setAttribute("aria-label", `${ship.name}, ${ship.role}`);

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "-45 -35 90 70");
  svg.setAttribute("aria-hidden", "true");
  const polygon = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
  polygon.setAttribute("points", ship.shape.map((point) => `${point.x},${point.y}`).join(" "));
  polygon.setAttribute("fill", "rgba(61, 227, 255, 0.08)");
  polygon.setAttribute("stroke", "currentColor");
  polygon.setAttribute("stroke-width", "1.5");
  svg.append(polygon);
  for (const [start, end] of ship.details) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", String(start.x));
    line.setAttribute("y1", String(start.y));
    line.setAttribute("x2", String(end.x));
    line.setAttribute("y2", String(end.y));
    line.setAttribute("stroke", "currentColor");
    line.setAttribute("stroke-width", "1");
    line.setAttribute("opacity", "0.72");
    svg.append(line);
  }

  const name = document.createElement("strong");
  name.textContent = ship.name;
  const role = document.createElement("span");
  role.textContent = ship.role;
  button.append(svg, name, role);
  button.addEventListener("click", () => selectShip(ship.id));
  return button;
}

function selectShip(id: ShipId): void {
  selectedShip = id;
  const ship = SHIPS.find((candidate) => candidate.id === id);
  if (!ship) {
    return;
  }
  for (const card of shipGrid.querySelectorAll<HTMLButtonElement>(".ship-card")) {
    card.setAttribute("aria-pressed", String(card.dataset.shipId === ship.id));
  }
  shipDescription.textContent = `${ship.description} Hull ${ship.hull} · Speed ${ship.speed} · ${ship.armory.length} compatible weapons.`;
}

function formatTime(secondsTotal: number): string {
  const minutes = Math.floor(secondsTotal / 60);
  const seconds = Math.floor(secondsTotal % 60);
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function updateState(state: GameState, snapshot: GameSnapshot): void {
  currentState = state;
  selectionOverlay.hidden = state !== "menu";
  statusOverlay.hidden = state !== "paused" && state !== "gameover";
  hangar.hidden = state !== "playing" && state !== "paused";
  pauseButton.disabled = state !== "playing" && state !== "paused";
  pauseLabel.textContent = state === "paused" ? "Resume" : "Pause";

  if (state === "menu") {
    selectionOverlay.scrollTop = 0;
  }

  if (state === "paused") {
    statusKicker.textContent = "Flight suspended";
    statusTitle.textContent = "Paused";
    statusCopy.textContent = "The simulation is frozen. Tune your loadout or resume when ready.";
    resumeButton.textContent = "Resume";
  } else if (state === "gameover") {
    statusKicker.textContent = "Signal lost";
    statusTitle.textContent = "Ship destroyed";
    statusCopy.textContent = `Score ${snapshot.score.toLocaleString()} · Best ${snapshot.highScore.toLocaleString()}. Ready another copy of this frame?`;
    resumeButton.textContent = "Fly again";
  }
}

function setTextIfChanged(element: HTMLElement, next: string): void {
  if (element.textContent !== next) {
    element.textContent = next;
  }
}

function updateSnapshot(snapshot: GameSnapshot, shop: readonly ShopItem[]): void {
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
  const quickActionText =
    snapshot.quickAction === "upgrade" ? "buy / upgrade" : snapshot.quickAction;

  if (hudCache.healthWidth !== healthWidth) {
    hudCache.healthWidth = healthWidth;
    healthFill.style.width = healthWidth;
  }
  if (hudCache.healthColor !== healthColor) {
    hudCache.healthColor = healthColor;
    healthFill.style.background = healthColor;
  }
  if (hudCache.healthText !== healthText) {
    hudCache.healthText = healthText;
    healthValue.textContent = healthText;
  }
  if (hudCache.credits !== creditsText) {
    hudCache.credits = creditsText;
    creditsValue.textContent = creditsText;
  }
  if (hudCache.wave !== waveText) {
    hudCache.wave = waveText;
    waveValue.textContent = waveText;
  }
  if (hudCache.score !== scoreText) {
    hudCache.score = scoreText;
    scoreValue.textContent = scoreText;
  }
  if (hudCache.time !== timeText) {
    hudCache.time = timeText;
    timeValue.textContent = timeText;
  }
  if (hudCache.quickAction !== quickActionText) {
    hudCache.quickAction = quickActionText;
    quickActionValue.textContent = quickActionText;
  }

  const repairCost = game?.repairCost ?? 0;
  const repairText =
    repairCost > 0 ? `Repair hull · ${repairCost} cr` : "Hull at full integrity";
  const repairDisabled = repairCost <= 0 || snapshot.credits < repairCost;
  const repairAffordable = repairCost > 0 && snapshot.credits >= repairCost;

  if (hudCache.repairText !== repairText) {
    hudCache.repairText = repairText;
    repairButton.textContent = repairText;
  }
  if (hudCache.repairDisabled !== repairDisabled) {
    hudCache.repairDisabled = repairDisabled;
    repairButton.disabled = repairDisabled;
  }
  if (hudCache.repairAffordable !== repairAffordable) {
    hudCache.repairAffordable = repairAffordable;
    repairButton.classList.toggle("affordable", repairAffordable);
  }

  syncShop(shop);
}

function createWeaponCard(item: ShopItem): { element: HTMLElement; refs: WeaponCardRefs } {
  const id = item.definition.id;
  const card = document.createElement("article");
  card.className = "weapon-card";

  const details = document.createElement("div");
  const title = document.createElement("h3");
  title.textContent = item.definition.name;
  const copy = document.createElement("p");
  copy.textContent = item.definition.description;
  const shortcut = document.createElement("p");
  shortcut.className = "weapon-shortcut";

  const owned = document.createElement("p");
  owned.className = "owned";
  owned.hidden = true;
  const integrity = document.createElement("p");
  integrity.hidden = true;
  const ammo = document.createElement("p");
  ammo.hidden = true;
  details.append(title, copy, shortcut, owned, integrity, ammo);

  const actions = document.createElement("div");
  actions.className = "weapon-actions";
  const primaryAction = document.createElement("button");
  primaryAction.type = "button";
  primaryAction.className = "weapon-action";

  const repairAction = document.createElement("button");
  repairAction.type = "button";
  repairAction.className = "weapon-action";
  repairAction.hidden = true;

  const reloadAction = document.createElement("button");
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
      game?.upgradeWeapon(id);
    } else {
      game?.purchaseWeapon(id);
    }
  });
  repairAction.addEventListener("click", () => game?.repairWeapon(id));
  reloadAction.addEventListener("click", () => game?.reloadWeapon(id));

  actions.append(primaryAction, repairAction, reloadAction);
  card.append(details, actions);
  return { element: card, refs };
}

function syncShop(items: readonly ShopItem[]): void {
  const armoryKey = items.map((item) => item.definition.id).join(",");
  if (armoryKey !== renderedArmoryKey) {
    renderedArmoryKey = armoryKey;
    weaponCards.clear();
    weaponGrid.replaceChildren();
    for (const item of items) {
      const { element, refs } = createWeaponCard(item);
      weaponCards.set(item.definition.id, refs);
      weaponGrid.append(element);
    }
  }

  for (const item of items) {
    const refs = weaponCards.get(item.definition.id);
    if (!refs) {
      continue;
    }
    const installed = item.level !== null;
    refs.installed = installed;

    setTextIfChanged(
      refs.shortcut,
      `Z + ${item.hotkeySlot + 1} · ${installed ? "upgrade" : "buy"}`,
    );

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

for (const ship of SHIPS) {
  shipGrid.append(createShipCard(ship));
}
selectShip(selectedShip);

game = new Game(canvas, {
  onStateChange: updateState,
  onSnapshot: updateSnapshot,
});

launchButton.addEventListener("click", () => game?.start(selectedShip));
pauseButton.addEventListener("click", () => game?.togglePause());
resumeButton.addEventListener("click", () => {
  if (currentState === "gameover") {
    game?.start(selectedShip);
  } else {
    game?.resume();
  }
});
newFlightButton.addEventListener("click", () => game?.returnToMenu());
repairButton.addEventListener("click", () => game?.repairShip());
