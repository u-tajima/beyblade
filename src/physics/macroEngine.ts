import {
  getCpuRivalSelection,
  getDefaultSelection,
  resolveLoadout,
  type LoadoutSelection,
} from '../data/partsCatalog';
import {
  computeEffectiveModifiers,
  createGimmickSlotState,
  evaluateCpuGimmickAI,
  stepGimmickTimers,
  tryActivateGimmick,
} from './gimmickSystem';
import { MicroEngine } from './microEngine';
import {
  STADIUM_CONFIG,
  getStadiumHeight,
  getStadiumSlope,
  isAngleInOverPocket,
} from './stadium';
import type {
  BeyId,
  BeyLoadout,
  BeyState,
  BurstDebrisState,
  BurstPieceState,
  DynamicCameraCue,
  GimmickSlot,
  MacroWorldState,
  PolarProfile,
  ShootParams,
} from './types';

export const FIXED_DT = 1 / 120;
export const MAX_FRAME_DT = 0.05;

const GRAVITY = 24.0;
const BASE_BEY_RADIUS = 0.68;
const INITIAL_OMEGA = 62.0;
const WOBBLE_START_OMEGA = 22.0;
const COLLAPSE_OMEGA = 10.5;
const STOP_OMEGA = 0.45;
const SCRAPE_TILT_RAD = 0.36;
const MAX_ACTIVE_TILT_RAD = 0.56;
const FALLEN_TILT_RAD = 1.24;
const MAX_FALLEN_TILT_RAD = 1.36;
const FINISH_OVERLAY_DELAY_SEC = 1.05;
const WALL_RESTITUTION = 0.88;

// ベイブレード X 式エクストリームダッシュ定数
const XDASH_TOTAL_SEC = 0.78;
const XDASH_RAIL_END_SEC = 0.36;
const XDASH_COOLDOWN_SEC = 2.6;
const SKILL_CAM_DURATION_SEC = 0.95;

function createEmptyCameraCue(): DynamicCameraCue {
  return {
    kind: 'none',
    targetBeyId: null,
    targetPos: { x: 0, y: 0.4, z: 0 },
    targetVel: { x: 0, z: 0 },
    weight: 0,
    airHeight: 0,
  };
}

function computeMeanRadius(profile: PolarProfile): number {
  if (profile.radius.length === 0) return BASE_BEY_RADIUS;
  let sum = 0;
  for (const r of profile.radius) sum += r;
  return sum / profile.radius.length;
}

function createBeyState(
  id: BeyId,
  loadout: BeyLoadout,
  shoot: ShootParams,
): BeyState {
  const tiltRad = (Math.max(0, Math.min(35, shoot.tiltDeg)) * Math.PI) / 180;
  const tiltRatio = tiltRad / ((35 * Math.PI) / 180);

  let x: number;
  let z: number;
  let launchAngle = shoot.launchAngleRad;

  if (shoot.spawnPos) {
    // スタジアム内の安全な範囲へクランプ
    const rawR = Math.hypot(shoot.spawnPos.x, shoot.spawnPos.z);
    const maxSpawnR = STADIUM_CONFIG.bowlRadius - 1.5;
    if (rawR > maxSpawnR && rawR > 1e-4) {
      x = (shoot.spawnPos.x / rawR) * maxSpawnR;
      z = (shoot.spawnPos.z / rawR) * maxSpawnR;
    } else if (rawR < 0.75) {
      // 中心ど真ん中すぎる場合はわずかにオフセット
      const a = rawR > 1e-4 ? Math.atan2(shoot.spawnPos.z, shoot.spawnPos.x) : Math.PI * 0.5;
      x = Math.cos(a) * 0.75;
      z = Math.sin(a) * 0.75;
    } else {
      x = shoot.spawnPos.x;
      z = shoot.spawnPos.z;
    }
    launchAngle = Math.atan2(z, x);
  } else {
    const spawnR =
      id === 'cpu' ? 1.85 + tiltRatio * 0.55 : 2.3 + tiltRatio * 1.9;
    x = Math.cos(launchAngle) * spawnR;
    z = Math.sin(launchAngle) * spawnR;
  }

  const spawnR = Math.hypot(x, z);
  const y = getStadiumHeight(spawnR);

  const tx = -Math.sin(launchAngle) * shoot.spinDir;
  const tz = Math.cos(launchAngle) * shoot.spinDir;
  const rx = -Math.cos(launchAngle);
  const rz = -Math.sin(launchAngle);

  let vx: number;
  let vz: number;
  if (shoot.launchDir) {
    const dLen = Math.hypot(shoot.launchDir.x, shoot.launchDir.z);
    const dx = dLen > 1e-4 ? shoot.launchDir.x / dLen : tx;
    const dz = dLen > 1e-4 ? shoot.launchDir.z / dLen : tz;
    // ドラッグの強さと角度に応じて射出方向へ勢いよく初速を与える＋自然な周回成分を少しブレンド
    const launchSpeed = (3.8 + tiltRatio * 4.8) * shoot.power;
    const swirlBias = 1.45 * shoot.power;
    vx = dx * launchSpeed + tx * swirlBias;
    vz = dz * launchSpeed + tz * swirlBias;
  } else {
    const tangentSpeed =
      id === 'cpu'
        ? (1.2 + tiltRatio * 1.6) * shoot.power
        : (1.5 + tiltRatio * 4.8) * shoot.power;
    const inwardSpeed =
      id === 'cpu'
        ? (2.6 - tiltRatio * 0.4) * shoot.power
        : (3.2 - tiltRatio * 0.9) * shoot.power;
    vx = tx * tangentSpeed + rx * inwardSpeed;
    vz = tz * tangentSpeed + rz * inwardSpeed;
  }

  const initialTiltAngle = launchAngle + 0.5;
  // 射出タイミング＆引き抜き速度に応じた角速度アップ（仕様通り 0% 〜 最大 +3.0%）
  const clampedOmegaBonus = Math.max(0, Math.min(0.03, shoot.omegaBonusRatio ?? 0));
  const initialOmega = INITIAL_OMEGA * (1 + clampedOmegaBonus);
  const meanRadius = computeMeanRadius(loadout.top.profile);

  return {
    id,
    radius: meanRadius,
    // 中段パーツの重量・持久ボーナスをベイ全体の物理性能へ直接反映
    mass: Math.max(0.7, loadout.top.mass + loadout.mid.massBonus),
    inertia: Math.max(0.7, loadout.top.inertia + loadout.mid.inertiaBonus),
    friction: loadout.bottom.friction,
    grip: loadout.bottom.grip,
    tipWidth: loadout.bottom.tipWidth,
    tipMaterial: loadout.bottom.tipMaterial,
    recovery: loadout.bottom.recovery,
    staminaDrain: loadout.bottom.staminaDrain,
    burstResistance: loadout.mid.burstResistance,
    heightOffset: loadout.mid.heightOffset,
    heightLabel: loadout.mid.heightLabel,
    spinDir: shoot.spinDir,
    profile: loadout.top.profile,
    modelPaths: {
      top: loadout.top.modelPath,
      mid: loadout.mid.modelPath,
      bottom: loadout.bottom.modelPath,
    },
    pos: { x, y, z },
    vel: { x: vx, z: vz },
    spinAngle: 0,
    omega: initialOmega,
    maxOmega: initialOmega,
    tilt: {
      x: Math.cos(initialTiltAngle) * tiltRad * 0.58,
      z: Math.sin(initialTiltAngle) * tiltRad * 0.58,
    },
    tiltVel: { x: 0, z: 0 },
    burstDamage: 0,
    onAccelRail: false,
    isScraping: false,
    isCollapsing: false,
    precessPhase: shoot.launchAngleRad,
    isOut: false,
    isStopped: false,
    isBursted: false,
    fallVelY: 0,
    airOffsetY: 0,
    airVelY: 0,
    xDashTimer: 0,
    xDashPhase: 'none',
    xDashCooldown: 0.75,
    knockbackTimer: 0,
    gimmicks: {
      mid: createGimmickSlotState('mid', loadout.mid.gimmickId),
      bottom: createGimmickSlotState('bottom', loadout.bottom.gimmickId),
    },
    visualWingScale: 1.0,
    burstDebris: null,
  };
}

