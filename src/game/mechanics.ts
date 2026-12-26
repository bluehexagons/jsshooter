import { type Point, Vector } from "./vector";

export interface SegmentHit {
  fraction: number;
  normal: Vector;
}

const HIT_EPSILON = 1e-9;

export function advanceCooldown(current: number, delta: number): number {
  return Math.max(0, current - delta);
}

export function usesFallbackCannon(mountedWeaponCount: number): boolean {
  return mountedWeaponCount === 0;
}

export function transformLocalPoint(origin: Point, angle: number, offset: Point): Vector {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return new Vector(
    origin.x + offset.x * cosine - offset.y * sine,
    origin.y + offset.x * sine + offset.y * cosine,
  );
}

export function segmentCircleHitFraction(
  start: Point,
  end: Point,
  center: Point,
  radius: number,
): number | null {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const offsetX = start.x - center.x;
  const offsetY = start.y - center.y;
  const a = dx * dx + dy * dy;

  if (a === 0) {
    return offsetX * offsetX + offsetY * offsetY <= radius * radius ? 0 : null;
  }

  const c = offsetX * offsetX + offsetY * offsetY - radius * radius;
  if (c <= 0) {
    return 0;
  }
  const b = 2 * (offsetX * dx + offsetY * dy);
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) {
    return null;
  }
  const root = Math.sqrt(discriminant);
  const entry = (-b - root) / (2 * a);
  const exit = (-b + root) / (2 * a);
  if (entry >= 0 && entry <= 1) {
    return entry;
  }
  return exit >= 0 && exit <= 1 ? exit : null;
}

export function segmentCircleHit(
  start: Point,
  end: Point,
  center: Point,
  radius: number,
): SegmentHit | null {
  const fraction = segmentCircleHitFraction(start, end, center, radius);
  if (fraction === null) {
    return null;
  }
  const hitX = start.x + (end.x - start.x) * fraction;
  const hitY = start.y + (end.y - start.y) * fraction;
  let nx = hitX - center.x;
  let ny = hitY - center.y;
  let length = Math.hypot(nx, ny);
  if (length === 0) {
    nx = start.x - end.x;
    ny = start.y - end.y;
    length = Math.hypot(nx, ny);
  }
  const normal = length > 0 ? new Vector(nx / length, ny / length) : new Vector();
  return { fraction, normal };
}

export function segmentRectangleHitFraction(
  start: Point,
  end: Point,
  center: Point,
  halfWidth: number,
  halfHeight: number,
): number | null {
  return segmentRectangleHit(start, end, center, halfWidth, halfHeight)?.fraction ?? null;
}

export function segmentRectangleHit(
  start: Point,
  end: Point,
  center: Point,
  halfWidth: number,
  halfHeight: number,
): SegmentHit | null {
  let entry = 0;
  let exit = 1;
  let normalX = 0;
  let normalY = 0;

  const dx = end.x - start.x;
  const minX = center.x - halfWidth;
  const maxX = center.x + halfWidth;
  if (Math.abs(dx) < Number.EPSILON) {
    if (start.x < minX || start.x > maxX) {
      return null;
    }
  } else {
    const invDx = 1 / dx;
    const t1 = (minX - start.x) * invDx;
    const t2 = (maxX - start.x) * invDx;
    const nearX = t1 < t2 ? t1 : t2;
    const farX = t1 < t2 ? t2 : t1;
    const nearNormalX = dx > 0 ? -1 : 1;
    if (nearX > entry + HIT_EPSILON) {
      entry = nearX;
      normalX = nearNormalX;
      normalY = 0;
    } else if (nearX >= 0 && Math.abs(nearX - entry) <= HIT_EPSILON) {
      normalX += nearNormalX;
    }
    if (farX < exit) {
      exit = farX;
    }
    if (entry > exit) {
      return null;
    }
  }

  const dy = end.y - start.y;
  const minY = center.y - halfHeight;
  const maxY = center.y + halfHeight;
  if (Math.abs(dy) < Number.EPSILON) {
    if (start.y < minY || start.y > maxY) {
      return null;
    }
  } else {
    const invDy = 1 / dy;
    const t1 = (minY - start.y) * invDy;
    const t2 = (maxY - start.y) * invDy;
    const nearY = t1 < t2 ? t1 : t2;
    const farY = t1 < t2 ? t2 : t1;
    const nearNormalY = dy > 0 ? -1 : 1;
    if (nearY > entry + HIT_EPSILON) {
      entry = nearY;
      normalX = 0;
      normalY = nearNormalY;
    } else if (nearY >= 0 && Math.abs(nearY - entry) <= HIT_EPSILON) {
      normalY += nearNormalY;
    }
    if (farY < exit) {
      exit = farY;
    }
    if (entry > exit) {
      return null;
    }
  }

  if (entry < 0 || entry > 1) {
    return null;
  }

  let length = Math.hypot(normalX, normalY);
  if (length === 0) {
    normalX = start.x - end.x;
    normalY = start.y - end.y;
    length = Math.hypot(normalX, normalY);
  }
  const normal = length > 0 ? new Vector(normalX / length, normalY / length) : new Vector();
  return { fraction: entry, normal };
}

export function reflectVector(velocity: Point, normal: Point): Vector {
  const length = Math.hypot(normal.x, normal.y);
  const ux = length > 0 ? normal.x / length : 0;
  const uy = length > 0 ? normal.y / length : 0;
  const projection = velocity.x * ux + velocity.y * uy;
  return new Vector(
    velocity.x - 2 * projection * ux,
    velocity.y - 2 * projection * uy,
  );
}

export function rectangleCircleOverlap(
  rectangleCenter: Point,
  halfWidth: number,
  halfHeight: number,
  circleCenter: Point,
  radius: number,
): boolean {
  const closestX = Math.max(
    rectangleCenter.x - halfWidth,
    Math.min(circleCenter.x, rectangleCenter.x + halfWidth),
  );
  const closestY = Math.max(
    rectangleCenter.y - halfHeight,
    Math.min(circleCenter.y, rectangleCenter.y + halfHeight),
  );
  const dx = circleCenter.x - closestX;
  const dy = circleCenter.y - closestY;
  return dx * dx + dy * dy <= radius * radius;
}
