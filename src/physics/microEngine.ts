import {
  computeEffectiveModifiers,
  consumeRecoilTrigger,
} from './gimmickSystem';
import type {
  BeyId,
  BeyState,
  CollisionEvent,
  MicroCameraFocus,
  MicroContactKind,
  MicroPhase,
  PolarProfile,
  Vec2,
  Vec3,
} from './types';

/** 衝突スローの通常タイムスケール（DESIGN.md 5.2 / AGENTS.md 3.1） */
export const MICRO_SLOW_TIME_SCALE = 0.15;
/** 移行トリガー距離倍率: (R1 + R2) * 1.22（DESIGN.md 5.2 準拠・空振りスロー防止） */
const TRIGGER_DIST_FACTOR = 1.22;
/** 移行トリガーに必要な相対接近速度の閾値 */
const TRIGGER_APPROACH_SPEED = 1.5;
/** スロー接近中に離れてしまった場合のキャンセル倍率 */
const CANCEL_DIST_FACTOR = 1.48;
/** 連続スローを防ぐクールダウン（物理秒） */
const MICRO_COOLDOWN_SEC = 0.72;
/** 60fps基準の1フレーム時間（ヒットストップ実時間換算） */
const DISPLAY_FRAME_SEC = 1 / 60;
/** 高低差ありと判定する MidPart.heightOffset 差の閾値 */
const HEIGHT_DIFF_THRESHOLD = 0.15;

export interface PolarSample {
  radius: number;
  slopeAngle: number;
  /** プロファイル平均半径に対する突起量（刃の突き出し量） */
  protrusion: number;
}

interface PendingImpactWriteback {
  newVelA: Vec2;
  newVelB: Vec2;
  deltaOmegaA: number;
  deltaOmegaB: number;
  deltaTiltVelA: Vec2;
  deltaTiltVelB: Vec2;
  burstDamageA: number;
  burstDamageB: number;
  separationA: Vec2;
  separationB: Vec2;
  launchAirVelA: number;
  launchAirVelB: number;
  event: CollisionEvent;
}

/**
 * 極座標プロファイルから指定ローカル角（ラジアン）の半径・刃傾斜角・突起量を補間サンプリング
 */
export function samplePolarProfile(
  profile: PolarProfile,
  localAngleRad: number,
  meanRadius: number,
): PolarSample {
  const n = profile.radius.length;
  if (n === 0) {
    return { radius: meanRadius, slopeAngle: 0, protrusion: 0 };
  }

  const twoPi = Math.PI * 2;
  const wrapped = ((localAngleRad % twoPi) + twoPi) % twoPi;
  const exactIdx = (wrapped / twoPi) * n;
  const i0 = Math.floor(exactIdx) % n;
  const i1 = (i0 + 1) % n;
  const frac = exactIdx - Math.floor(exactIdx);

  const radius = profile.radius[i0] * (1 - frac) + profile.radius[i1] * frac;
  const slopeAngle =
    profile.slopeAngle[i0] * (1 - frac) + profile.slopeAngle[i1] * frac;
  const protrusion = Math.max(0, radius - meanRadius);

  return { radius, slopeAngle, protrusion };
}

/**
 * 2体の接触点における極座標プロファイル＆高低差演算を実行し、
 * マクロ物理へ書き戻す結果を算出する純粋関数
 */