function createBurstDebris(bey: BeyState): BurstDebrisState {
  const baseAngle = Math.atan2(bey.vel.z, bey.vel.x) || 0;
  const makePiece = (
    offsetY: number,
    angleShift: number,
    outSpeed: number,
    upSpeed: number,
    spinScale: number,
  ): BurstPieceState => {
    const a = baseAngle + angleShift;
    return {
      pos: { x: bey.pos.x, y: bey.pos.y + offsetY, z: bey.pos.z },
      vel: {
        x: bey.vel.x * 0.35 + Math.cos(a) * outSpeed,
        y: upSpeed,
        z: bey.vel.z * 0.35 + Math.sin(a) * outSpeed,
      },
      rot: { x: bey.tilt.z, y: -bey.spinAngle, z: -bey.tilt.x },
      rotVel: {
        x: (Math.random() - 0.5) * 14 * spinScale,
        y: bey.spinDir * (12 + Math.random() * 10),
        z: (Math.random() - 0.5) * 14 * spinScale,
      },
    };
  };

  return {
    top: makePiece(0.42, 0.35, 5.4, 7.6, 1.2),
    mid: makePiece(0.24, 2.45, 4.4, 5.4, 1.0),
    bottom: makePiece(0.08, -1.9, 3.4, 3.8, 0.9),
  };
}

function stepBurstPiece(piece: BurstPieceState, dt: number): void {
  piece.vel.y -= GRAVITY * dt;
  piece.pos.x += piece.vel.x * dt;
  piece.pos.y += piece.vel.y * dt;
  piece.pos.z += piece.vel.z * dt;

  piece.rot.x += piece.rotVel.x * dt;
  piece.rot.y += piece.rotVel.y * dt;
  piece.rot.z += piece.rotVel.z * dt;

  const r = Math.hypot(piece.pos.x, piece.pos.z);
  const floorY =
    r <= STADIUM_CONFIG.bowlRadius + 0.35
      ? getStadiumHeight(r) + 0.08
      : STADIUM_CONFIG.pocketFloorY + 0.08;

  if (piece.pos.y < floorY) {
    piece.pos.y = floorY;
    if (piece.vel.y < -1.1) {
      piece.vel.y = -piece.vel.y * 0.42;
      piece.vel.x *= 0.72;
      piece.vel.z *= 0.72;
      piece.rotVel.x *= 0.68;
      piece.rotVel.z *= 0.68;
    } else {
      piece.vel.y = 0;
      piece.vel.x *= 1 - 4.5 * dt;
      piece.vel.z *= 1 - 4.5 * dt;
      piece.rotVel.x *= 1 - 5.0 * dt;
      piece.rotVel.y *= 1 - 4.0 * dt;
      piece.rotVel.z *= 1 - 5.0 * dt;
    }
  }
}

export class MacroEngine {
  private readonly microEngine: MicroEngine;
  private state: MacroWorldState;
  private accumulator = 0;
  private pendingFinishTimer = -1;
  private skillCamTimer = 0;
  private skillCamTargetId: BeyId | null = null;
  private smoothedTimeScale = 1.0;

  private cpuRivalIndex = 0;
  private cpuSelection: LoadoutSelection;
  private plannedCpuSpawn: { x: number; z: number } = { x: 0, z: -2.4 };
  private plannedCpuTiltDeg = 10;

  constructor() {
    this.microEngine = new MicroEngine();
    this.cpuSelection = getCpuRivalSelection(0);
    this.rollCpuLaunchPlan();
    this.state = this.buildReadyState(16, getDefaultSelection('player'));
  }

