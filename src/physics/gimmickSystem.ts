import type {
  AnyGimmickId,
  BeyState,
  BottomGimmickId,
  GimmickSlot,
  GimmickSlotState,
  GimmickTriggerEvent,
  MidGimmickId,
  Vec3,
} from './types';

export interface GimmickMeta {
  readonly id: AnyGimmickId;
  readonly nameJa: string;
  readonly shortLabel: string;
  readonly hint: string;
  readonly maxUses: number;
  readonly durationSec: number;
  readonly cooldownSec: number;
}

/**
 * 中段パーツ専用のわかりやすい切り札スキル（すべて1試合1回限定）
 * 下段（軸先）はアクティブ技を廃止し、太さ・素材の純粋な物理特性で差別化
 */
export const GIMMICK_META: Record<AnyGimmickId, GimmickMeta> = {
  none: {
    id: 'none',
    nameJa: 'なし',
    shortLabel: 'NONE',
    hint: 'パッシブ特性のみ',
    maxUses: 0,
    durationSec: 0,
    cooldownSec: 0,
  },
  overdrive: {
    id: 'overdrive',
    nameJa: 'ターボ加速',
    shortLabel: 'ターボ加速',
    hint: '1回限定：相手へ一気に超高速突撃＆3秒間パワーUP',
    maxUses: 1,
    durationSec: 3.0,
    cooldownSec: 1.0,
  },
  iron_guard: {
    id: 'iron_guard',
    nameJa: '鉄壁ガード',
    shortLabel: '鉄壁ガード',
    hint: '1回限定：吹っ飛び＆バースト70%カット＋急ブレーキ踏ん張り',
    maxUses: 1,
    durationSec: 3.5,
    cooldownSec: 1.0,
  },
  wing_slash: {
    id: 'wing_slash',
    nameJa: '巨大刃展開',
    shortLabel: '巨大刃展開',
    hint: '1回限定：中段ウイングが大きく展開しリーチ＆弾き力大幅UP',
    maxUses: 1,
    durationSec: 4.5,
    cooldownSec: 1.0,
  },
  counter_burst: {
    id: 'counter_burst',
    nameJa: '反撃カウンター',
    shortLabel: '反撃カウンター',
    hint: '1回限定：次の衝突で衝撃を倍返し＆大打ち上げ（スロー中ジャスト強化）',
    maxUses: 1,
    durationSec: 2.5,
    cooldownSec: 1.0,
  },
};

export interface EffectiveBeyModifiers {
  /** 極座標半径への加算（巨大刃展開時 +0.18） */
  radiusBonus: number;
  /** 実効質量倍率（鉄壁ガード時 ×2.4） */
  massMultiplier: number;
  /** 実効摩擦倍率 */
  frictionMultiplier: number;
  /** 傾き復元力倍率 */
  recoveryMultiplier: number;
  /** スタミナ消費倍率 */
  staminaDrainMultiplier: number;
  /** 被弾時バーストダメージ軽減倍率 */
  incomingBurstMultiplier: number;
  /** 被弾時の吹っ飛び軽減倍率（鉄壁ガード時 0.32） */
  knockbackMultiplier: number;
  /** 攻撃時の相手吹っ飛び倍率（ターボ加速・巨大刃展開） */
  attackMultiplier: number;
  /** 鉄壁ガードによる急ブレーキ抵抗 */
  guardBrakeDrag: number;
  /** ターボ加速発動中か */
  overdriveActive: boolean;
  /** 反撃カウンター待機中か */
  recoilActive: boolean;
  /** 反撃カウンターがスロー中ジャスト入力されたか */
  recoilJust: boolean;
}

export function createGimmickSlotState(
  slot: GimmickSlot,
  gimmickId: MidGimmickId | BottomGimmickId,
): GimmickSlotState {
  const meta = GIMMICK_META[gimmickId];
  return {
    slot,
    gimmickId,
    maxUses: meta.maxUses,
    usesLeft: meta.maxUses,
    activeTimer: 0,
    maxDuration: meta.durationSec,
    cooldownTimer: 0,
    toggledAttackMode: true,
    justBoosted: false,
  };
}