function computeMicroImpact(
  a: BeyState,
  b: BeyState,
  elapsed: number,
): PendingImpactWriteback {
  const dx = b.pos.x - a.pos.x;
  const dz = b.pos.z - a.pos.z;
  const dist = Math.max(1e-5, Math.hypot(dx, dz));
  const nx = dx / dist;
  const nz = dz / dist;
  const tx = -nz;
  const tz = nx;

  // 衝突方向（ワールド角度）から各コマの回転角を引いてローカル接触角を算出
  const worldAngleAtoB = Math.atan2(nz, nx);
  const worldAngleBtoA = worldAngleAtoB + Math.PI;
  const localAngleA = worldAngleAtoB - a.spinAngle * a.spinDir;
  const localAngleB = worldAngleBtoA - b.spinAngle * b.spinDir;

  const modA = computeEffectiveModifiers(a);
  const modB = computeEffectiveModifiers(b);

  const sampleA = samplePolarProfile(a.profile, localAngleA, a.radius);
  const sampleB = samplePolarProfile(b.profile, localAngleB, b.radius);

  // ウイング展開（wing_deploy）のリーチ拡大を極座標半径へ反映
  const effRadiusA = sampleA.radius + modA.radiusBonus;
  const effRadiusB = sampleB.radius + modB.radiusBonus;
  const effProtrusionA = sampleA.protrusion + modA.radiusBonus;
  const effProtrusionB = sampleB.protrusion + modB.radiusBonus;

  // 刃の噛み合い度合い（両者の突起量＋相対回転速度から 0〜1 を算出）
  const protrusionSum = effProtrusionA + effProtrusionB;
  const maxExpectedProtrusion = 0.24;
  const rawEngagement = Math.min(1, protrusionSum / maxExpectedProtrusion);
  const spinSum = a.omega + b.omega;
  const spinFactor = Math.min(1, spinSum / 110);
  const bladeEngagement = Math.min(1, rawEngagement * 0.78 + spinFactor * 0.22);

  // 高低差判定（MidPart.heightOffset 差）
  const heightDiff = a.heightOffset - b.heightOffset;
  let kind: MicroContactKind = 'clash';
  let attackerId: BeyId | null = null;
  let upperSide: 'a' | 'b' | null = null;
  let smashSide: 'a' | 'b' | null = null;

  if (Math.abs(heightDiff) >= HEIGHT_DIFF_THRESHOLD) {
    // 低い側が潜り込みアッパー、高い側が上からのスマッシュ
    const lowIsA = heightDiff < 0;
    const lowSample = lowIsA ? sampleA : sampleB;
    const highSample = lowIsA ? sampleB : sampleA;

    // 低い側のアッパー刃（+slopeAngle）と高い側のスマッシュ刃（-slopeAngle）の強さを対等に比較
    const upperScore = Math.max(0, lowSample.slopeAngle) * 1.15 + lowSample.protrusion * 2.8 + 0.08;
    const smashScore = Math.max(0, -highSample.slopeAngle) * 1.15 + highSample.protrusion * 2.8 + 0.08;

    if (upperScore >= smashScore) {
      kind = 'upper';
      upperSide = lowIsA ? 'a' : 'b';
      attackerId = lowIsA ? a.id : b.id;
    } else {
      kind = 'smash';
      smashSide = lowIsA ? 'b' : 'a';
      attackerId = lowIsA ? b.id : a.id;
    }
  }

  // 反発係数の算出（序盤は激しい壁リバウンド＆連続クラッシュ、必殺・ダメージ蓄積で豪快オーバー！）
  const xDashA = a.xDashTimer > 0;
  const xDashB = b.xDashTimer > 0;
  let restitution = 0.94 + bladeEngagement * 0.30;
  if (kind === 'clash' && bladeEngagement > 0.35) {
    restitution = Math.min(1.36, 1.04 + bladeEngagement * 0.30);
  } else if (kind === 'upper') {
    restitution = Math.min(1.28, 1.00 + bladeEngagement * 0.26);
  } else if (kind === 'smash') {
    restitution = Math.min(1.18, 0.92 + bladeEngagement * 0.24);
  }

  // バースト蓄積が進んだ（体勢を削られた）機体ほど終盤に大きく吹っ飛びやすいドラマ設計
  const damageRatioA = Math.min(1, a.burstDamage / Math.max(1, a.burstResistance));
  const damageRatioB = Math.min(1, b.burstDamage / Math.max(1, b.burstResistance));
  const dmgBoostA = 1.0 + damageRatioA * 0.30;
  const dmgBoostB = 1.0 + damageRatioB * 0.30;

  // X-DASH 中央強襲ヒット時は一撃必殺クラスの吹っ飛びブースト！
  let xDashMultiplierA = 1.0;
  let xDashMultiplierB = 1.0;
  let xDashExtraBurstOnA = 0;
  let xDashExtraBurstOnB = 0;
  if (xDashA && !xDashB) {
    restitution = Math.min(1.82, restitution * 1.32);
    xDashMultiplierA = 0.45;
    xDashMultiplierB = 1.44;
    xDashExtraBurstOnB = 14;
  } else if (xDashB && !xDashA) {
    restitution = Math.min(1.82, restitution * 1.32);
    xDashMultiplierB = 0.45;
    xDashMultiplierA = 1.44;
    xDashExtraBurstOnA = 14;
  } else if (xDashA && xDashB) {
    restitution = Math.min(1.92, restitution * 1.38);
    xDashExtraBurstOnA = 12;
    xDashExtraBurstOnB = 12;
  }

  // リコイル・スプリングのカウンター判定（相手衝撃を反転・増幅して跳ね返す）
  let recoilCounteredBy: BeyId | null = null;
  let recoilMultiplierA = 1.0;
  let recoilMultiplierB = 1.0;
  let recoilExtraBurstOnA = 0;
  let recoilExtraBurstOnB = 0;

  if (modA.recoilActive && !modB.recoilActive) {
    recoilCounteredBy = a.id;
    const boost = modA.recoilJust ? 1.65 : 1.32;
    restitution = Math.min(1.92, restitution * boost);
    recoilMultiplierA = 0.35;
    recoilMultiplierB = boost;
    recoilExtraBurstOnB = modA.recoilJust ? 28 : 16;
  } else if (modB.recoilActive && !modA.recoilActive) {
    recoilCounteredBy = b.id;
    const boost = modB.recoilJust ? 1.65 : 1.32;
    restitution = Math.min(1.92, restitution * boost);
    recoilMultiplierB = 0.35;
    recoilMultiplierA = boost;
    recoilExtraBurstOnA = modB.recoilJust ? 28 : 16;
  }

  // めり込み補正量（極座標上の実効接触半径基準・質量倍率反映）
  const contactDist = effRadiusA + effRadiusB;
  const overlap = Math.max(0, contactDist - dist);
  const invMassA = 1 / (a.mass * modA.massMultiplier);
  const invMassB = 1 / (b.mass * modB.massMultiplier);
  const totalInvMass = invMassA + invMassB;

  const separationA: Vec2 = {
    x: -nx * overlap * (invMassA / totalInvMass),
    z: -nz * overlap * (invMassA / totalInvMass),
  };
  const separationB: Vec2 = {
    x: nx * overlap * (invMassB / totalInvMass),
    z: nz * overlap * (invMassB / totalInvMass),
  };

  // 相対速度の法線成分
  const rvx = b.vel.x - a.vel.x;
  const rvz = b.vel.z - a.vel.z;
  const velAlongNormal = Math.min(-1.0, rvx * nx + rvz * nz);

  // 刃の噛み合いと回転エネルギーによる弾き飛びブースト（序盤は壁リバウンド連撃、終盤・必殺で豪快オーバー！）
  const bladeKick = (0.036 + bladeEngagement * 0.042) * spinSum;
  const impulseMag =
    (-(1 + restitution) * velAlongNormal + bladeKick) / totalInvMass;

  // 回転方向の擦れによる接線方向の弾き
  const spinTangentialKick =
    (a.omega * a.spinDir + b.omega * b.spinDir) * (0.016 + bladeEngagement * 0.018);

  const multA =
    recoilMultiplierA *
    xDashMultiplierA *
    dmgBoostA *
    modA.knockbackMultiplier *
    modB.attackMultiplier;
  const multB =
    recoilMultiplierB *
    xDashMultiplierB *
    dmgBoostB *
    modB.knockbackMultiplier *
    modA.attackMultiplier;

  const newVelA: Vec2 = {
    x:
      a.vel.x -
      impulseMag * invMassA * multA * nx -
      tx * spinTangentialKick * invMassA,
    z:
      a.vel.z -
      impulseMag * invMassA * multA * nz -
      tz * spinTangentialKick * invMassA,
  };
  const newVelB: Vec2 = {
    x:
      b.vel.x +
      impulseMag * invMassB * multB * nx +
      tx * spinTangentialKick * invMassB,
    z:
      b.vel.z +
      impulseMag * invMassB * multB * nz +
      tz * spinTangentialKick * invMassB,
  };

  // 衝突強度（0.3〜1.8）
  const intensity = Math.min(
    1.8,
    Math.abs(velAlongNormal) * 0.12 + bladeEngagement * 0.65 + 0.25,
  );

  // 高低差＆刃傾斜角に応じた「角速度増減」「傾きダメージ」「バーストダメージ」
  // 1) 回転力が落ちてきた後半はバーストしない（高回転＆高速衝撃でのみロックが外れる！）
  // 2) 勢いを持ってぶつかりにいった攻め側がバーストするのは不自然なため、攻め側の被バーストを大幅カット！
  const approachSpeed = Math.abs(velAlongNormal);
  const spinEnergyGate = Math.max(0, Math.min(1, (spinSum - 50) / 48));
  const speedEnergyGate = Math.max(0, Math.min(1, (approachSpeed - 2.2) / 5.5));
  const burstEnergyFactor = spinEnergyGate * (0.28 + 0.72 * speedEnergyGate);

  // 衝突方向に対する各機の突進モメンタム（相手へ向かって勢いよくぶつかりに行った度合い）
  const chargeVelA =
    Math.max(0, a.vel.x * nx + a.vel.z * nz) +
    (xDashA ? 10.0 : 0) +
    (modA.overdriveActive ? 6.0 : 0);
  const chargeVelB =
    Math.max(0, -(b.vel.x * nx + b.vel.z * nz)) +
    (xDashB ? 10.0 : 0) +
    (modB.overdriveActive ? 6.0 : 0);

  let deltaOmegaA = -intensity * 1.95;
  let deltaOmegaB = -intensity * 1.95;
  let tiltMagA = intensity * 0.38;
  let tiltMagB = intensity * 0.38;
  // 高エネルギー帯でのバースト蓄積（低回転後半は burstEnergyFactor -> 0 でバーストしない！）
  let burstDamageA =
    burstEnergyFactor * intensity * (13.5 + bladeEngagement * 11.5);
  let burstDamageB =
    burstEnergyFactor * intensity * (13.5 + bladeEngagement * 11.5);

  if (kind === 'clash') {
    burstDamageA *= 1.15;
    burstDamageB *= 1.15;
    tiltMagA *= 1.06;
    tiltMagB *= 1.06;
  } else if (kind === 'upper' && upperSide) {
    const upperBonus =
      1.0 +
      Math.max(0, upperSide === 'a' ? sampleA.slopeAngle : sampleB.slopeAngle) *
        1.25;
    if (upperSide === 'a') {
      tiltMagB *= 1.75 * upperBonus;
      burstDamageB *= 1.65 * upperBonus;
      burstDamageA *= 0.35;
      tiltMagA *= 0.65;
    } else {
      tiltMagA *= 1.75 * upperBonus;
      burstDamageA *= 1.65 * upperBonus;
      burstDamageB *= 0.35;
      tiltMagB *= 0.65;
    }
  } else if (kind === 'smash' && smashSide) {
    const smashBonus =
      1.0 +
      Math.max(0, -(smashSide === 'a' ? sampleA.slopeAngle : sampleB.slopeAngle)) *
        1.25;
    if (smashSide === 'a') {
      deltaOmegaB -= (3.3 + intensity * 3.1) * smashBonus;
      tiltMagB *= 1.35;
      burstDamageB *= 1.18;
      deltaOmegaA *= 0.6;
    } else {
      deltaOmegaA -= (3.3 + intensity * 3.1) * smashBonus;
      tiltMagA *= 1.35;
      burstDamageA *= 1.18;
      deltaOmegaB *= 0.6;
    }
  }

  // 勢いを持ってぶつかりに行った側（攻め側）はバーストしない／極小化（相手の反撃カウンター成立時を除く）
  if (chargeVelA > chargeVelB + 1.6 && recoilCounteredBy !== b.id) {
    const dominance = Math.min(1, (chargeVelA - chargeVelB) / 6.0);
    burstDamageA *= xDashA || modA.overdriveActive ? 0.0 : Math.max(0.05, 1 - dominance * 0.95);
    burstDamageB *= 1.0 + dominance * 0.42;
  } else if (chargeVelB > chargeVelA + 1.6 && recoilCounteredBy !== a.id) {
    const dominance = Math.min(1, (chargeVelB - chargeVelA) / 6.0);
    burstDamageB *= xDashB || modB.overdriveActive ? 0.0 : Math.max(0.05, 1 - dominance * 0.95);
    burstDamageA *= 1.0 + dominance * 0.42;
  }

  // 巨大刃展開・ターボ加速の攻撃力ボーナスをバーストにも反映
  burstDamageB *= modA.attackMultiplier;
  burstDamageA *= modB.attackMultiplier;

  // 空中打ち上げホップ速度の算出
  // ・smash 側（上から叩きつける高いベイ）の無条件ホップは廃止（高い中段で毎回跳ねるのを防止）
  // ・軽い接触や後半の低回転では浮かない（高エネルギー＆アッパー刃噛み合い／X-DASH／反撃カウンター時のみ！）
  let launchAirVelA = 0;
  let launchAirVelB = 0;
  const highEnergyHit = approachSpeed >= 5.2 && spinSum >= 62;

  if (kind === 'upper' && upperSide && highEnergyHit) {
    const lowSample = upperSide === 'a' ? sampleA : sampleB;
    const attackerCharge = upperSide === 'a' ? chargeVelA : chargeVelB;
    const hasUpperBlade = lowSample.slopeAngle > 0.08 || lowSample.protrusion > 0.09;
    if (hasUpperBlade && attackerCharge >= 2.8) {
      const targetDmg = upperSide === 'a' ? damageRatioB : damageRatioA;
      const bladeFactor = Math.min(1, Math.max(0, lowSample.slopeAngle) * 2.2 + 0.45);
      const hop = (4.0 + intensity * 1.15 + targetDmg * 1.45) * bladeFactor;
      if (upperSide === 'a') {
        launchAirVelB = hop;
      } else {
        launchAirVelA = hop;
      }
    }
  } else if (
    kind === 'clash' &&
    intensity > 1.25 &&
    approachSpeed > 7.8 &&
    spinSum > 74
  ) {
    // 同高さでの超強烈な正面激突時のみ軽く跳ね上がる
    const hop = 3.2 + (intensity - 1.2) * 1.8;
    launchAirVelA = hop;
    launchAirVelB = hop;
  }

  // 必殺ヒット（X-DASH 直撃・反撃カウンター炸裂）では豪快に打ち上げる
  const airSpinScale = Math.max(0.45, Math.min(1, spinSum / 90));
  if (xDashA && !xDashB) {
    launchAirVelB = Math.max(launchAirVelB, (6.8 + damageRatioB * 1.6) * airSpinScale);
  } else if (xDashB && !xDashA) {
    launchAirVelA = Math.max(launchAirVelA, (6.8 + damageRatioA * 1.6) * airSpinScale);
  }
  if (recoilCounteredBy === a.id) {
    launchAirVelB = Math.max(
      launchAirVelB,
      (modA.recoilJust ? 7.8 + damageRatioB * 1.2 : 5.6) * airSpinScale,
    );
    launchAirVelA = 0;
  } else if (recoilCounteredBy === b.id) {
    launchAirVelA = Math.max(
      launchAirVelA,
      (modB.recoilJust ? 7.8 + damageRatioA * 1.2 : 5.6) * airSpinScale,
    );
    launchAirVelB = 0;
  }

  // ギミック軽減・カウンター＆X-DASH追加バーストを反映（低回転後半は追加バーストも抑える）
  const extraGate = Math.max(0, Math.min(1, (spinSum - 44) / 36));
  burstDamageA =
    (burstDamageA + (recoilExtraBurstOnA + xDashExtraBurstOnA) * extraGate) *
    modA.incomingBurstMultiplier;
  burstDamageB =
    (burstDamageB + (recoilExtraBurstOnB + xDashExtraBurstOnB) * extraGate) *
    modB.incomingBurstMultiplier;

  const deltaTiltVelA: Vec2 = { x: -nx * tiltMagA, z: -nz * tiltMagA };
  const deltaTiltVelB: Vec2 = { x: nx * tiltMagB, z: nz * tiltMagB };

  // ヒットストップ（噛み合いが大きい・X-DASH・リコイル炸裂ほど 4〜5 フレーム停止）
  const hitstopFrames =
    recoilCounteredBy !== null || xDashA || xDashB
      ? 5
      : bladeEngagement >= 0.65
        ? 5
        : bladeEngagement >= 0.4
          ? 4
          : bladeEngagement >= 0.2
            ? 3
            : 2;

  const midPos: Vec3 = {
    x: (a.pos.x + b.pos.x) * 0.5,
    y: (a.pos.y + b.pos.y) * 0.5 + 0.36,
    z: (a.pos.z + b.pos.z) * 0.5,
  };

  return {
    newVelA,
    newVelB,
    deltaOmegaA,
    deltaOmegaB,
    deltaTiltVelA,
    deltaTiltVelB,
    burstDamageA,
    burstDamageB,
    separationA,
    separationB,
    launchAirVelA,
    launchAirVelB,
    event: {
      pos: midPos,
      intensity:
        recoilCounteredBy !== null || xDashA || xDashB
          ? Math.min(2.2, intensity * 1.4)
          : intensity,
      timestamp: elapsed,
      kind,
      bladeEngagement,
      restitution,
      hitstopFrames,
      attackerId,
      recoilCounteredBy,
    },
  };
}

