import {
  WEAPONS,
  type WeaponDefinition,
  weaponMaxDurability,
  WORLD_WIDTH,
} from "./config";
import { wireFragmentOpacity } from "./destruction";
import { effectOpacity, type ParticleKind, wrappedParallaxX } from "./effects";
import { ENEMIES } from "./enemies";
import type {
  BackdropDebris,
  Enemy,
  Player,
  RenderFrameState,
  Star,
  WeaponMount,
} from "./types";
import { clamp, type Point } from "./vector";
import { pulseClipSize, pulseReloadTime, shellAngles, weaponCooldown } from "./weapons";

export class GameRenderer {
  public constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly context: CanvasRenderingContext2D,
  ) {}

  public render(frame: RenderFrameState): void {
    const context = this.context;
    const scale = this.canvas.width / WORLD_WIDTH;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, WORLD_WIDTH, frame.worldHeight);
    this.renderBackground(frame);
    this.renderParticles(frame, ["smoke", "glow"]);

    for (const projectile of frame.projectiles) {
      context.shadowColor = projectile.color;
      context.shadowBlur = projectile.friendly ? 12 : 8;
      if (projectile.beamLength > 0) {
        const speed = projectile.velocity.length;
        const scaleTrail = speed > 0 ? projectile.beamLength / speed : 0;
        context.beginPath();
        context.moveTo(projectile.position.x, projectile.position.y);
        context.lineTo(
          projectile.position.x - projectile.velocity.x * scaleTrail,
          projectile.position.y - projectile.velocity.y * scaleTrail,
        );
        context.strokeStyle = projectile.color;
        context.lineWidth = projectile.radius;
        context.stroke();
      } else {
        context.beginPath();
        context.arc(
          projectile.position.x,
          projectile.position.y,
          projectile.radius,
          0,
          Math.PI * 2,
        );
        context.fillStyle = projectile.color;
        context.fill();
      }
    }
    context.shadowBlur = 0;

    for (const enemy of frame.enemies) {
      this.renderEnemy(enemy);
    }
    if (frame.player && (frame.state === "playing" || frame.state === "paused")) {
      this.renderPlayer(frame.player, frame.aim, frame.elapsed);
    }
    this.renderWireFragments(frame);
    this.renderParticles(frame, ["spark", "ring"]);

    if (frame.screenFlash > 0) {
      context.fillStyle = `rgba(255, 55, 88, ${frame.screenFlash * 0.17})`;
      context.fillRect(0, 0, WORLD_WIDTH, frame.worldHeight);
    }
  }

  private renderBackground(frame: RenderFrameState): void {
    const context = this.context;
    const backgroundTime = frame.player ? frame.elapsed : frame.time;
    const playerParallaxY = frame.player
      ? frame.player.position.y - frame.worldHeight / 2
      : 0;
    const gradient = context.createLinearGradient(0, 0, WORLD_WIDTH, frame.worldHeight);
    gradient.addColorStop(0, "#050d1b");
    gradient.addColorStop(0.55, "#030914");
    gradient.addColorStop(1, "#090713");
    context.fillStyle = gradient;
    context.fillRect(0, 0, WORLD_WIDTH, frame.worldHeight);

    for (const nebula of frame.nebulas) {
      const centerX = wrappedParallaxX(
        nebula.x,
        backgroundTime,
        2 + nebula.depth * 9,
        WORLD_WIDTH,
        nebula.radius,
      );
      const centerY =
        nebula.yRatio * frame.worldHeight - playerParallaxY * nebula.depth * 0.08;
      const span = WORLD_WIDTH + nebula.radius * 2;
      for (const copyX of [centerX - span, centerX, centerX + span]) {
        if (copyX + nebula.radius < 0 || copyX - nebula.radius > WORLD_WIDTH) {
          continue;
        }
        const haze = context.createRadialGradient(
          copyX,
          centerY,
          0,
          copyX,
          centerY,
          nebula.radius,
        );
        haze.addColorStop(0, `rgba(${nebula.color}, ${0.08 + nebula.depth * 0.08})`);
        haze.addColorStop(0.45, `rgba(${nebula.color}, 0.035)`);
        haze.addColorStop(1, `rgba(${nebula.color}, 0)`);
        context.fillStyle = haze;
        context.fillRect(
          copyX - nebula.radius,
          centerY - nebula.radius,
          nebula.radius * 2,
          nebula.radius * 2,
        );
      }
    }

    this.renderStarLayer(frame.stars, frame.state, backgroundTime, playerParallaxY, 0, 0.55);
    this.renderBackdropDebris(frame.backdropDebris, playerParallaxY);

    const moonX = wrappedParallaxX(980, backgroundTime, 3.2, WORLD_WIDTH, 190);
    context.save();
    context.strokeStyle = "rgba(133, 117, 188, 0.075)";
    context.lineWidth = 2;
    context.beginPath();
    context.arc(moonX, frame.worldHeight * 0.2, 145, Math.PI * 0.72, Math.PI * 1.64);
    context.stroke();
    context.strokeStyle = "rgba(73, 128, 158, 0.045)";
    context.lineWidth = 8;
    context.beginPath();
    context.arc(moonX + 8, frame.worldHeight * 0.2, 128, Math.PI * 0.72, Math.PI * 1.64);
    context.stroke();
    context.restore();

    context.strokeStyle = "rgba(61, 227, 255, 0.055)";
    context.lineWidth = 1;
    const drift = frame.player ? frame.elapsed * 38 : frame.time * 8;
    const gridOffset = drift % 80;
    context.beginPath();
    for (let x = -gridOffset; x < WORLD_WIDTH; x += 80) {
      context.moveTo(x, 0);
      context.lineTo(x, frame.worldHeight);
    }
    for (let y = 40; y < frame.worldHeight; y += 80) {
      context.moveTo(0, y);
      context.lineTo(WORLD_WIDTH, y);
    }
    context.stroke();

    this.renderStarLayer(frame.stars, frame.state, backgroundTime, playerParallaxY, 0.55, 1.01);
    context.globalAlpha = 1;
  }

  private renderStarLayer(
    stars: readonly Star[],
    state: RenderFrameState["state"],
    time: number,
    playerParallaxY: number,
    minimumDepth: number,
    maximumDepth: number,
  ): void {
    const context = this.context;
    const motionStreaks = state === "playing" || state === "destroyed";
    for (const star of stars) {
      if (star.depth < minimumDepth || star.depth >= maximumDepth) {
        continue;
      }
      const twinkle = 0.78 + Math.sin(time * (0.7 + star.depth) + star.twinkle) * 0.22;
      context.globalAlpha = (0.16 + star.depth * 0.68) * twinkle;
      context.fillStyle = star.depth > 0.75 ? "#9aefff" : "#b9c9da";
      const y = star.y - playerParallaxY * star.depth * 0.025;
      const streak = motionStreaks ? 0.5 + star.depth * 3.5 : star.size;
      context.fillRect(star.x - streak, y, streak + star.size, star.size);
    }
    context.globalAlpha = 1;
  }

  private renderBackdropDebris(
    backdropDebris: readonly BackdropDebris[],
    playerParallaxY: number,
  ): void {
    const context = this.context;
    for (const debris of backdropDebris) {
      context.save();
      context.translate(debris.x, debris.y - playerParallaxY * debris.depth * 0.045);
      context.rotate(debris.rotation);
      context.globalAlpha = 0.025 + debris.depth * 0.065;
      context.strokeStyle = "#8191b8";
      context.lineWidth = 1;
      this.tracePolygon(debris.vertices);
      context.stroke();
      context.beginPath();
      context.moveTo(-debris.size * 0.35, 0);
      context.lineTo(debris.size * 0.45, 0);
      context.stroke();
      context.restore();
    }
  }

  private renderParticles(frame: RenderFrameState, kinds: readonly ParticleKind[]): void {
    const context = this.context;
    for (const particle of frame.particles) {
      if (!kinds.includes(particle.kind)) {
        continue;
      }
      const opacity = effectOpacity(particle);
      if (opacity <= 0) {
        continue;
      }
      context.save();
      context.translate(particle.position.x, particle.position.y);
      context.rotate(particle.rotation);
      context.globalAlpha = opacity;
      context.fillStyle = particle.color;
      context.strokeStyle = particle.color;
      if (particle.kind === "spark") {
        const streak = Math.min(18, 3 + particle.velocity.length * 0.035);
        context.shadowColor = particle.color;
        context.shadowBlur = 5;
        context.lineWidth = Math.max(1, particle.size);
        context.beginPath();
        context.moveTo(-streak, 0);
        context.lineTo(particle.size, 0);
        context.stroke();
      } else if (particle.kind === "ring") {
        context.lineWidth = Math.max(1, 3 * opacity);
        context.beginPath();
        context.arc(0, 0, particle.size, 0, Math.PI * 2);
        context.stroke();
      } else {
        context.shadowColor = particle.color;
        context.shadowBlur = particle.kind === "glow" ? particle.size * 1.2 : 0;
        context.beginPath();
        context.arc(0, 0, particle.size, 0, Math.PI * 2);
        context.fill();
      }
      context.restore();
    }
    context.globalAlpha = 1;
    context.shadowBlur = 0;
  }

  private renderWireFragments(frame: RenderFrameState): void {
    const context = this.context;
    for (const fragment of frame.wireFragments) {
      const opacity = wireFragmentOpacity(fragment);
      if (opacity <= 0) {
        continue;
      }
      context.save();
      context.translate(fragment.position.x, fragment.position.y);
      context.rotate(fragment.rotation);
      context.globalAlpha = opacity;
      context.strokeStyle = fragment.color;
      context.shadowColor = fragment.color;
      context.shadowBlur = 4 + opacity * 7;
      context.lineWidth = fragment.lineWidth;
      context.beginPath();
      context.moveTo(fragment.start.x, fragment.start.y);
      context.lineTo(fragment.end.x, fragment.end.y);
      context.stroke();
      context.restore();
    }
    context.globalAlpha = 1;
    context.shadowBlur = 0;
  }

  private renderPlayer(player: Player, aim: Point, animationTime: number): void {
    const context = this.context;
    const blinking = player.invulnerable > 0 && Math.floor(animationTime * 14) % 2 === 0;
    context.save();
    context.translate(player.position.x, player.position.y);
    context.rotate(player.angle);
    context.globalAlpha = blinking ? 0.42 : 1;
    context.strokeStyle = "#3de3ff";
    context.fillStyle = "rgba(61, 227, 255, 0.08)";
    context.shadowColor = "#3de3ff";
    context.shadowBlur = 15;
    context.lineWidth = 2;
    this.tracePolygon(player.ship.shape);
    context.fill();
    context.stroke();
    this.traceSegments(player.ship.details);

    const flameFlicker = 0.5 + 0.5 * Math.sin(animationTime * 48 + player.position.x * 0.13);
    context.beginPath();
    context.moveTo(player.tailX, -4);
    context.lineTo(player.tailX - 10 - flameFlicker * 8, 0);
    context.lineTo(player.tailX, 4);
    context.strokeStyle = "#70f0b1";
    context.stroke();
    context.restore();

    for (const mount of player.weapons) {
      this.renderWeaponMount(player, mount, animationTime);
    }

    context.strokeStyle = "rgba(61, 227, 255, 0.2)";
    context.lineWidth = 1;
    context.setLineDash([4, 8]);
    context.beginPath();
    context.moveTo(player.position.x, player.position.y);
    context.lineTo(aim.x, aim.y);
    context.stroke();
    context.setLineDash([]);

    context.beginPath();
    context.arc(aim.x, aim.y, 9, 0, Math.PI * 2);
    context.moveTo(aim.x - 14, aim.y);
    context.lineTo(aim.x - 5, aim.y);
    context.moveTo(aim.x + 5, aim.y);
    context.lineTo(aim.x + 14, aim.y);
    context.strokeStyle = "rgba(216, 251, 255, 0.72)";
    context.stroke();
  }

  private renderWeaponMount(player: Player, mount: WeaponMount, time: number): void {
    const context = this.context;
    const definition = WEAPONS[mount.id];
    const position = mount.worldPosition;
    const maximum = weaponMaxDurability(definition, mount.level);
    const damaged = mount.health < maximum;
    const blinking = mount.hitFlash > 0 && Math.floor(time * 18) % 2 === 0;

    if (definition.movement) {
      context.save();
      context.strokeStyle = `${definition.color}2e`;
      context.lineWidth = 1;
      context.setLineDash([3, 6]);
      context.beginPath();
      context.moveTo(player.position.x, player.position.y);
      context.lineTo(position.x, position.y);
      context.stroke();
      context.restore();
    }

    context.save();
    context.translate(position.x, position.y);
    context.rotate(mount.facingAngle);
    const recoilOffset =
      definition.recoilDistance * Math.sin((mount.feedback.recoil * Math.PI) / 2);
    context.translate(-recoilOffset, 0);
    context.strokeStyle = blinking ? "#ffffff" : definition.color;
    context.fillStyle = `${definition.color}18`;
    context.shadowColor = definition.color;
    context.shadowBlur = blinking ? 18 : 9;
    context.lineWidth = 1.7;
    this.tracePolygon(definition.shape);
    context.fill();
    context.stroke();
    this.traceSegments(definition.details);
    this.renderWeaponMechanism(mount, definition);
    this.renderMuzzleFlash(mount, definition);
    context.restore();

    if (damaged || mount.hitFlash > 0) {
      const width = definition.collisionRadius * 2;
      const ratio = clamp(mount.health / maximum, 0, 1);
      context.fillStyle = "rgba(255,255,255,0.12)";
      context.fillRect(
        position.x - width / 2,
        position.y - definition.collisionRadius - 8,
        width,
        2,
      );
      context.fillStyle = ratio < 0.3 ? "#ff5c75" : definition.color;
      context.fillRect(
        position.x - width / 2,
        position.y - definition.collisionRadius - 8,
        width * ratio,
        2,
      );
    }
  }

  private renderWeaponMechanism(
    mount: WeaponMount,
    definition: WeaponDefinition,
  ): void {
    const context = this.context;
    context.save();
    switch (mount.id) {
      case "rapid":
      case "rapid2": {
        const side = mount.id === "rapid" ? -1 : 1;
        const boltX = 5 - mount.feedback.recoil * 8;
        context.beginPath();
        context.moveTo(boltX - 5, side * 2.5);
        context.lineTo(boltX + 3, side * 2.5);
        context.lineWidth = 2.5;
        context.stroke();
        break;
      }
      case "fan": {
        const barrelAngle = Math.sin(mount.phase) * 0.68;
        context.beginPath();
        context.moveTo(-3, 0);
        context.lineTo(Math.cos(barrelAngle) * 17, Math.sin(barrelAngle) * 17);
        context.lineWidth = 1.5 + mount.feedback.activity;
        context.stroke();
        break;
      }
      case "pulse": {
        const clipCharge = (mount.clipAmmo ?? 0) / pulseClipSize(mount.level);
        const reloadRemaining = clamp(
          (mount.cooldown - definition.cooldown) / pulseReloadTime(mount.level),
          0,
          1,
        );
        const visibleCharge = clipCharge * (1 - reloadRemaining);
        context.beginPath();
        context.moveTo(-6, 0);
        context.lineTo(-6 + 22 * visibleCharge, 0);
        context.lineWidth = 3.5;
        context.stroke();
        context.beginPath();
        context.arc(4, 0, 3 + visibleCharge * 4, 0, Math.PI * 2);
        context.lineWidth = 1;
        context.stroke();
        break;
      }
      case "spray": {
        const barrelCount = 5 + mount.level * 2;
        const activeBarrel =
          ((Math.floor(mount.phase) - 1) % barrelCount + barrelCount) % barrelCount;
        for (let barrel = 0; barrel < barrelCount; barrel += 1) {
          const arc = barrelCount === 1 ? 0 : barrel / (barrelCount - 1) - 0.5;
          const angle = (arc * (140 * Math.PI)) / 180;
          context.globalAlpha = barrel === activeBarrel ? 1 : 0.4;
          context.lineWidth = barrel === activeBarrel ? 2.5 : 1;
          context.beginPath();
          context.moveTo(-2, 0);
          context.lineTo(Math.cos(angle) * 15, Math.sin(angle) * 15);
          context.stroke();
        }
        break;
      }
      case "laser": {
        const capacitor = mount.burstShots / 30;
        context.fillStyle = definition.color;
        context.globalAlpha = 0.25 + capacitor * 0.65;
        context.fillRect(-9, -3, 17 * capacitor, 6);
        context.beginPath();
        context.arc(4, 0, 4 + capacitor * 3, 0, Math.PI * 2);
        context.lineWidth = 1 + capacitor * 1.5;
        context.stroke();
        break;
      }
      case "orbit":
        context.rotate(mount.motionPhase * 1.8);
        context.beginPath();
        context.moveTo(-7, -7);
        context.lineTo(7, 7);
        context.moveTo(7, -7);
        context.lineTo(-7, 7);
        context.lineWidth = 1 + mount.feedback.activity;
        context.stroke();
        break;
      case "drone": {
        const wingFlex = Math.sin(mount.motionPhase * 2) * 2;
        context.beginPath();
        context.moveTo(-5, -4);
        context.lineTo(-9, -10 - wingFlex);
        context.moveTo(-5, 4);
        context.lineTo(-9, 10 + wingFlex);
        context.stroke();
        context.beginPath();
        context.arc(7, 0, 2.5 + mount.feedback.activity, 0, Math.PI * 2);
        context.fillStyle = definition.color;
        context.globalAlpha = 0.45 + mount.feedback.activity * 0.5;
        context.fill();
        break;
      }
      case "blade": {
        const sweepEnergy = 0.35 + Math.abs(Math.cos(mount.motionPhase)) * 0.65;
        context.beginPath();
        context.moveTo(-16, -2);
        context.lineTo(22, 0);
        context.lineTo(-16, 2);
        context.globalAlpha = sweepEnergy;
        context.lineWidth = 1.5 + mount.feedback.activity * 2;
        context.stroke();
        break;
      }
      case "rail": {
        const charge = clamp(
          1 - mount.cooldown / weaponCooldown(definition, mount.level),
          0,
          1,
        );
        const railSpread = 3 + charge * 2;
        context.beginPath();
        context.moveTo(-10, -railSpread);
        context.lineTo(18, -railSpread);
        context.moveTo(-10, railSpread);
        context.lineTo(18, railSpread);
        context.stroke();
        context.beginPath();
        context.moveTo(-10, 0);
        context.lineTo(-10 + 30 * charge, 0);
        context.lineWidth = 2.5;
        context.stroke();
        break;
      }
      case "flak": {
        const chamberRadius = 4 + mount.feedback.activity * 4;
        context.beginPath();
        context.arc(1, 0, chamberRadius, 0, Math.PI * 2);
        context.lineWidth = 1 + mount.feedback.activity * 1.5;
        context.stroke();
        break;
      }
      case "shell":
      case "shell2": {
        const barrelLength = 15 - mount.feedback.recoil * 3;
        context.beginPath();
        for (const angle of shellAngles(mount.id, mount.level)) {
          context.moveTo(Math.cos(angle) * 2, Math.sin(angle) * 2);
          context.lineTo(Math.cos(angle) * barrelLength, Math.sin(angle) * barrelLength);
        }
        context.lineWidth = 1.5;
        context.stroke();
        break;
      }
    }
    context.restore();
  }

  private renderMuzzleFlash(mount: WeaponMount, definition: WeaponDefinition): void {
    if (mount.feedback.muzzleFlashes.length === 0) {
      return;
    }
    const context = this.context;
    for (const flash of mount.feedback.muzzleFlashes) {
      const length = definition.muzzleFlashSize * (0.55 + flash.intensity * 0.45);
      const width = 2 + definition.muzzleFlashSize * 0.28 * flash.intensity;
      context.save();
      context.rotate(flash.angle);
      context.translate(definition.muzzleOffset.x, definition.muzzleOffset.y);
      context.globalAlpha = 0.35 + flash.intensity * 0.65;
      context.fillStyle = "#ffffff";
      context.beginPath();
      context.moveTo(0, 0);
      context.lineTo(length, -width);
      context.lineTo(length * 0.65, 0);
      context.lineTo(length, width);
      context.closePath();
      context.fill();
      context.strokeStyle = definition.color;
      context.lineWidth = 1.25;
      context.stroke();
      context.restore();
    }
  }

  private renderEnemy(enemy: Enemy): void {
    const context = this.context;
    const definition = ENEMIES[enemy.kind];
    const color = enemy.hitFlash > 0 ? "#fff4f6" : definition.color;
    context.save();
    context.translate(enemy.position.x, enemy.position.y);
    context.rotate(enemy.kind === "eagle" ? enemy.velocity.angle : Math.PI);
    context.strokeStyle = color;
    context.fillStyle =
      enemy.kind === "boss"
        ? "rgba(255, 199, 102, 0.06)"
        : "rgba(255, 92, 117, 0.055)";
    context.shadowColor = color;
    context.shadowBlur = enemy.kind === "boss" ? 20 : 9;
    context.lineWidth = enemy.kind === "boss" ? 2.5 : 1.5;

    this.tracePolygon(definition.shape);
    context.fill();
    context.stroke();
    this.traceSegments(definition.details);
    if (enemy.kind === "boss") {
      context.rotate(-enemy.age * 0.7);
      context.beginPath();
      context.arc(0, 0, enemy.radius * 0.55, 0, Math.PI * 2);
      context.stroke();
    }
    context.restore();

    if (enemy.kind === "boss") {
      const width = 300;
      const ratio = clamp(enemy.health / enemy.maxHealth, 0, 1);
      context.fillStyle = "rgba(255,255,255,0.09)";
      context.fillRect(WORLD_WIDTH / 2 - width / 2, 24, width, 5);
      context.fillStyle = "#ffc766";
      context.fillRect(WORLD_WIDTH / 2 - width / 2, 24, width * ratio, 5);
    }
  }

  private tracePolygon(points: readonly Point[]): void {
    const first = points[0];
    if (!first) {
      return;
    }
    this.context.beginPath();
    this.context.moveTo(first.x, first.y);
    for (let index = 1; index < points.length; index += 1) {
      const point = points[index];
      if (point) {
        this.context.lineTo(point.x, point.y);
      }
    }
    this.context.closePath();
  }

  private traceSegments(segments: readonly (readonly [Point, Point])[]): void {
    if (segments.length === 0) {
      return;
    }
    this.context.beginPath();
    for (const [start, end] of segments) {
      this.context.moveTo(start.x, start.y);
      this.context.lineTo(end.x, end.y);
    }
    this.context.stroke();
  }
}
