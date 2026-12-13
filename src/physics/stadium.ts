import type { Vec3 } from './types';

export interface OverPocket {
  /** ポケット中心角度（ラジアン、+X基準のatan2(z, x)） */
  centerAngle: number;
  /** 開口の半角（ラジアン） */
  halfAngle: number;
}

/**
 * すり鉢スタジアムの物理・描画共通定数
 * AGENTS.md 3.2: 物理計算と Three.js スタジアム生成メッシュで 100% 一致させる
 */
export const STADIUM_CONFIG = {
  /** すり鉢関数 y = k * r^2 の係数 k */
  bowlK: 0.042,
  /** すり鉢の内側半径（外周壁の内径） */
  bowlRadius: 6.2,
  /** 外周壁の高さ（すり鉢外縁からの立ち上がり） */
  wallHeight: 1.05,
  /** 外周壁の厚み */
  wallThickness: 0.45,
  /** 加速レール（エクストリームゾーン）内側半径 */
  railInnerRadius: 4.55,
  /** 加速レール外側半径 */
  railOuterRadius: 5.75,
  /** オーバーフィニッシュ判定半径 */
  overRadius: 6.65,
  /** 場外ポケットの床高さ */
  pocketFloorY: -1.6,
  /** オーバーポケット配置（対称2箇所: 左右やや斜め上・下） */
  pockets: [
    { centerAngle: -Math.PI * 0.25, halfAngle: 0.24 },
    { centerAngle: Math.PI * 0.75, halfAngle: 0.24 },
  ] as readonly OverPocket[],
} as const;

/**
 * すり鉢表面の高さ y = k * r^2
 */
export function getStadiumHeight(r: number): number {
  const clampedR = Math.min(r, STADIUM_CONFIG.bowlRadius);
  return STADIUM_CONFIG.bowlK * clampedR * clampedR;
}

/**
 * 座標 (x, z) におけるスタジアム表面の高さ
 */
export function getStadiumHeightAt(x: number, z: number): number {
  return getStadiumHeight(Math.hypot(x, z));
}

/**
 * 座標 (x, z) におけるすり鉢表面の単位法線ベクトル（上向き）
 * y = k * (x^2 + z^2) より ∂y/∂x = 2kx, ∂y/∂z = 2kz
 */
export function getStadiumNormalAt(x: number, z: number): Vec3 {
  const r = Math.hypot(x, z);
  const clampedFactor = r > STADIUM_CONFIG.bowlRadius && r > 0 ? STADIUM_CONFIG.bowlRadius / r : 1;
  const cx = x * clampedFactor;
  const cz = z * clampedFactor;
  const nx = -2 * STADIUM_CONFIG.bowlK * cx;
  const ny = 1;
  const nz = -2 * STADIUM_CONFIG.bowlK * cz;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  return {
    x: nx * invLen,
    y: ny * invLen,
    z: nz * invLen,
  };
}

/**
 * 角度差を [-PI, PI] に正規化
 */
export function normalizeAngleDiff(a: number, b: number): number {
  let diff = a - b;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

/**
 * 指定角度がオーバーポケット開口部内にあるか判定
 */
export function isAngleInOverPocket(angleRad: number): boolean {
  for (const pocket of STADIUM_CONFIG.pockets) {
    if (Math.abs(normalizeAngleDiff(angleRad, pocket.centerAngle)) <= pocket.halfAngle) {
      return true;
    }
  }
  return false;
}