/**
 * 算出済みのミクロ接触結果をマクロ物理状態（BeyState）へ書き戻す
 */
function applyMicroWriteback(
  a: BeyState,
  b: BeyState,
  wb: PendingImpactWriteback,
): void {
  a.pos.x += wb.separationA.x;
  a.pos.z += wb.separationA.z;
  b.pos.x += wb.separationB.x;
  b.pos.z += wb.separationB.z;

  const clampVel = (v: Vec2): Vec2 => {
    const s = Math.hypot(v.x, v.z);
    if (s > 28.5) {
      const k = 28.5 / s;
      return { x: v.x * k, z: v.z * k };
    }
    return v;
  };
  const cvA = clampVel(wb.newVelA);
  const cvB = clampVel(wb.newVelB);
  a.vel.x = cvA.x;
  a.vel.z = cvA.z;
  b.vel.x = cvB.x;
  b.vel.z = cvB.z;

  // 強く吹き飛ばされた側にのみ被弾ノックバック時間を付与（オーバーリップ突破は被弾時限定で自爆防止！）
  const speedA = Math.hypot(cvA.x, cvA.z);
  const speedB = Math.hypot(cvB.x, cvB.z);
  const strongImpact = wb.event.recoilCounteredBy !== null || wb.event.intensity > 1.35;
  if (speedA > 9.0) {
    a.knockbackTimer = Math.max(a.knockbackTimer, strongImpact ? 0.95 : 0.72);
  }
  if (speedB > 9.0) {
    b.knockbackTimer = Math.max(b.knockbackTimer, strongImpact ? 0.95 : 0.72);
  }

  // 空中打ち上げホップを反映（アンカーロック中は浮き上がりを大幅抑制）
  const modA = computeEffectiveModifiers(a);
  const modB = computeEffectiveModifiers(b);
  if (wb.launchAirVelA > 0) {
    a.airVelY = Math.max(a.airVelY, wb.launchAirVelA / Math.sqrt(modA.massMultiplier));
  }
  if (wb.launchAirVelB > 0) {
    b.airVelY = Math.max(b.airVelY, wb.launchAirVelB / Math.sqrt(modB.massMultiplier));
  }

  // X-DASH 衝突後はダッシュ終了（次の突撃に備える）
  if (a.xDashTimer > 0) {
    a.xDashTimer = 0;
    a.xDashPhase = 'none';
  }
  if (b.xDashTimer > 0) {
    b.xDashTimer = 0;
    b.xDashPhase = 'none';
  }

  a.omega = Math.max(a.isCollapsing ? 0 : 4.5, a.omega + wb.deltaOmegaA);
  b.omega = Math.max(b.isCollapsing ? 0 : 4.5, b.omega + wb.deltaOmegaB);

  a.tiltVel.x += wb.deltaTiltVelA.x;
  a.tiltVel.z += wb.deltaTiltVelA.z;
  b.tiltVel.x += wb.deltaTiltVelB.x;
  b.tiltVel.z += wb.deltaTiltVelB.z;

  a.burstDamage = Math.min(a.burstResistance, a.burstDamage + wb.burstDamageA);
  b.burstDamage = Math.min(b.burstResistance, b.burstDamage + wb.burstDamageB);

  if (wb.event.recoilCounteredBy === a.id) {
    consumeRecoilTrigger(a);
  } else if (wb.event.recoilCounteredBy === b.id) {
    consumeRecoilTrigger(b);
  }

  if (a.burstDamage >= a.burstResistance) {
    a.isBursted = true;
    a.omega = 0;
  }
  if (b.burstDamage >= b.burstResistance) {
    b.isBursted = true;
    b.omega = 0;
  }
}

