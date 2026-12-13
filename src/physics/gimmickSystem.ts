import type {
  AnyGimmickId,
  BeyState,
  BottomGimmickId,
  GimmickSlot,
  GimmickSlotState,
  GimmickTriggerEvent,
  MidGimmickId,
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

export const GIMMICK_META: Record<AnyGimmickId, GimmickMeta> = {
  none: {
    id: 'none',
    nameJa: 'なし',
    shortLabel: 'NONE',
    hint: 'パッシブなし',
    maxUses: 0,
    durationSec: 0,
    cooldownSec: 0,
  },
  recoil_spring: {
    id: 'recoil_spring',
    nameJa: 'リコイル・スプリング',
    shortLabel: 'RECOIL',
    hint: '衝突スロー中のジャスト入力で超反撃',
    maxUses: 2,
    durationSec: 1.6,
    cooldownSec: 2.2,
  },
  free_ring: {
    id: 'free_ring',
    nameJa: 'フリー・イナシア',
    shortLabel: 'FREE RING',
    hint: '常時衝撃軽減＋発動で持久強化',
    maxUses: 2,
    durationSec: 3.5,
    cooldownSec: 2.6,
  },
  wing_deploy: {
    id: 'wing_deploy',
    nameJa: 'ウイング展開',
    shortLabel: 'WING OPEN',
    hint: '一時的に刃リーチ拡大（スタミナ消費増）',
    maxUses: 2,
    durationSec: 4.0,
    cooldownSec: 2.8,
  },
  mode_change: {
    id: 'mode_change',
    nameJa: '軸先モードチェンジ',
    shortLabel: 'MODE SHIFT',
    hint: '高速アタック ⇔ 中央待機を切替',
    maxUses: 2,
    durationSec: 0,
    cooldownSec: 1.4,
  },
  anchor_lock: {
    id: 'anchor_lock',
    nameJa: 'アンカーロック',
    shortLabel: 'ANCHOR',
    hint: '質量＆摩擦爆増で吹き飛びを踏みとどまる',
    maxUses: 2,
    durationSec: 2.6,
    cooldownSec: 2.8,
  },
  bearing_guard: {
    id: 'bearing_guard',
    nameJa: 'ベアリング・ガード',
    shortLabel: 'BEARING',
    hint: '傾き復元＆回転維持を一時強化',
    maxUses: 2,
    durationSec: 3.2,
    cooldownSec: 2.8,
  },
};

export interface EffectiveBeyModifiers {
  /** 極座標半径への加算（ウイング展開時 +0.13） */
  radiusBonus: number;
  /** 実効質量倍率（アンカーロック時 ×2.35） */
  massMultiplier: number;
  /** 実効摩擦倍率（モードチェンジ / アンカーロック） */
  frictionMultiplier: number;
  /** 傾き復元力倍率 */
  recoveryMultiplier: number;
  /** スタミナ消費倍率 */
  staminaDrainMultiplier: number;
  /** 被弾時バーストダメージ軽減倍率 */
  incomingBurstMultiplier: number;
  /** アンカーロックによる緊急ブレーキ強さ */
  anchorBrakeDrag: number;
  /** リコイルスプリング待機中か */
  recoilActive: boolean;
  /** リコイルスプリングがスロー中ジャスト入力されたか */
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
 * プレイヤーまたはCPUのギミック発動を試みる
 */
export function tryActivateGimmick(
  bey: BeyState,
  slot: GimmickSlot,
  isSlowMotionWindow: boolean,
  elapsed: number,
  outEvents: GimmickTriggerEvent[],
): boolean {
  if (bey.isOut || bey.isStopped || bey.isBursted || bey.isCollapsing) {
    return false;
  }

  const st = bey.gimmicks[slot];
  const meta = GIMMICK_META[st.gimmickId];
  if (st.gimmickId === 'none' || st.usesLeft <= 0 || st.cooldownTimer > 0) {
    return false;
  }
  if (meta.durationSec > 0 && st.activeTimer > 0) {
    return false;
  }

  st.usesLeft -= 1;
  st.cooldownTimer = meta.cooldownSec;

  let isJust = false;
  let label = meta.shortLabel;

  if (st.gimmickId === 'mode_change') {
    st.toggledAttackMode = !st.toggledAttackMode;
    label = st.toggledAttackMode ? 'ATTACK MODE' : 'CENTER MODE';
    // モード切替時に軽く進行速度を調整して体感を即座に出す
    if (!st.toggledAttackMode) {
      bey.vel.x *= 0.65;
      bey.vel.z *= 0.65;
    } else {
      const r = Math.max(1e-4, Math.hypot(bey.pos.x, bey.pos.z));
      const tx = (-bey.pos.z / r) * bey.spinDir;
      const tz = (bey.pos.x / r) * bey.spinDir;
      bey.vel.x += tx * 3.8;
      bey.vel.z += tz * 3.8;
    }
  } else if (st.gimmickId === 'recoil_spring') {
    isJust = isSlowMotionWindow;
    st.activeTimer = meta.durationSec;
    st.justBoosted = isJust;
    label = isJust ? 'JUST RECOIL' : 'RECOIL READY';
  } else if (st.gimmickId === 'anchor_lock') {
    st.activeTimer = meta.durationSec;
    // 吹き飛び中なら即座に外向き速度を急ブレーキして踏みとどまる
    const r = Math.hypot(bey.pos.x, bey.pos.z);
    if (r > 3.6) {
      isJust = true;
      label = 'JUST ANCHOR';
    }
    bey.vel.x *= 0.38;
    bey.vel.z *= 0.38;
    bey.tilt.x *= 0.5;
    bey.tilt.z *= 0.5;
    bey.tiltVel.x *= 0.25;
    bey.tiltVel.z *= 0.25;
  } else {
    st.activeTimer = meta.durationSec;
  }

  outEvents.push({
    beyId: bey.id,
    slot,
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
  for (const slot of ['mid', 'bottom'] as const) {
    const st = bey.gimmicks[slot];
    if (st.activeTimer > 0) {
      st.activeTimer = Math.max(0, st.activeTimer - dt);
      if (st.activeTimer === 0) {
        st.justBoosted = false;
      }
    }
    if (st.cooldownTimer > 0) {
      st.cooldownTimer = Math.max(0, st.cooldownTimer - dt);
    }
  }

  // ウイング展開時の見た目スケールを滑らかに更新
  const wingActive =
    bey.gimmicks.mid.gimmickId === 'wing_deploy' &&
    bey.gimmicks.mid.activeTimer > 0;
  const targetWing = wingActive ? 1.24 : 1.0;
  bey.visualWingScale += (targetWing - bey.visualWingScale) * Math.min(1, dt * 12);
}

/**
 * 現在のギミック状態から物理演算用の修飾子を算出（純粋関数）
 */
export function computeEffectiveModifiers(bey: BeyState): EffectiveBeyModifiers {
  let radiusBonus = 0;
  let massMultiplier = 1.0;
  let frictionMultiplier = 1.0;
  let recoveryMultiplier = 1.0;
  let staminaDrainMultiplier = 1.0;
  let incomingBurstMultiplier = 1.0;
  let anchorBrakeDrag = 0;
  let recoilActive = false;
  let recoilJust = false;

  const mid = bey.gimmicks.mid;
  const bot = bey.gimmicks.bottom;

  // 中段ギミック効果
  if (mid.gimmickId === 'free_ring') {
    // パッシブ常時軽減＋発動時さらに強化
    incomingBurstMultiplier *= mid.activeTimer > 0 ? 0.48 : 0.78;
    if (mid.activeTimer > 0) {
      staminaDrainMultiplier *= 0.6;
      recoveryMultiplier *= 1.35;
    }
  } else if (mid.gimmickId === 'wing_deploy' && mid.activeTimer > 0) {
    radiusBonus += 0.13;
    staminaDrainMultiplier *= 1.36;
  } else if (mid.gimmickId === 'recoil_spring' && mid.activeTimer > 0) {
    recoilActive = true;
    recoilJust = mid.justBoosted;
    incomingBurstMultiplier *= mid.justBoosted ? 0.35 : 0.65;
  }

  // 下段ギミック効果
  if (bot.gimmickId === 'mode_change') {
    if (bot.toggledAttackMode) {
      frictionMultiplier *= 1.12;
    } else {
      frictionMultiplier *= 0.42;
      staminaDrainMultiplier *= 0.82;
      recoveryMultiplier *= 1.18;
    }
  } else if (bot.gimmickId === 'anchor_lock' && bot.activeTimer > 0) {
    massMultiplier *= 2.35;
    frictionMultiplier *= 0.65;
    recoveryMultiplier *= 2.1;
    anchorBrakeDrag += 4.2;
  } else if (bot.gimmickId === 'bearing_guard') {
    // パッシブ常時微軽減＋発動時ジャイロリカバリー
    staminaDrainMultiplier *= bot.activeTimer > 0 ? 0.56 : 0.90;
    recoveryMultiplier *= bot.activeTimer > 0 ? 2.2 : 1.12;
  }

  return {
    radiusBonus,
    massMultiplier,
    frictionMultiplier,
    recoveryMultiplier,
    staminaDrainMultiplier,
    incomingBurstMultiplier,
    anchorBrakeDrag,
    recoilActive,
    recoilJust,
  };
}

/**
 * リコイルスプリングによるカウンター成立後にタイマーを消費する
 */
export function consumeRecoilTrigger(bey: BeyState): void {
  if (bey.gimmicks.mid.gimmickId === 'recoil_spring') {
    bey.gimmicks.mid.activeTimer = 0;
    bey.gimmicks.mid.justBoosted = false;
  }
}

/**
 * CPU のシンプルな戦術ギミック発動AI（1試合中、好機で1回ほど発動）
 */
export function evaluateCpuGimmickAI(
  cpu: BeyState,
  isSlowMotionWindow: boolean,
  elapsed: number,
  outEvents: GimmickTriggerEvent[],
): void {
  if (elapsed < 2.2) return;

  // 1. 中段ギミック判断
  const mid = cpu.gimmicks.mid;
  if (mid.usesLeft > 0 && mid.cooldownTimer <= 0 && mid.activeTimer <= 0) {
    if (mid.gimmickId === 'recoil_spring' && isSlowMotionWindow) {
      tryActivateGimmick(cpu, 'mid', true, elapsed, outEvents);
    } else if (mid.gimmickId === 'free_ring' && cpu.burstDamage > cpu.burstResistance * 0.42) {
      tryActivateGimmick(cpu, 'mid', isSlowMotionWindow, elapsed, outEvents);
    } else if (mid.gimmickId === 'wing_deploy' && elapsed > 4.0 && cpu.omega > 26) {
      tryActivateGimmick(cpu, 'mid', isSlowMotionWindow, elapsed, outEvents);
    }
  }

  // 2. 下段ギミック判断
  const bot = cpu.gimmicks.bottom;
  if (bot.usesLeft > 0 && bot.cooldownTimer <= 0 && bot.activeTimer <= 0) {
    const r = Math.hypot(cpu.pos.x, cpu.pos.z);
    if (bot.gimmickId === 'anchor_lock' && r > 4.6) {
      tryActivateGimmick(cpu, 'bottom', isSlowMotionWindow, elapsed, outEvents);
    } else if (bot.gimmickId === 'bearing_guard' && cpu.omega < 30 && cpu.omega > 12) {
      tryActivateGimmick(cpu, 'bottom', isSlowMotionWindow, elapsed, outEvents);
    }
  }
}
