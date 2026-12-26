import "./styles.css";
import { Game, SHIPS } from "./game/game";
import { GameUiController } from "./ui";

function requiredElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element;
}

const canvas = requiredElement<HTMLCanvasElement>("#game-canvas");

const ui = new GameUiController(
  {
    shipGrid: requiredElement<HTMLDivElement>("#ship-grid"),
    shipDescription: requiredElement<HTMLParagraphElement>("#ship-description"),
    selectionOverlay: requiredElement<HTMLElement>("#selection-overlay"),
    statusOverlay: requiredElement<HTMLElement>("#status-overlay"),
    statusKicker: requiredElement<HTMLParagraphElement>("#status-kicker"),
    statusTitle: requiredElement<HTMLHeadingElement>("#status-title"),
    statusCopy: requiredElement<HTMLParagraphElement>("#status-copy"),
    launchButton: requiredElement<HTMLButtonElement>("#launch-button"),
    resumeButton: requiredElement<HTMLButtonElement>("#resume-button"),
    newFlightButton: requiredElement<HTMLButtonElement>("#new-flight-button"),
    pauseButton: requiredElement<HTMLButtonElement>("#pause-button"),
    pauseLabel: requiredElement<HTMLSpanElement>("#pause-label"),
    muteButton: requiredElement<HTMLButtonElement>("#mute-button"),
    muteLabel: requiredElement<HTMLSpanElement>("#mute-label"),
    hangar: requiredElement<HTMLElement>("#hangar"),
    weaponGrid: requiredElement<HTMLDivElement>("#weapon-grid"),
    repairButton: requiredElement<HTMLButtonElement>("#repair-button"),
    repairLabel: requiredElement<HTMLSpanElement>("#repair-label"),
    quickActionValue: requiredElement<HTMLElement>("#quick-action-value"),
    quickModeButtons: Array.from(
      document.querySelectorAll<HTMLButtonElement>(".quick-mode-button"),
    ),
    healthFill: requiredElement<HTMLDivElement>("#health-fill"),
    healthValue: requiredElement<HTMLElement>("#health-value"),
    creditsValue: requiredElement<HTMLElement>("#credits-value"),
    waveValue: requiredElement<HTMLElement>("#wave-value"),
    scoreValue: requiredElement<HTMLElement>("#score-value"),
    timeValue: requiredElement<HTMLElement>("#time-value"),
  },
  SHIPS,
);

const game = new Game(canvas, {
  onStateChange: (state, snapshot) => ui.updateState(state, snapshot),
  onSnapshot: (snapshot, shop) => ui.updateSnapshot(snapshot, shop),
});

ui.attach(game);

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) {
    ui.dispose();
    game.dispose();
  }
});