export class MicroEngine {
  private phase: MicroPhase = 'idle';
  private phaseTimerRealSec = 0;
  private hitstopDurationSec = 0;
  private cooldownPhysicsSec = 0;
  private pendingWriteback: PendingImpactWriteback | null = null;

  private focusPoint: Vec3 = { x: 0, y: 0.4, z: 0 };
  private axisDir: Vec2 = { x: 1, z: 0 };
  private zoomWeight = 0;
  private shakeIntensity = 0;
  private lastKind: MicroContactKind | null = null;
  private sinceImpactSec = 99;

  public reset(): void {
    this.phase = 'idle';
    this.phaseTimerRealSec = 0;
    this.hitstopDurationSec = 0;
    this.cooldownPhysicsSec = 0;
    this.pendingWriteback = null;
    this.focusPoint = { x: 0, y: 0.4, z: 0 };
    this.axisDir = { x: 1, z: 0 };
    this.zoomWeight = 0;
    this.shakeIntensity = 0;
    this.lastKind = null;
    this.sinceImpactSec = 99;
  }

  public getTimeScale(): number {
    if (this.phase === 'hitstop') return 0;
    if (this.phase === 'approach') return MICRO_SLOW_TIME_SCALE;
    if (this.phase === 'followthrough') {
      // カメラが先に俯瞰へ戻り切るまで余韻スローを残し、戻り中に展開を見逃さない
      const t = Math.min(1, this.phaseTimerRealSec / 0.36);
      return MICRO_SLOW_TIME_SCALE + (1 - MICRO_SLOW_TIME_SCALE) * (t * t * t);
    }
    return 1.0;
  }

