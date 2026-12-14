export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PolarProfile {
  /** 各角度での外周半径（360度をN分割: 例 72分割=5度刻み） */
  radius: number[];
  /** 刃の傾斜角（+: アッパー / -: スマッシュ / 0: フラット） */
  slopeAngle: number[];
}

export type MidGimmickId = 'none' | 'free_ring' | 'recoil_spring' | 'wing_deploy';
export type BottomGimmickId =
  | 'none'
  | 'mode_change'
  | 'anchor_lock'
  | 'bearing_guard';
export type AnyGimmickId = MidGimmickId | BottomGimmickId;
export type GimmickSlot = 'mid' | 'bottom';

export interface TopPart {
  id: string;
  name: string;
  modelPath: string;
  mass: number;
  inertia: number;
  /** 360度をN分割（例: 72分割=5度刻み）した外周形状プロファイル */
  profile: PolarProfile;
}

export interface MidPart {
  id: string;
  name: string;
  modelPath: string;
  heightOffset: number;
  burstResistance: number;
  gimmickId: MidGimmickId;
}

export interface BottomPart {
  id: string;
  name: string;
  modelPath: string;
  friction: number;
  recovery: number;
  staminaDrain: number;
  gimmickId: BottomGimmickId;
}

export interface BeyLoadout {
  top: TopPart;
  mid: MidPart;
  bottom: BottomPart;
}

export type BeyId = 'player' | 'cpu';

export interface ShootParams {
  /** シュート時の傾き角（度: 0 = 水平安定, 16 = 花びら軌道, 30 = 高速外周アタック） */
  tiltDeg: number;
  /** 投入位置のオフセット角（ラジアン） */
  launchAngleRad: number;
  /** 初速倍率（0.7〜1.3） */
  power: number;
  /** 回転方向（1: 右回転, -1: 左回転） */
  spinDir: 1 | -1;
  /** 任意着地座標（長押し位置から直接落下させる場合） */
  spawnPos?: Vec2;
  /** 任意射出方向ベクトル（正規化済み、ドラッグ方向から算出） */
  launchDir?: Vec2;
  /** 射出タイミング＆速度成功度による角速度ボーナス倍率（0 〜 0.03 = 最大 +3%） */
  omegaBonusRatio?: number;
}

export interface GimmickSlotState {
  readonly slot: GimmickSlot;
  readonly gimmickId: AnyGimmickId;
  readonly maxUses: number;
  usesLeft: number;
  activeTimer: number;
  maxDuration: number;
  cooldownTimer: number;
  /** mode_change 用: true=高摩擦アタック / false=低摩擦中央待機 */
  toggledAttackMode: boolean;
  /** recoil_spring 用: 衝突スロー中にジャスト入力されたか */
  justBoosted: boolean;
}

export interface BurstPieceState {
  pos: Vec3;
  vel: Vec3;
  rot: Vec3;
  rotVel: Vec3;
}

export interface BurstDebrisState {
  top: BurstPieceState;
  mid: BurstPieceState;
  bottom: BurstPieceState;
}

export interface BeyState {
  readonly id: BeyId;
  /** 平均外周半径（マクロ判定・トリガー用） */
  readonly radius: number;
  readonly mass: number;
  readonly inertia: number;
  readonly friction: number;
  readonly recovery: number;
  readonly staminaDrain: number;
  readonly burstResistance: number;
  readonly heightOffset: number;
  readonly spinDir: 1 | -1;
  /** 上段パーツの極座標外周プロファイル（ミクロ衝突参照用） */
  readonly profile: PolarProfile;
  /** 装着中3層パーツのGLBモデル相対パス（描画層の読み取り専用参照） */
  readonly modelPaths: {
    readonly top: string;
    readonly mid: string;
    readonly bottom: string;
  };
  /** ワールド位置（y はスタジアム表面高さから算出） */
  pos: Vec3;
  /** 水平速度成分 */
  vel: Vec2;
  /** 現在の自転角（ラジアン） */
  spinAngle: number;
  /** 角速度 ω（rad/s, スタミナ指標） */
  omega: number;
  /** 初期最大角速度（ゲージ表示用） */
  maxOmega: number;
  /** 傾きベクトル（X/Z軸周りの傾斜ラジアン） */
  tilt: Vec2;
  /** 傾き角速度 */
  tiltVel: Vec2;
  /** バースト蓄積ダメージ */
  burstDamage: number;
  /** 加速レール接触中フラグ */
  onAccelRail: boolean;
  /** 傾きによる床擦れフラグ */
  isScraping: boolean;
  /** 回転が尽きかけて歳差運動が拡大し倒れ込み中フラグ */
  isCollapsing: boolean;
  /** 歳差運動の現在位相角（ラジアン） */
  precessPhase: number;
  /** 場外（オーバー）状態 */
  isOut: boolean;
  /** 回転停止（スピンアウト）状態 */
  isStopped: boolean;
  /** バースト状態 */
  isBursted: boolean;
  /** 場外落下中の鉛直速度 */
  fallVelY: number;
  /** 衝突で空中に浮き上がっている高さ（すり鉢表面からのオフセット） */
  airOffsetY: number;
  /** 空中浮き上がり中の鉛直速度 */
  airVelY: number;
  /** エクストリームダッシュ残り時間（> 0 なら X-DASH 発動中） */
  xDashTimer: number;
  /** エクストリームダッシュフェーズ（rail: 外周ギヤ爆走 / dive: 中央強襲突撃） */
  xDashPhase: 'none' | 'rail' | 'dive';
  /** エクストリームダッシュ再発動クールダウン */
  xDashCooldown: number;
  /** 衝突による被弾ノックバック残り時間（> 0 のときのみオーバーリップ突破可能・自爆防止） */
  knockbackTimer: number;
  /** 中段・下段ギミックランタイム状態 */
  gimmicks: {
    mid: GimmickSlotState;
    bottom: GimmickSlotState;
  };
  /** 描画用：現在ウイング展開スケール倍率（1.0 通常 / 1.24 展開中） */
  visualWingScale: number;
  /** バースト発生時の3層パーツ物理飛散状態 */
  burstDebris: BurstDebrisState | null;
}