  /**
   * CPU が自機のパーツ特性（アタック／バランス／持久・防御）とランダム性に応じて
   * スタジアム内の好きな射出位置と傾きを自由に決定する
   */
  private rollCpuLaunchPlan(avoidPos?: { x: number; z: number }): void {
    const loadout = resolveLoadout(this.cpuSelection);
    const friction = loadout.bottom.friction;
    const minDistFromPlayer = 2.25;

    let minR = 1.5;
    let maxR = 4.25;
    let minTilt = 6;
    let maxTilt = 20;

    if (friction >= 0.55) {
      // アタック系 CPU：外周 X-LINE や花びら強襲を狙う自由配置
      minR = 2.95;
      maxR = 4.65;
      minTilt = 14;
      maxTilt = 28;
    } else if (friction < 0.4) {
      // 持久・ディフェンス系 CPU：中央寄り〜中盤の自由スポット
      minR = 1.05;
      maxR = 2.75;
      minTilt = 3;
      maxTilt = 12;
    }

    let chosenX = 0;
    let chosenZ = -2.4;
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const ang = Math.random() * Math.PI * 2;
      const rad = minR + Math.random() * (maxR - minR);
      const cx = Math.cos(ang) * rad;
      const cz = Math.sin(ang) * rad;
      if (
        !avoidPos ||
        Math.hypot(cx - avoidPos.x, cz - avoidPos.z) >= minDistFromPlayer
      ) {
        chosenX = cx;
        chosenZ = cz;
        break;
      }
      if (attempt === 23) {
        const fallbackAng = Math.atan2(avoidPos.z, avoidPos.x) + Math.PI * 0.72;
        chosenX = Math.cos(fallbackAng) * ((minR + maxR) * 0.5);
        chosenZ = Math.sin(fallbackAng) * ((minR + maxR) * 0.5);
      }
    }