  public getCameraFocus(): MicroCameraFocus {
    return {
      active: this.phase !== 'idle',
      phase: this.phase,
      focusPoint: { ...this.focusPoint },
      axisDir: { ...this.axisDir },
      timeScale: this.getTimeScale(),
      zoomWeight: this.zoomWeight,
      shakeIntensity: this.shakeIntensity,
      lastKind: this.lastKind,
      sinceImpactSec: this.sinceImpactSec,
    };
  }

  /**
   * 描画フレームごとの実時間進行（ヒットストップ解除・スロー余韻・ズーム/シェイク減衰）
   */
  public tickRealTime(
    rawDt: number,
    a: BeyState,
    b: BeyState,
    outCollisions: CollisionEvent[],
  ): void {
    this.sinceImpactSec += rawDt;
    this.shakeIntensity = Math.max(0, this.shakeIntensity - rawDt * 3.8);

    // どちらかが場外・停止・バーストしたらスローを終了
    if (
      (a.isOut || b.isOut || a.isStopped || b.isStopped || a.isBursted || b.isBursted) &&
      this.phase !== 'idle' &&
      this.phase !== 'followthrough'
    ) {
      if (this.pendingWriteback) {
        applyMicroWriteback(a, b, this.pendingWriteback);
        outCollisions.push(this.pendingWriteback.event);
        this.pendingWriteback = null;
      }
      this.phase = 'followthrough';
      this.phaseTimerRealSec = 0;
    }

    if (this.phase === 'approach') {
      this.phaseTimerRealSec += rawDt;
      this.updateFocusFromBeys(a, b);
      this.zoomWeight = Math.min(1, this.zoomWeight + rawDt * 5.2);

      // 安全弁: スロー接近が長引きすぎたら通常へ戻す
      if (this.phaseTimerRealSec > 0.6) {
        this.phase = 'idle';
        this.phaseTimerRealSec = 0;
        this.cooldownPhysicsSec = 0.25;
      }
    } else if (this.phase === 'hitstop') {
      this.phaseTimerRealSec += rawDt;
      this.zoomWeight = Math.min(1, this.zoomWeight + rawDt * 6.0);

      if (this.phaseTimerRealSec >= this.hitstopDurationSec) {
        if (this.pendingWriteback) {
          applyMicroWriteback(a, b, this.pendingWriteback);
          outCollisions.push(this.pendingWriteback.event);
          this.shakeIntensity = Math.min(
            1,
            0.35 + this.pendingWriteback.event.intensity * 0.45,
          );
          this.lastKind = this.pendingWriteback.event.kind;
          this.sinceImpactSec = 0;
          this.pendingWriteback = null;
        }
        this.phase = 'followthrough';
        this.phaseTimerRealSec = 0;
      }
    } else if (this.phase === 'followthrough') {
      this.phaseTimerRealSec += rawDt;
      this.updateFocusFromBeys(a, b);
      // ズームは 0.20s でスパッと俯瞰へ戻し、スロー余韻は 0.36s まで残して展開を見逃さない
      const zoomT = Math.min(1, this.phaseTimerRealSec / 0.20);
      this.zoomWeight = Math.max(0, 1 - zoomT);

      if (this.phaseTimerRealSec >= 0.36) {
        this.phase = 'idle';
        this.phaseTimerRealSec = 0;
        this.zoomWeight = 0;
        this.cooldownPhysicsSec = MICRO_COOLDOWN_SEC;
      }
    } else {
      this.zoomWeight = Math.max(0, this.zoomWeight - rawDt * 8.0);
    }
  }