/**
 * プレイヤーまたはCPUの中段スキル発動を試みる
 */
export function tryActivateGimmick(
  bey: BeyState,
  slot: GimmickSlot,
  isSlowMotionWindow: boolean,
  elapsed: number,
  outEvents: GimmickTriggerEvent[],
  opponentPos?: Readonly<Vec3>,
): boolean {
  if (slot !== 'mid') return false;
  if (bey.isOut || bey.isStopped || bey.isBursted || bey.isCollapsing) {
    return false;
  }

  const st = bey.gimmicks.mid;
  const meta = GIMMICK_META[st.gimmickId];
  if (st.gimmickId === 'none' || st.usesLeft <= 0 || st.cooldownTimer > 0) {
    return false;
  }
  if (meta.durationSec > 0 && st.activeTimer > 0) {
    return false;
  }

  st.usesLeft -= 1;
  st.cooldownTimer = meta.cooldownSec;
  st.activeTimer = meta.durationSec;

  let isJust = false;
  let label = `${meta.nameJa}!!`;

  if (st.gimmickId === 'overdrive') {
    // ターボ加速：相手（または中央）へ向けて一気に超高速突撃！
    const aimX = opponentPos ? opponentPos.x : 0;
    const aimZ = opponentPos ? opponentPos.z : 0;
    const dx = aimX - bey.pos.x;
    const dz = aimZ - bey.pos.z;
    const dLen = Math.max(1e-4, Math.hypot(dx, dz));
    const boostSpeed = 18.2;
    bey.vel.x = (dx / dLen) * boostSpeed;
    bey.vel.z = (dz / dLen) * boostSpeed;
    bey.knockbackTimer = 0;
    label = 'ターボ加速!!';
  } else if (st.gimmickId === 'iron_guard') {
    // 鉄壁ガード：吹き飛びを急ブレーキで食い止め＆体勢立て直し！
    const r = Math.hypot(bey.pos.x, bey.pos.z);
    if (r > 3.6 || bey.knockbackTimer > 0) {
      isJust = true;
      label = 'ジャスト鉄壁ガード!!';
    } else {
      label = '鉄壁ガード!!';
    }
    bey.vel.x *= 0.24;
    bey.vel.z *= 0.24;
    bey.tilt.x *= 0.3;
    bey.tilt.z *= 0.3;
    bey.tiltVel.x *= 0.2;
    bey.tiltVel.z *= 0.2;
    bey.knockbackTimer = 0;
  } else if (st.gimmickId === 'wing_slash') {
    // 巨大刃展開：中段ウイングが大きく展開してリーチ＆破壊力UP！
    label = '巨大刃展開!!';
  } else if (st.gimmickId === 'counter_burst') {
    // 反撃カウンター：スロー中ジャスト入力なら超倍返し！
    isJust = isSlowMotionWindow;
    st.justBoosted = isJust;
    label = isJust ? 'ジャスト反撃カウンター!!' : '反撃カウンター構え!!';
  }

  outEvents.push({
    beyId: bey.id,
    slot: 'mid',
    gimmickId: st.gimmickId,
    label,
    isJust,
    pos: { x: bey.pos.x, y: bey.pos.y + 0.45, z: bey.pos.z },
    timestamp: elapsed,
  });

  return true;
}

/**
 * ギミックタイマーを物理時間 dt 分進める
 */
export function stepGimmickTimers(bey: BeyState, dt: number): void {
  const st = bey.gimmicks.mid;
  if (st.activeTimer > 0) {
    st.activeTimer = Math.max(0, st.activeTimer - dt);
    if (st.activeTimer === 0) {
      st.justBoosted = false;
    }
  }
  if (st.cooldownTimer > 0) {
    st.cooldownTimer = Math.max(0, st.cooldownTimer - dt);
  }

  // 巨大刃展開（wing_slash）時の見た目スケールをダイナミックに展開
  const wingActive =
    st.gimmickId === 'wing_slash' && st.activeTimer > 0;
  const targetWing = wingActive ? 1.42 : 1.0;
  bey.visualWingScale += (targetWing - bey.visualWingScale) * Math.min(1, dt * 13);
}