    this.plannedCpuSpawn = { x: chosenX, z: chosenZ };
    this.plannedCpuTiltDeg = minTilt + Math.random() * (maxTilt - minTilt);
  }

  public getState(): Readonly<MacroWorldState> {
    return this.state;
  }

  /**
   * マッチングで決定した CPU ライバルの装備を明示的に設定する
   */
  public setCpuSelection(selection: LoadoutSelection): void {
    this.cpuSelection = { ...selection };
    this.rollCpuLaunchPlan();
  }

  /**
   * 試合開始前（シュート待機状態）へリセット
   */
  public resetToReady(
    playerTiltDeg: number,
    playerSelection: LoadoutSelection = getDefaultSelection('player'),
    rotateCpuIfFinished = false,
  ): void {
    if (rotateCpuIfFinished && this.state.phase === 'finished') {
      this.cpuRivalIndex += 1;
      this.cpuSelection = getCpuRivalSelection(this.cpuRivalIndex);
    }
    this.rollCpuLaunchPlan();
    this.accumulator = 0;
    this.pendingFinishTimer = -1;
    this.skillCamTimer = 0;
    this.skillCamTargetId = null;
    this.smoothedTimeScale = 1.0;
    this.microEngine.reset();
    this.state = this.buildReadyState(playerTiltDeg, playerSelection);
  }

  /**
   * 待機中のプレイヤー傾き・パーツ構成プレビューを更新
   */
  public setReadyPreview(
    playerTiltDeg: number,
    playerSelection: LoadoutSelection,
  ): void {
    if (this.state.phase !== 'ready') return;
    this.state = this.buildReadyState(playerTiltDeg, playerSelection);
  }

  /**
   * シュート実行してバトル開始（任意ドロップ座標＆ドラッグ射出ベクトル対応）
   */
  public launch(
    playerTiltDeg: number,
    playerSelection: LoadoutSelection = getDefaultSelection('player'),
    customShoot?: {
      spawnPos?: { x: number; z: number };
      launchDir?: { x: number; z: number };
      power?: number;
      omegaBonusRatio?: number;
    },
  ): void {
    this.accumulator = 0;
    this.pendingFinishTimer = -1;
    this.skillCamTimer = 0;
    this.skillCamTargetId = null;
    this.smoothedTimeScale = 1.0;
    this.microEngine.reset();

    const playerLaunchAngle = Math.PI * 0.52 + (Math.random() - 0.5) * 0.14;

    const playerBey = createBeyState(
      'player',
      resolveLoadout(playerSelection),
      {
        tiltDeg: playerTiltDeg,
        launchAngleRad: playerLaunchAngle,
        power: customShoot?.power ?? 1.0,
        spinDir: 1,
        spawnPos: customShoot?.spawnPos,
        launchDir: customShoot?.launchDir,
        omegaBonusRatio: customShoot?.omegaBonusRatio ?? 0,
      },
    );

    // CPU が事前に自由に選んだ射出地点を使用（プレイヤーと近すぎる場合のみ自由な別地点へ再選定）
    if (
      Math.hypot(
        this.plannedCpuSpawn.x - playerBey.pos.x,
        this.plannedCpuSpawn.z - playerBey.pos.z,
      ) < 2.15
    ) {
      this.rollCpuLaunchPlan({ x: playerBey.pos.x, z: playerBey.pos.z });
    }
    const cpuPos = this.plannedCpuSpawn;
    const cpuAngle = Math.atan2(cpuPos.z, cpuPos.x);
    const cpuLoadout = resolveLoadout(this.cpuSelection);
    const rLen = Math.max(1e-4, Math.hypot(cpuPos.x, cpuPos.z));
    const toCenterX = -cpuPos.x / rLen;
    const toCenterZ = -cpuPos.z / rLen;
    const tangX = -cpuPos.z / rLen;
    const tangZ = cpuPos.x / rLen;
    // アタック系 CPU は接線寄り、持久・防御系は中央寄りに自由射出ベクトルを決定
    const tangentBias = cpuLoadout.bottom.friction >= 0.55 ? 0.85 : 0.42;
    const cpuDirX = toCenterX * 0.65 + tangX * (tangentBias + (Math.random() - 0.5) * 0.35);
    const cpuDirZ = toCenterZ * 0.65 + tangZ * (tangentBias + (Math.random() - 0.5) * 0.35);
    const cpuDirLen = Math.max(1e-4, Math.hypot(cpuDirX, cpuDirZ));

    const cpuBey = createBeyState('cpu', cpuLoadout, {
      tiltDeg: this.plannedCpuTiltDeg,
      launchAngleRad: cpuAngle,
      power: 0.96 + Math.random() * 0.12,
      spinDir: 1,
      spawnPos: { x: cpuPos.x, z: cpuPos.z },
      launchDir: { x: cpuDirX / cpuDirLen, z: cpuDirZ / cpuDirLen },
      omegaBonusRatio: Math.random() * 0.022,
    });

    this.state = {
      phase: 'running',
      elapsed: 0,
      beys: [playerBey, cpuBey],
      result: { winner: null, finishType: 'none' },
      recentCollisions: [],
      recentGimmicks: [],
      recentActions: [],
      micro: this.microEngine.getCameraFocus(),
      cameraCue: createEmptyCameraCue(),
      effectiveTimeScale: 1.0,
    };
  }

  /**
   * プレイヤーからの中段スキル発動（1試合1回限定・発動時はスロー＋追従カメラ発動！）
   */
  public triggerPlayerGimmick(slot: GimmickSlot): boolean {
    if (this.state.phase !== 'running' || slot !== 'mid') return false;
    const isSlow = this.microEngine.getCameraFocus().active;
    const ok = tryActivateGimmick(
      this.state.beys[0],
      'mid',
      isSlow,
      this.state.elapsed,
      this.state.recentGimmicks,
      this.state.beys[1].pos,
    );
    if (ok) {
      this.skillCamTimer = SKILL_CAM_DURATION_SEC;
      this.skillCamTargetId = 'player';
    }
    return ok;
  }

  /**
   * 固定タイムステップ（1/120s）＋ ミクロ物理の timeScale 制御
   * AGENTS.md 3.1: スローモーション時は FIXED_DT を変えず timeScale のみで制御する
   */
  public update(rawDeltaTime: number): void {
    if (this.state.phase !== 'running') {
      return;
    }

    const clampedDt = Math.min(Math.max(rawDeltaTime, 0), MAX_FRAME_DT);
    this.state.recentCollisions.length = 0;
    this.state.recentGimmicks.length = 0;
    this.state.recentActions.length = 0;

    if (this.skillCamTimer > 0) {
      this.skillCamTimer = Math.max(0, this.skillCamTimer - clampedDt);
      if (this.skillCamTimer === 0) {
        this.skillCamTargetId = null;
      }
    }

    // 実時間進行（ヒットストップ解除・スロー余韻・シェイク減衰）
    this.microEngine.tickRealTime(
      clampedDt,
      this.state.beys[0],
      this.state.beys[1],
      this.state.recentCollisions,
    );

    // 決着確定後の余韻タイマー（倒れ込み・場外落下を見届けてから結果オーバーレイを出す）
    if (this.pendingFinishTimer >= 0) {
      this.pendingFinishTimer -= clampedDt;
      if (this.pendingFinishTimer <= 0) {
        this.finalizeMatchResult();
        this.state.micro = this.microEngine.getCameraFocus();
        this.state.cameraCue = createEmptyCameraCue();
        this.state.effectiveTimeScale = 1.0;
        return;
      }
    }

    // ヒットストップ明けの決着判定
    this.checkMatchConclusion();
    if (this.state.phase !== 'running') {
      this.state.micro = this.microEngine.getCameraFocus();
      this.state.cameraCue = createEmptyCameraCue();
      this.state.effectiveTimeScale = 1.0;
      return;
    }

    // カメラが動く演出（衝突スロー・空中浮きローアングル・技発動追従）ではすべてスローモーションを適用。
    // スロー終了時はカメラが俯瞰へ戻る約 0.28s のあいだ滑らかに加速復帰させ、戻り中の展開見逃しを防止！
    const preCue = this.computeDynamicCameraCue();
    const rawTargetScale = this.computeEffectiveTimeScale(preCue);
    if (rawTargetScale <= this.smoothedTimeScale) {
      // スロー／ヒットストップ突入は即座に反映
      this.smoothedTimeScale = rawTargetScale;
    } else {
      // 通常速度への復帰はカメラ戻りに合わせて滑らかにランプアップ（約 0.28s）
      this.smoothedTimeScale = Math.min(
        rawTargetScale,
        this.smoothedTimeScale + clampedDt * 2.8,
      );
    }
    const timeScale = this.smoothedTimeScale;
    this.state.effectiveTimeScale = timeScale;
    this.accumulator += clampedDt * timeScale;

    let steps = 0;
    const maxStepsPerFrame = 8;
    while (this.accumulator >= FIXED_DT && steps < maxStepsPerFrame) {
      this.stepFixed(FIXED_DT);
      this.accumulator -= FIXED_DT;
      steps += 1;

      // ヒットストップ突入または試合終了時は即座にステップを止める
      if (this.microEngine.getTimeScale() === 0 || this.state.phase !== 'running') {
        this.accumulator = 0;
        break;
      }
    }

    this.state.micro = this.microEngine.getCameraFocus();
    this.state.cameraCue = this.computeDynamicCameraCue();
    const postScale = this.computeEffectiveTimeScale(this.state.cameraCue);
    if (postScale < this.smoothedTimeScale) {
      this.smoothedTimeScale = postScale;
    }
    this.state.effectiveTimeScale = this.smoothedTimeScale;
  }

  private computeEffectiveTimeScale(cue: DynamicCameraCue): number {
    const microScale = this.microEngine.getTimeScale();
    let cueScale = 1.0;
    if (cue.kind === 'air' && cue.weight > 0.02) {
      // 空中浮き上がりローアングル時はスローモーション（最小 0.26）
      cueScale = 1.0 - cue.weight * 0.74;
    } else if (cue.kind === 'skill' && cue.weight > 0.02) {
      // 技発動追従カメラ時はスローモーション（最小 0.24）
      cueScale = 1.0 - cue.weight * 0.76;
    }
    return Math.min(microScale, cueScale);
  }

  private buildReadyState(
    playerTiltDeg: number,
    playerSelection: LoadoutSelection,
  ): MacroWorldState {
    const playerBey = createBeyState(
      'player',
      resolveLoadout(playerSelection),
      {
        tiltDeg: playerTiltDeg,
        launchAngleRad: Math.PI * 0.52,
        power: 1.0,
        spinDir: 1,
      },
    );
    const cpuBey = createBeyState('cpu', resolveLoadout(this.cpuSelection), {
      tiltDeg: this.plannedCpuTiltDeg,
      launchAngleRad: Math.atan2(this.plannedCpuSpawn.z, this.plannedCpuSpawn.x),
      power: 0.98,
      spinDir: 1,
      spawnPos: { x: this.plannedCpuSpawn.x, z: this.plannedCpuSpawn.z },
    });

    playerBey.vel.x = 0;
    playerBey.vel.z = 0;
    cpuBey.vel.x = 0;
    cpuBey.vel.z = 0;

    return {
      phase: 'ready',
      elapsed: 0,
      beys: [playerBey, cpuBey],
      result: { winner: null, finishType: 'none' },
      recentCollisions: [],
      recentGimmicks: [],
      recentActions: [],
      micro: this.microEngine.getCameraFocus(),
      cameraCue: createEmptyCameraCue(),
      effectiveTimeScale: 1.0,
    };
  }

  private stepFixed(dt: number): void {
    this.state.elapsed += dt;

    const prevGimmickLen = this.state.recentGimmicks.length;
    evaluateCpuGimmickAI(
      this.state.beys[1],
      this.state.beys[0].pos,
      this.microEngine.getCameraFocus().active,
      this.state.elapsed,
      this.state.recentGimmicks,
    );
    if (this.state.recentGimmicks.length > prevGimmickLen && this.skillCamTimer <= 0) {
      this.skillCamTimer = SKILL_CAM_DURATION_SEC * 0.85;
      this.skillCamTargetId = 'cpu';
    }

    for (let i = 0; i < 2; i += 1) {
      const bey = this.state.beys[i];
      stepGimmickTimers(bey, dt);
      this.integrateBey(bey, dt);
    }

    this.microEngine.stepPhysics(
      dt,
      this.state.elapsed,
      this.state.beys[0],
      this.state.beys[1],
      this.state.recentCollisions,
    );

    this.checkMatchConclusion();
  }

  private computeDynamicCameraCue(): DynamicCameraCue {
    const [player, cpu] = this.state.beys;

    // 1. 空中浮き上がりローアングル（本当に大きく打ち上がった決定的な瞬間のみ発動！）
    const pAir = !player.isOut && !player.isBursted ? player.airOffsetY : 0;
    const cAir = !cpu.isOut && !cpu.isBursted ? cpu.airOffsetY : 0;
    const maxAir = Math.max(pAir, cAir);
    if (maxAir > 0.28) {
      const target = pAir >= cAir ? player : cpu;
      return {
        kind: 'air',
        targetBeyId: target.id,
        targetPos: { ...target.pos },
        targetVel: { ...target.vel },
        weight: Math.min(1, (maxAir - 0.24) / 0.40),
        airHeight: maxAir,
      };
    }

    // 2. 技（ギミック）発動追従カメラ（X-DASH はカメラ追従なし・俯瞰維持）
    if (this.skillCamTimer > 0 && this.skillCamTargetId) {
      const target = this.skillCamTargetId === 'player' ? player : cpu;
      if (!target.isOut && !target.isBursted) {
        const w =
          this.skillCamTimer > SKILL_CAM_DURATION_SEC - 0.15
            ? (SKILL_CAM_DURATION_SEC - this.skillCamTimer) / 0.15
            : Math.min(1, this.skillCamTimer / 0.25);
        return {
          kind: 'skill',
          targetBeyId: target.id,
          targetPos: { ...target.pos },
          targetVel: { ...target.vel },
          weight: Math.max(0, Math.min(1, w)),
          airHeight: target.airOffsetY,
        };
      }
    }

    return createEmptyCameraCue();
  }

  private integrateBey(bey: BeyState, dt: number): void {
    if (bey.isStopped) {
      // 横倒し停止後はその場で静かに減速・完全静止させる
      bey.vel.x *= 1 - 6.0 * dt;
      bey.vel.z *= 1 - 6.0 * dt;
      bey.pos.x += bey.vel.x * dt;
      bey.pos.z += bey.vel.z * dt;
      bey.pos.y = getStadiumHeight(Math.hypot(bey.pos.x, bey.pos.z));
      bey.omega = Math.max(0, bey.omega - 8.0 * dt);
      bey.spinAngle += bey.omega * bey.spinDir * dt;
      // 最終静止姿勢（横倒し角 MAX_FALLEN_TILT_RAD）へ滑らかに落ち着かせる
      const tm = Math.hypot(bey.tilt.x, bey.tilt.z);
      if (tm > 1e-4 && tm < MAX_FALLEN_TILT_RAD) {
        const nextTm = Math.min(MAX_FALLEN_TILT_RAD, tm + 1.4 * dt);
        const s = nextTm / tm;
        bey.tilt.x *= s;
        bey.tilt.z *= s;
      }
      return;
    }

    if (bey.isBursted) {
      if (!bey.burstDebris) {
        bey.burstDebris = createBurstDebris(bey);
      }
      stepBurstPiece(bey.burstDebris.top, dt);
      stepBurstPiece(bey.burstDebris.mid, dt);
      stepBurstPiece(bey.burstDebris.bottom, dt);
      return;
    }

    if (bey.isOut) {
      bey.pos.x += bey.vel.x * dt;
      bey.pos.z += bey.vel.z * dt;
      bey.fallVelY -= GRAVITY * dt;
      bey.pos.y = Math.max(
        STADIUM_CONFIG.pocketFloorY,
        bey.pos.y + bey.fallVelY * dt,
      );
      bey.vel.x *= 1 - 1.5 * dt;
      bey.vel.z *= 1 - 1.5 * dt;
      bey.omega = Math.max(0, bey.omega - 12 * dt);
      bey.spinAngle += bey.omega * bey.spinDir * dt;
      return;
    }

    const r = Math.hypot(bey.pos.x, bey.pos.z);
    const invR = r > 1e-5 ? 1 / r : 0;
    const rx = r > 1e-5 ? bey.pos.x * invR : 0;
    const rz = r > 1e-5 ? bey.pos.z * invR : 0;
    const tx = -rz * bey.spinDir;
    const tz = rx * bey.spinDir;

    // 1. 複合バンク型すり鉢の傾斜による中心向き重力成分（外周ハイバンクほど強く押し戻す）
    const slope = getStadiumSlope(r);
    const slopeAccel = (GRAVITY * slope) / (1 + slope * slope);
    let ax = -rx * slopeAccel;
    let az = -rz * slopeAccel;

    const mods = computeEffectiveModifiers(bey);
    const effFriction = bey.friction * mods.frictionMultiplier;
    const effRecovery = bey.recovery * mods.recoveryMultiplier;
    const effStaminaDrain = bey.staminaDrain * mods.staminaDrainMultiplier;

    // 2. 回転＋軸先の太さ(friction)＋傾きによる接線推進力
    // 太軸(高friction)は外周まで暴れて動き回り、細軸(低friction)は中央皿でピタッと安定！
    const tiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
    const spinFactor = Math.min(1, bey.omega / INITIAL_OMEGA);
    const widthMoveScale =
      bey.tipWidth === 'wide' ? 1.24 : bey.tipWidth === 'thin' ? 0.62 : 0.95;

    const driveStrength =
      effFriction * widthMoveScale * spinFactor * (0.28 + tiltMag * 9.5);
    ax += tx * driveStrength;
    az += tz * driveStrength;

    // 歳差傾きによる花びら軌道のうねり（太軸ほど大きく動き、細軸ほど中央に収束）
    if (tiltMag > 1e-4) {
      const precessDrive = effFriction * widthMoveScale * spinFactor * 8.8;
      ax += -bey.tilt.z * bey.spinDir * precessDrive;
      az += bey.tilt.x * bey.spinDir * precessDrive;
    }

    if (bey.xDashCooldown > 0) {
      bey.xDashCooldown = Math.max(0, bey.xDashCooldown - dt);
    }
    if (bey.knockbackTimer > 0) {
      bey.knockbackTimer = Math.max(0, bey.knockbackTimer - dt);
    }

    // 3. ベイブレード X 式エクストリームダッシュ（ギヤレール完全吸着爆走 → 中央強襲ダイブ）
    const tangentialVel = bey.vel.x * tx + bey.vel.z * tz;
    const inRailZone =
      r >= STADIUM_CONFIG.railInnerRadius - 0.3 &&
      r <= STADIUM_CONFIG.railOuterRadius + 0.16 &&
      bey.airOffsetY < 0.18;

    if (
      bey.xDashTimer <= 0 &&
      bey.xDashCooldown <= 0 &&
      bey.knockbackTimer <= 0 &&
      !bey.isCollapsing &&
      inRailZone &&
      bey.omega > 15 &&
      tangentialVel > 1.45
    ) {
      bey.xDashTimer = XDASH_TOTAL_SEC;
      bey.xDashPhase = 'rail';
      bey.xDashCooldown = XDASH_COOLDOWN_SEC;
      this.state.recentActions.push({
        type: 'xdash_start',
        beyId: bey.id,
        pos: { x: bey.pos.x, y: bey.pos.y + 0.3, z: bey.pos.z },
        intensity: 1.25,
      });
    }

    bey.onAccelRail = inRailZone || bey.xDashTimer > 0;

    if (bey.xDashTimer > 0) {
      bey.xDashTimer = Math.max(0, bey.xDashTimer - dt);
      const dashElapsed = XDASH_TOTAL_SEC - bey.xDashTimer;

      if (dashElapsed < XDASH_RAIL_END_SEC) {
        // Phase 1: エクストリームライン（外周ギヤレール）に完全吸着して超高速爆走（絶対に場外しない）
        bey.xDashPhase = 'rail';
        const targetRailR = STADIUM_CONFIG.xLineTrackRadius;
        const radialErr = targetRailR - r;
        const railSpeed = 19.5 + effFriction * 3.2;
        bey.vel.x = tx * railSpeed + rx * radialErr * 16.0;
        bey.vel.z = tz * railSpeed + rz * radialErr * 16.0;
      } else {
        // Phase 2: ギヤレールからスタジアムど真ん中 (0, 0) へ一直線にエクストリーム突撃ダイブ！
        if (bey.xDashPhase !== 'dive') {
          bey.xDashPhase = 'dive';
          const dx = -bey.pos.x;
          const dz = -bey.pos.z;
          const dLen = Math.max(1e-4, Math.hypot(dx, dz));
          const diveSpeed = 19.8 + effFriction * 3.2;
          bey.vel.x = (dx / dLen) * diveSpeed;
          bey.vel.z = (dz / dLen) * diveSpeed;
        }
      }

      if (bey.xDashTimer === 0) {
        bey.xDashPhase = 'none';
      }
    } else {
      // 通常時（非 X-DASH）：軸先素材の滑りにくさ(grip)が吹っ飛びブレーキ＆踏ん張りに直結！
      const speed = Math.hypot(bey.vel.x, bey.vel.z);
      const gripKnockbackBrake =
        bey.knockbackTimer > 0 ? bey.grip * 1.48 : bey.grip * 0.14;
      const linearDrag =
        0.26 +
        effFriction * 0.18 +
        gripKnockbackBrake +
        mods.guardBrakeDrag +
        (bey.isScraping ? 1.8 : 0);
      const quadDrag = 0.015 * speed;
      const totalDrag = linearDrag + quadDrag;
      ax -= bey.vel.x * totalDrag;
      az -= bey.vel.z * totalDrag;

      bey.vel.x += ax * dt;
      bey.vel.z += az * dt;
    }

    const maxSpeed = 28.5;
    const newSpeed = Math.hypot(bey.vel.x, bey.vel.z);
    if (newSpeed > maxSpeed) {
      const scale = maxSpeed / newSpeed;
      bey.vel.x *= scale;
      bey.vel.z *= scale;
    }

    bey.pos.x += bey.vel.x * dt;
    bey.pos.z += bey.vel.z * dt;

    // 空中浮き上がり物理（衝突アッパー・X-DASH被弾で空中に浮いて着地バウンド！）
    if (bey.airOffsetY > 0 || bey.airVelY > 0) {
      bey.airVelY -= GRAVITY * 0.92 * dt;
      bey.airOffsetY += bey.airVelY * dt;
      if (bey.airOffsetY <= 0) {
        bey.airOffsetY = 0;
        if (bey.airVelY < -2.4) {
          this.state.recentActions.push({
            type: 'air_land',
            beyId: bey.id,
            pos: {
              x: bey.pos.x,
              y: getStadiumHeight(Math.hypot(bey.pos.x, bey.pos.z)) + 0.05,
              z: bey.pos.z,
            },
            intensity: Math.min(1.5, Math.abs(bey.airVelY) * 0.16),
          });
          bey.airVelY = -bey.airVelY * 0.30;
        } else {
          bey.airVelY = 0;
        }
      }
    }

    // 5. 外周ガード壁リバウンド・オーバーポケット（リップ段差突破）・稀な壁越えオーバー判定
    const nextR = Math.hypot(bey.pos.x, bey.pos.z);
    const maxWallR = STADIUM_CONFIG.bowlRadius - bey.radius * 0.62;
    if (nextR > maxWallR) {
      const angle = Math.atan2(bey.pos.z, bey.pos.x);
      const inPocket = isAngleInOverPocket(angle);
      const nx = bey.pos.x / nextR;
      const nz = bey.pos.z / nextR;
      const radialOutVel = bey.vel.x * nx + bey.vel.z * nz;

      // X-DASH 中はギヤレール完全ロックのため絶対に場外しない（自爆完全防止！）
      if (bey.xDashTimer > 0) {
        const clampedR = Math.min(maxWallR - 0.08, STADIUM_CONFIG.xLineTrackRadius + 0.18);
        bey.pos.x = nx * clampedR;
        bey.pos.z = nz * clampedR;
        if (radialOutVel > 0) {
          bey.vel.x -= 1.25 * radialOutVel * nx;
          bey.vel.z -= 1.25 * radialOutVel * nz;
        }
      } else if (inPocket) {
        // オーバーポケット：被弾ノックバック中で強烈な勢い（または空中打ち上げ）がある場合のみオーバーリップを突破！
        const clearsOverLip =
          bey.knockbackTimer > 0 &&
          (radialOutVel > 10.2 ||
            (bey.airOffsetY > 0.38 && radialOutVel > 7.6));
        if (clearsOverLip) {
          bey.isOut = true;
          bey.fallVelY = Math.max(2.0, bey.airVelY + radialOutVel * 0.28);
          bey.xDashTimer = 0;
          bey.xDashPhase = 'none';
          return;
        }
        // リップ段差に弾かれてギリギリ踏みとどまる（熱い攻防＆火花演出！）
        bey.pos.x = nx * maxWallR;
        bey.pos.z = nz * maxWallR;
        if (radialOutVel > 0) {
          bey.vel.x -= (1 + WALL_RESTITUTION * 0.78) * radialOutVel * nx;
          bey.vel.z -= (1 + WALL_RESTITUTION * 0.78) * radialOutVel * nz;
          bey.vel.x -= nx * 1.5;
          bey.vel.z -= nz * 1.5;
          if (radialOutVel > 4.0) {
            this.state.recentActions.push({
              type: 'wall_bounce',
              beyId: bey.id,
              pos: {
                x: nx * STADIUM_CONFIG.bowlRadius,
                y: getStadiumHeight(STADIUM_CONFIG.bowlRadius) + STADIUM_CONFIG.pocketLipHeight,
                z: nz * STADIUM_CONFIG.bowlRadius,
              },
              intensity: Math.min(1.4, radialOutVel * 0.12),
            });
          }
        }
      } else {
        // 通常ガード壁：超高打ち上げ＆強ノックバックの「稀な」展開でのみ壁の上を超えるオーバー発生！
        const clearsHighWall =
          bey.knockbackTimer > 0 &&
          bey.airOffsetY > 1.22 &&
          radialOutVel > 12.2;
        if (clearsHighWall) {
          bey.isOut = true;
          bey.fallVelY = Math.max(2.8, bey.airVelY + 1.8);
          bey.xDashTimer = 0;
          bey.xDashPhase = 'none';
          return;
        }

        // 豪快な壁リバウンド（わずかに中心へ押し戻して中央再激突を生む！）
        bey.pos.x = nx * maxWallR;
        bey.pos.z = nz * maxWallR;

        if (radialOutVel > 0) {
          const tanX = -nz;
          const tanZ = nx;
          const tanV = bey.vel.x * tanX + bey.vel.z * tanZ;
          const newRadial = -radialOutVel * WALL_RESTITUTION - 1.55;
          const newTan = tanV * 0.84;
          bey.vel.x = nx * newRadial + tanX * newTan;
          bey.vel.z = nz * newRadial + tanZ * newTan;

          bey.tiltVel.x += nx * radialOutVel * 0.04;
          bey.tiltVel.z += nz * radialOutVel * 0.04;
          bey.omega = Math.max(0, bey.omega - radialOutVel * 0.09);

          if (radialOutVel > 3.8) {
            this.state.recentActions.push({
              type: 'wall_bounce',
              beyId: bey.id,
              pos: {
                x: nx * STADIUM_CONFIG.bowlRadius,
                y: getStadiumHeight(STADIUM_CONFIG.bowlRadius) + bey.airOffsetY + 0.32,
                z: nz * STADIUM_CONFIG.bowlRadius,
              },
              intensity: Math.min(1.6, radialOutVel * 0.13),
            });
          }
        }
      }
    }

    const finalR = Math.hypot(bey.pos.x, bey.pos.z);
    bey.pos.y = getStadiumHeight(finalR) + bey.airOffsetY;

    // 6. 姿勢（傾き）のジャイロ安定・歳差運動拡大・自然な横倒し
    if (bey.omega <= COLLAPSE_OMEGA) {
      bey.isCollapsing = true;
    }

    if (!bey.isCollapsing) {
      // 通常〜低速域：回転数が高いほどジャイロ復元が効き、衝突で大きく傾いても即死せず立て直す
      const gyroStability = Math.max(
        0,
        (bey.omega - COLLAPSE_OMEGA) / (INITIAL_OMEGA - COLLAPSE_OMEGA),
      );
      const restoreK = 5.2 * effRecovery * (0.35 + 0.65 * gyroStability);
      const tiltDamp = 2.2 + 2.4 * gyroStability;
      const precessRate = 4.6 + 2.6 * (1 - gyroStability);

      const tax =
        -restoreK * bey.tilt.x -
        tiltDamp * bey.tiltVel.x -
        precessRate * bey.tiltVel.z * bey.spinDir;
      const taz =
        -restoreK * bey.tilt.z -
        tiltDamp * bey.tiltVel.z +
        precessRate * bey.tiltVel.x * bey.spinDir;

      bey.tiltVel.x += tax * dt;
      bey.tiltVel.z += taz * dt;
      bey.tilt.x += bey.tiltVel.x * dt;
      bey.tilt.z += bey.tiltVel.z * dt;

      // 低回転帯（omega < 22）に入ったら歳差運動（グルングルン回る首振り）を徐々に育てる
      if (bey.omega < WOBBLE_START_OMEGA) {
        const lowRatio =
          (WOBBLE_START_OMEGA - bey.omega) /
          (WOBBLE_START_OMEGA - COLLAPSE_OMEGA);
        const targetWobble = 0.10 + lowRatio * lowRatio * 0.34; // 6° → 25° へ歳差拡大
        const precessOmega = 9.5 - lowRatio * 3.0;
        bey.precessPhase += precessOmega * bey.spinDir * dt;

        const targetTx = Math.cos(bey.precessPhase) * targetWobble;
        const targetTz = Math.sin(bey.precessPhase) * targetWobble;
        const blend = Math.min(1, dt * (2.6 + lowRatio * 3.2));
        bey.tilt.x += (targetTx - bey.tilt.x) * blend;
        bey.tilt.z += (targetTz - bey.tilt.z) * blend;
      } else {
        // 高回転時は傾き方向の現在位相を追従しておく
        const curMag = Math.hypot(bey.tilt.x, bey.tilt.z);
        if (curMag > 0.02) {
          bey.precessPhase = Math.atan2(bey.tilt.z, bey.tilt.x);
        }
      }

      // 高回転中に衝突で大きく傾いた場合は、外周エッジの床バウンド上限で受け止める（即スピンフィニッシュ防止！）
      const curTiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      if (curTiltMag > MAX_ACTIVE_TILT_RAD) {
        const nx = bey.tilt.x / curTiltMag;
        const nz = bey.tilt.z / curTiltMag;
        bey.tilt.x = nx * MAX_ACTIVE_TILT_RAD;
        bey.tilt.z = nz * MAX_ACTIVE_TILT_RAD;
        // 床を叩いて内向きに跳ね返る復元成分＋擦れによるスタミナ削り
        const outTiltVel = bey.tiltVel.x * nx + bey.tiltVel.z * nz;
        if (outTiltVel > 0) {
          bey.tiltVel.x -= 1.45 * outTiltVel * nx;
          bey.tiltVel.z -= 1.45 * outTiltVel * nz;
        }
      }

      const finalTiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      bey.isScraping = finalTiltMag >= SCRAPE_TILT_RAD;

      // 7. 角速度 ω（スタミナ）減衰
      const baseDrain = (1.45 + effFriction * 0.95) * effStaminaDrain;
      const tiltDrain = finalTiltMag * finalTiltMag * 7.2;
      const scrapeDrain = bey.isScraping ? 6.2 : 0;
      const railDrain = bey.onAccelRail ? 2.4 : 0;
      const totalDrain =
        (baseDrain + tiltDrain + scrapeDrain + railDrain) /
        Math.max(0.5, bey.inertia);

      bey.omega = Math.max(0, bey.omega - totalDrain * dt);
      bey.spinAngle += bey.omega * bey.spinDir * dt;
    } else {
      // 倒れ込みフェーズ（omega <= 10.5）：
      // 歳差運動が大きく円錐を描きながら床を擦って急減速し、最終的に完全に横倒しになって停止する
      const collapseProgress = Math.max(
        0,
        Math.min(1, 1 - bey.omega / COLLAPSE_OMEGA),
      );
      // 回転が落ちるにつれて首振りが重く大きくなる（25° → 78°）
      const targetTilt =
        0.44 + Math.pow(collapseProgress, 1.15) * (MAX_FALLEN_TILT_RAD - 0.44);
      const precessSpeed = Math.max(1.2, 6.8 * (1 - collapseProgress * 0.78));
      bey.precessPhase += precessSpeed * bey.spinDir * dt;

      const targetTx = Math.cos(bey.precessPhase) * targetTilt;
      const targetTz = Math.sin(bey.precessPhase) * targetTilt;
      const followRate = Math.min(1, dt * (5.0 + collapseProgress * 4.0));
      bey.tilt.x += (targetTx - bey.tilt.x) * followRate;
      bey.tilt.z += (targetTz - bey.tilt.z) * followRate;
      bey.tiltVel.x *= 1 - 6.0 * dt;
      bey.tiltVel.z *= 1 - 6.0 * dt;

      // 倒れ込み中は床を擦って移動速度も急減速しつつ小さくガタつく
      bey.vel.x *= 1 - (2.4 + collapseProgress * 3.5) * dt;
      bey.vel.z *= 1 - (2.4 + collapseProgress * 3.5) * dt;
      bey.isScraping = true;

      // 約 1.5〜2.5 秒かけてしっかり歳差拡大→横倒しを見せる減衰カーブ
      const collapseDrain =
        (3.0 + collapseProgress * 2.8) / Math.max(0.6, bey.inertia);
      bey.omega = Math.max(0, bey.omega - collapseDrain * dt);
      bey.spinAngle += bey.omega * bey.spinDir * dt;

      const fallenMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      if (bey.omega <= STOP_OMEGA && fallenMag >= FALLEN_TILT_RAD) {
        bey.omega = 0;
        bey.isStopped = true;
      }
    }
  }

  private checkMatchConclusion(): void {
    if (this.state.phase !== 'running' || this.pendingFinishTimer >= 0) return;

    const [player, cpu] = this.state.beys;
    const playerDown = player.isOut || player.isStopped || player.isBursted;
    const cpuDown = cpu.isOut || cpu.isStopped || cpu.isBursted;

    if (!playerDown && !cpuDown) return;

    // 決着確定後、倒れ込み・場外・バーストの余韻を見せてから結果オーバーレイを出す
    this.pendingFinishTimer = FINISH_OVERLAY_DELAY_SEC;
  }

  private finalizeMatchResult(): void {
    const [player, cpu] = this.state.beys;
    const playerDown = player.isOut || player.isStopped || player.isBursted;
    const cpuDown = cpu.isOut || cpu.isStopped || cpu.isBursted;

    this.state.phase = 'finished';

    if (playerDown && cpuDown) {
      this.state.result = { winner: 'draw', finishType: 'draw' };
      return;
    }

    if (cpuDown) {
      this.state.result = {
        winner: 'player',
        finishType: cpu.isBursted ? 'burst' : cpu.isOut ? 'over' : 'spin',
      };
      return;
    }

    this.state.result = {
      winner: 'cpu',
      finishType: player.isBursted ? 'burst' : player.isOut ? 'over' : 'spin',
    };
  }
}