export type MicroContactKind = 'clash' | 'upper' | 'smash';

export interface CollisionEvent {
  pos: Vec3;
  intensity: number;
  timestamp: number;
  kind: MicroContactKind;
  /** 刃の噛み合い度合い（0〜1） */
  bladeEngagement: number;
  /** 反発係数（1.0超えの超反発を含む） */
  restitution: number;
  /** ヒットストップ発生フレーム数 */
  hitstopFrames: number;
  /** 優勢側（upper/smash の攻撃側、clash の場合は null） */
  attackerId: BeyId | null;
  /** リコイルスプリングによるカウンターが発動したか */
  recoilCounteredBy: BeyId | null;
}

export interface GimmickTriggerEvent {
  beyId: BeyId;
  slot: GimmickSlot;
  gimmickId: AnyGimmickId;
  label: string;
  isJust: boolean;
  pos: Vec3;
  timestamp: number;
}

export interface ActionVfxEvent {
  type: 'xdash_start' | 'wall_bounce' | 'air_land';
  beyId: BeyId;
  pos: Vec3;
  intensity: number;
}

export interface DynamicCameraCue {
  /** 現在フォーカスすべき演出種別（優先順: air > skill > none） */
  kind: 'none' | 'skill' | 'air';
  targetBeyId: BeyId | null;
  targetPos: Vec3;
  targetVel: Vec2;
  /** 演出強度 0..1 */
  weight: number;
  /** 空中浮き上がり高さ（ローアングル調整用） */
  airHeight: number;
}

export type MicroPhase = 'idle' | 'approach' | 'hitstop' | 'followthrough';

export interface MicroCameraFocus {
  /** ミクロ演出が有効かどうか */
  active: boolean;
  phase: MicroPhase;
  /** 2体の中間点（カメラ注視点） */
  focusPoint: Vec3;
  /** 衝突軸の法線方向（斜め下カメラ配置の基準） */
  axisDir: Vec2;
  /** 現在のタイムスケール（通常 1.0 / 衝突スロー 0.15 / ヒットストップ 0.0） */
  timeScale: number;
  /** カメラズーム強度（0〜1） */
  zoomWeight: number;
  /** インパクト直後のカメラシェイク強度（0〜1） */
  shakeIntensity: number;
  /** 直近の衝突種別（HUDフラッシュ表示用） */
  lastKind: MicroContactKind | null;
  /** 直近インパクトからの経過実時間（秒） */
  sinceImpactSec: number;
}

export type FinishType = 'none' | 'spin' | 'over' | 'burst' | 'draw';
export type MatchPhase = 'ready' | 'running' | 'finished';

export interface MatchResult {
  winner: BeyId | 'draw' | null;
  finishType: FinishType;
}

export interface MacroWorldState {
  phase: MatchPhase;
  elapsed: number;
  beys: [BeyState, BeyState];
  result: MatchResult;
  recentCollisions: CollisionEvent[];
  recentGimmicks: GimmickTriggerEvent[];
  recentActions: ActionVfxEvent[];
  micro: MicroCameraFocus;
  cameraCue: DynamicCameraCue;
  /** 衝突・空中浮き・技追従すべてを統合した実効タイムスケール */
  effectiveTimeScale: number;
}