/**
 * 現在の中段スキル状態から物理演算用の修飾子を算出（純粋関数）
 */
export function computeEffectiveModifiers(bey: BeyState): EffectiveBeyModifiers {
  let radiusBonus = 0;
  let massMultiplier = 1.0;
  let frictionMultiplier = 1.0;
  let recoveryMultiplier = 1.0;
  let staminaDrainMultiplier = 1.0;
  let incomingBurstMultiplier = 1.0;
  let knockbackMultiplier = 1.0;
  let attackMultiplier = 1.0;
  let guardBrakeDrag = 0;
  let overdriveActive = false;
  let recoilActive = false;
  let recoilJust = false;

  const mid = bey.gimmicks.mid;
  if (mid.activeTimer > 0) {
    if (mid.gimmickId === 'overdrive') {
      overdriveActive = true;
      frictionMultiplier *= 1.38;
      attackMultiplier *= 1.32;
      incomingBurstMultiplier *= 0.45;
      staminaDrainMultiplier *= 1.18;
    } else if (mid.gimmickId === 'iron_guard') {
      massMultiplier *= 2.4;
      recoveryMultiplier *= 2.4;
      incomingBurstMultiplier *= 0.30;
      knockbackMultiplier *= 0.32;
      guardBrakeDrag += 4.6;
      staminaDrainMultiplier *= 0.72;
    } else if (mid.gimmickId === 'wing_slash') {
      radiusBonus += 0.18;
      attackMultiplier *= 1.28;
      staminaDrainMultiplier *= 1.22;
    } else if (mid.gimmickId === 'counter_burst') {
      recoilActive = true;
      recoilJust = mid.justBoosted;
      incomingBurstMultiplier *= mid.justBoosted ? 0.20 : 0.45;
    }
  }

  return {
    radiusBonus,
    massMultiplier,
    frictionMultiplier,
    recoveryMultiplier,
    staminaDrainMultiplier,
    incomingBurstMultiplier,
    knockbackMultiplier,
    attackMultiplier,
    guardBrakeDrag,
    overdriveActive,
    recoilActive,
    recoilJust,
  };
}

/**
 * 反撃カウンター成立後にタイマーを消費する
 */
export function consumeRecoilTrigger(bey: BeyState): void {
  if (bey.gimmicks.mid.gimmickId === 'counter_burst') {
    bey.gimmicks.mid.activeTimer = 0;
    bey.gimmicks.mid.justBoosted = false;
  }
}

/**
 * CPU の中段スキル発動AI（1試合1回、好機やピンチで発動）
 */
export function evaluateCpuGimmickAI(
  cpu: BeyState,
  playerPos: Readonly<Vec3>,
  isSlowMotionWindow: boolean,
  elapsed: number,
  outEvents: GimmickTriggerEvent[],
): void {
  if (elapsed < 2.0) return;

  const mid = cpu.gimmicks.mid;
  if (mid.usesLeft <= 0 || mid.cooldownTimer > 0 || mid.activeTimer > 0) return;

  const r = Math.hypot(cpu.pos.x, cpu.pos.z);
  if (mid.gimmickId === 'counter_burst' && isSlowMotionWindow) {
    tryActivateGimmick(cpu, 'mid', true, elapsed, outEvents, playerPos);
  } else if (
    mid.gimmickId === 'iron_guard' &&
    (r > 4.2 || cpu.knockbackTimer > 0 || cpu.burstDamage > cpu.burstResistance * 0.45)
  ) {
    tryActivateGimmick(cpu, 'mid', isSlowMotionWindow, elapsed, outEvents, playerPos);
  } else if (mid.gimmickId === 'overdrive' && elapsed > 3.2 && cpu.omega > 28) {
    tryActivateGimmick(cpu, 'mid', isSlowMotionWindow, elapsed, outEvents, playerPos);
  } else if (mid.gimmickId === 'wing_slash' && elapsed > 3.5 && cpu.omega > 26) {
    tryActivateGimmick(cpu, 'mid', isSlowMotionWindow, elapsed, outEvents, playerPos);
  }
}
