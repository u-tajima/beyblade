import type { Vec3 } from './types';

export interface OverPocket {
  /** ポケット中心角度（ラジアン、+X基準のatan2(z, x)） */
  centerAngle: number;
  /** 開口の半角（ラジアン） */
  halfAngle: number;
}

/**
 * 複合バンク型エクストリームスタジアムの物理・描画共通定数
 * AGENTS.md 3.2: 物理計算と Three.js スタジアム生成メッシュで 100% 一致させる
 *
 * 3ゾーン断面設計:
 * - Zone 1 (0 .. centerRadius): 緩やかなセンターバトル皿（中央で連撃が絡みやすい）
 * - Zone 2 (centerRadius .. railInnerRadius): 標準すり鉢スロープ（花びら軌道を生む）
 * - Zone 3 (railInnerRadius .. bowlRadius): 外周ハイバンク＆X-LINE（急勾配で場外粘り＆超加速）
 */
export const STADIUM_CONFIG = {
  /** センター皿の曲率係数 */
  centerBowlK: 0.026,
  /** センター皿の半径 */
  centerRadius: 1.9,
  /** 中間スロープの追加曲率係数 */
  midSlopeK: 0.028,
  /** 外周ハイバンクの追加曲率係数（外周へ吹っ飛ばされても急斜面で踏みとどまりやすい） */
  outerBankK: 0.105,
  /** 後方互換用代表値 */
  bowlK: 0.042,
  /** すり鉢の内側半径（外周壁の内径） */
  bowlRadius: 6.2,
  /** 外周壁の高さ（すり鉢外縁からの立ち上がり・返しリム付き） */
  wallHeight: 1.18,
  /** 外周壁の厚み */
  wallThickness: 0.48,
  /** 加速レール（エクストリームライン）内側半径 */
  railInnerRadius: 4.55,
  /** 加速レール外側半径 */
  railOuterRadius: 5.8,
  /** X-DASH 吸着走行半径 */
  xLineTrackRadius: 5.2,
  /** オーバーポケット入り口のリップ（段差）高さ */
  pocketLipHeight: 0.28,
  /** オーバーフィニッシュ判定半径 */
  overRadius: 6.72,
  /** 場外ポケットの床高さ */
  pocketFloorY: -1.65,
  /** オーバーポケット配置（対称2箇所: 引き締まった狙撃ゾーン 約22°×2） */
  pockets: [
    { centerAngle: -Math.PI * 0.25, halfAngle: 0.19 },
    { centerAngle: Math.PI * 0.75, halfAngle: 0.19 },
  ] as readonly OverPocket[],
} as const;

/**
 * 複合バンク型すり鉢表面の高さ y(r)（C1連続）
 */
export function getStadiumHeight(r: number): number {
  const cr = Math.min(Math.max(0, r), STADIUM_CONFIG.bowlRadius);
  let y = STADIUM_CONFIG.centerBowlK * cr * cr;
  if (cr > STADIUM_CONFIG.centerRadius) {
    const dm = cr - STADIUM_CONFIG.centerRadius;
    y += STADIUM_CONFIG.midSlopeK * dm * dm;
  }
  if (cr > STADIUM_CONFIG.railInnerRadius) {
    const db = cr - STADIUM_CONFIG.railInnerRadius;
    y += STADIUM_CONFIG.outerBankK * db * db;
  }
  return y;
}

/**
 * 複合バンク型すり鉢表面の半径方向勾配 dy/dr（解析微分）
 */
export function getStadiumSlope(r: number): number {
  const cr = Math.min(Math.max(0, r), STADIUM_CONFIG.bowlRadius);
  let dyDr = 2 * STADIUM_CONFIG.centerBowlK * cr;
  if (cr > STADIUM_CONFIG.centerRadius) {
    dyDr += 2 * STADIUM_CONFIG.midSlopeK * (cr - STADIUM_CONFIG.centerRadius);
  }
  if (cr > STADIUM_CONFIG.railInnerRadius) {
    dyDr += 2 * STADIUM_CONFIG.outerBankK * (cr - STADIUM_CONFIG.railInnerRadius);
  }
  return dyDr;
}

/**
 * 座標 (x, z) におけるスタジアム表面の高さ
 */
export function getStadiumHeightAt(x: number, z: number): number {
  return getStadiumHeight(Math.hypot(x, z));
}

/**
 * 座標 (x, z) におけるすり鉢表面の単位法線ベクトル（上向き）
 */
export function getStadiumNormalAt(x: number, z: number): Vec3 {
  const r = Math.hypot(x, z);
  if (r < 1e-5) {
    return { x: 0, y: 1, z: 0 };
  }
  const dyDr = getStadiumSlope(r);
  const ux = x / r;
  const uz = z / r;
  const nx = -dyDr * ux;
  const ny = 1;
  const nz = -dyDr * uz;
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
    if (
      Math.abs(normalizeAngleDiff(angleRad, pocket.centerAngle)) <=
      pocket.halfAngle
    ) {
      return true;
    }
  }
  return false;
}