  /**
   * 固定物理ステップ（1/120s）ごとの移行トリガーおよび極座標接触判定
   */
  // 衝突で即スピンアウトしないよう、倒れ込み中のコマへの直接衝突ではスローに入らない
  public stepPhysics(
    dt: number,
    elapsed: number,
    a: BeyState,
    b: BeyState,
    outCollisions: CollisionEvent[],
  ): void {
    if (this.cooldownPhysicsSec > 0) {
      this.cooldownPhysicsSec = Math.max(0, this.cooldownPhysicsSec - dt);
    }

    if (
      a.isOut ||
      b.isOut ||
      a.isStopped ||
      b.isStopped ||
      a.isBursted ||
      b.isBursted
    ) {
      return;
    }

    if (this.phase === 'hitstop') {
      return;
    }

    const dx = b.pos.x - a.pos.x;
    const dz = b.pos.z - a.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 1e-6) return;

    const nx = dx / dist;
    const nz = dz / dist;
    const rvx = b.vel.x - a.vel.x;
    const rvz = b.vel.z - a.vel.z;
    // 正の値が「接近速度」
    const approachSpeed = -(rvx * nx + rvz * nz);

    const baseSumR = a.radius + b.radius;
    const triggerDist = baseSumR * TRIGGER_DIST_FACTOR;

    // 1. 通常状態 → スロー接近移行トリガー判定（倒れ込み中はスロー移行しない）
    if (this.phase === 'idle') {
      if (
        !a.isCollapsing &&
        !b.isCollapsing &&
        this.cooldownPhysicsSec <= 0 &&
        dist <= triggerDist &&
        approachSpeed >= TRIGGER_APPROACH_SPEED
      ) {
        this.phase = 'approach';
        this.phaseTimerRealSec = 0;
        this.updateFocusFromBeys(a, b);
      }
    }

    // 2. 極座標プロファイルに基づく実効接触距離の算出（ウイング展開ボーナス含む）
    const worldAngleAtoB = Math.atan2(nz, nx);
    const modA = computeEffectiveModifiers(a);
    const modB = computeEffectiveModifiers(b);
    const sampleA = samplePolarProfile(
      a.profile,
      worldAngleAtoB - a.spinAngle * a.spinDir,
      a.radius,
    );
    const sampleB = samplePolarProfile(
      b.profile,
      worldAngleAtoB + Math.PI - b.spinAngle * b.spinDir,
      b.radius,
    );
    const effectiveContactDist =
      sampleA.radius + modA.radiusBonus + sampleB.radius + modB.radiusBonus;

    // 3. スロー接近中
    if (this.phase === 'approach') {
      this.updateFocusFromBeys(a, b);

      // すれ違って距離が開いたらスローをキャンセル
      if (dist > baseSumR * CANCEL_DIST_FACTOR && approachSpeed < 0) {
        this.phase = 'idle';
        this.phaseTimerRealSec = 0;
        return;
      }

      // 実効外周に接触した瞬間 → ミクロ演算してヒットストップへ！
      if (dist <= effectiveContactDist) {
        const wb = computeMicroImpact(a, b, elapsed);
        this.pendingWriteback = wb;
        this.hitstopDurationSec = wb.event.hitstopFrames * DISPLAY_FRAME_SEC;
        this.phase = 'hitstop';
        this.phaseTimerRealSec = 0;
        this.focusPoint = { ...wb.event.pos };
        return;
      }
      return;
    }

    // 4. クールダウン中・余韻中の接触はスローなしで極座標ミクロ衝突を即時適用（めり込み防止）
    if (dist <= effectiveContactDist && approachSpeed > -0.2) {
      const wb = computeMicroImpact(a, b, elapsed);
      applyMicroWriteback(a, b, wb);
      outCollisions.push(wb.event);
      this.shakeIntensity = Math.max(
        this.shakeIntensity,
        Math.min(0.65, wb.event.intensity * 0.35),
      );
      this.lastKind = wb.event.kind;
      this.sinceImpactSec = 0;
    }
  }

  private updateFocusFromBeys(a: BeyState, b: BeyState): void {
    this.focusPoint = {
      x: (a.pos.x + b.pos.x) * 0.5,
      y: (a.pos.y + b.pos.y) * 0.5 + 0.32,
      z: (a.pos.z + b.pos.z) * 0.5,
    };
    const dx = b.pos.x - a.pos.x;
    const dz = b.pos.z - a.pos.z;
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      this.axisDir = { x: dx / len, z: dz / len };
    }
  }
}
