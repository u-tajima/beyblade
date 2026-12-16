import './style.css';
import type { CpuRivalProfile, LoadoutSelection } from './data/partsCatalog';
import { PlayerProgressStore } from './data/playerProgress';
import { MacroEngine, MAX_FRAME_DT } from './physics/macroEngine';
import { getStadiumHeight } from './physics/stadium';
import type { Vec3 } from './physics/types';
import {
  BeyRenderer,
  type HighlightLayer,
  type RenderDisplayMode,
  type ShootSequenceVisual,
} from './render/beyRenderer';
import { CameraDirector } from './render/cameraDirector';
import { SceneManager } from './render/sceneManager';
import { VfxManager } from './render/vfxManager';
import { BottomNav, type MainTabId } from './ui/bottomNav';
import { CustomizeOverlay } from './ui/customize';
import { GachaOverlay } from './ui/gacha';
import { HomeOverlay } from './ui/homeOverlay';
import { Hud, type ShootCutInRank, type ShootHudState } from './ui/hud';
import { MatchmakingOverlay } from './ui/matchmaking';
import { TitleScreen } from './ui/titleScreen';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) {
  throw new Error('#app element not found');
}

const ASSEMBLE_DURATION_SEC = 1.25;
const ASSEMBLE_SNAP_RATIO = 0.52;

// 3, 2, 1, GO!, SHOOOOT!!! の 5拍タイミング定数
const COUNTDOWN_STEP_SEC = 0.52;
const COUNTDOWN_TOTAL_SEC = COUNTDOWN_STEP_SEC * 3; // 1.56s で GO!
const GO_BEAT_DURATION_SEC = 0.52; // 4拍目 GO!（この間に落下着地＆タメ）
const DROP_FALL_DURATION_SEC = 0.22;
const SHOOT_BEAT_WINDOW_SEC = 0.85; // 5拍目 SHOOOOT!!! のドラッグ受付時間
const AUTO_LAUNCH_DRAG_PX = 140;
const LAUNCHER_EXIT_DURATION_SEC = 0.42;

const progressStore = new PlayerProgressStore();
const engine = new MacroEngine();
const sceneManager = new SceneManager(app);
const cameraDirector = new CameraDirector(sceneManager.camera);
const beyRenderer = new BeyRenderer(sceneManager.scene);
const vfxManager = new VfxManager(sceneManager.scene);

let appMode: RenderDisplayMode = 'showcase';
let assembledSelection: LoadoutSelection = progressStore.getAssembledLoadout();
let previewSelection: LoadoutSelection = { ...assembledSelection };
let highlightLayer: HighlightLayer = 'top';
let assembleTimer = 0;
let assembleSnapped = false;
let burstExplodedFlags: [boolean, boolean] = [false, false];
let rewardedCurrentMatch = false;

// 長押し 3-2-1-GO-SHOOOOT & ドラッグシュート状態
let activePointerId: number | null = null;
let shootStage: 'idle' | 'countdown' | 'go' | 'shoot' = 'idle';
let countdownTimer = 0;
let goTimer = 0;
let shootBeatTimer = 0;
let dropLanded = false;
let dropPoint: Vec3 = { x: 0, y: getStadiumHeight(2.6), z: 2.6 };
let holdScreen = { x: 0, y: 0 };
let dragAnchorScreen = { x: 0, y: 0 };
let dragCurrentScreen = { x: 0, y: 0 };
let dragStartedTime = 0;
let hasMovedInDrop = false;
let launcherExitTimer = 0;
let lastLaunchPoint: Vec3 = { x: 0, y: getStadiumHeight(2.6), z: 2.6 };

function resetShootSequence(): void {
  activePointerId = null;
  shootStage = 'idle';
  countdownTimer = 0;
  goTimer = 0;
  shootBeatTimer = 0;
  dropLanded = false;
  hasMovedInDrop = false;
}

/**
 * コンマ数秒のドラッグベクトルから射出方向・傾き角・シュートパワーを算出
 */
function computeDragLaunchParams(): {
  tiltDeg: number;
  power: number;
  launchDir: { x: number; z: number };
  tiltRad: number;
  powerRatio: number;
  isPerfect: boolean;
} {
  const dx = dragCurrentScreen.x - dragAnchorScreen.x;
  const dy = dragCurrentScreen.y - dragAnchorScreen.y;
  const dist = Math.hypot(dx, dy);
  const dur = Math.max(0.06, (performance.now() - dragStartedTime) / 1000);
  const speedPx = dist / dur;

  // ドラッグ距離と速さからシュートパワー（0.82〜1.24）を算出
  const distScore = Math.min(1, dist / 150);
  const speedScore = Math.min(1, speedPx / 1200);
  const powerRatio = Math.min(1, distScore * 0.55 + speedScore * 0.45);
  const power = 0.82 + powerRatio * 0.42;

  // 下向きドラッグからの左右オフセット角がそのままシュート傾き（0°〜32°）になる
  // 真下に引く → 水平安定（傾き小）、斜め下に払う → 傾斜アタック（花びら/外周レール）
  const lateralRatio = Math.min(1, Math.abs(dx) / Math.max(36, Math.abs(dy) + 28));
  const tiltDeg = Math.round(
    Math.min(34, 4 + lateralRatio * 24 + powerRatio * 6),
  );
  const tiltRad = (tiltDeg * Math.PI) / 180;

  // 画面ドラッグをスタジアム XZ 方向の射出ベクトルへ変換
  // 下方向 (dy > 0) に引いた場合、中心やや斜め前（攻撃軌道）へ押し出し、左右の払いで向きが変わる
  let dirX: number;
  let dirZ: number;
  if (dist > 14) {
    // ワインダーを下に引くほど、ドロップ位置から中心＆周回方向へ鋭く射出
    const normDx = dx / dist;
    const normDy = dy / dist;
    const toCenterX = -dropPoint.x;
    const toCenterZ = -dropPoint.z;
    const rLen = Math.max(1e-4, Math.hypot(toCenterX, toCenterZ));
    const cx = toCenterX / rLen;
    const cz = toCenterZ / rLen;
    const tx = -cz;
    const tz = cx;

    // 下に引く量で中心推進、左右の払いで接線/横方向への角度制御
    const downPull = Math.max(0.2, normDy);
    dirX = cx * (0.75 * downPull) + tx * (0.45 + normDx * 0.85) + normDx * 0.45;
    dirZ = cz * (0.75 * downPull) + tz * (0.45 + normDx * 0.85) - normDy * 0.25;
  } else {
    const rLen = Math.max(1e-4, Math.hypot(dropPoint.x, dropPoint.z));
    dirX = -dropPoint.z / rLen - (dropPoint.x / rLen) * 0.55;
    dirZ = dropPoint.x / rLen - (dropPoint.z / rLen) * 0.55;
  }

  const dLen = Math.max(1e-4, Math.hypot(dirX, dirZ));
  return {
    tiltDeg,
    power,
    launchDir: { x: dirX / dLen, z: dirZ / dLen },
    tiltRad,
    powerRatio,
    isPerfect: powerRatio >= 0.72 && dy > 45,
  };
}

function executeShootFromDrop(inShootBeat: boolean, isTimeout = false): void {
  const params = computeDragLaunchParams();
  // 1. タイミングスコア（SHOOOOT!!! 突入直後 0.0..0.42s の引き抜きがベスト = 1.0）
  let timingScore: number;
  if (isTimeout) {
    timingScore = 0.12;
  } else if (inShootBeat) {
    if (shootBeatTimer <= 0.42) {
      timingScore = 1.0;
    } else {
      const lateRatio = (shootBeatTimer - 0.42) / Math.max(0.01, SHOOT_BEAT_WINDOW_SEC - 0.42);
      timingScore = Math.max(0.32, 1.0 - lateRatio * 0.65);
    }
  } else {
    // GO.... 終盤の早引き（フライング気味）は少し控えめ
    const earlyRatio = Math.min(1, goTimer / GO_BEAT_DURATION_SEC);
    timingScore = 0.25 + earlyRatio * 0.52;
  }

  // 2. 引き抜き速度スコア（下方向への距離＋スピード）
  const dy = Math.max(0, dragCurrentScreen.y - dragAnchorScreen.y);
  const downFactor = Math.min(1, dy / 95);
  const speedScore = Math.min(1, params.powerRatio * 0.72 + downFactor * 0.28);

  // 3. 総合成功度 (0..1) → 角速度ボーナス（0% 〜 最大 +3.0%！）
  const shootQuality = Math.max(
    0,
    Math.min(1, timingScore * 0.55 + speedScore * 0.45),
  );
  const omegaBonusRatio = shootQuality * 0.03;

  // 成功度に応じた4段階カットインランク
  let rank: ShootCutInRank;
  let label: string;
  if (shootQuality >= 0.80) {
    rank = 'S';
    label = 'X-PERFECT SHOOOOT!!';
  } else if (shootQuality >= 0.55) {
    rank = 'A';
    label = 'GREAT SHOOOOT!';
  } else if (shootQuality >= 0.25) {
    rank = 'B';
    label = 'NICE SHOOT';
  } else {
    rank = 'C';
    label = 'GO SHOOT';
  }

  const timingPower = inShootBeat ? Math.min(1.26, params.power + 0.05) : params.power;
  const isPerfect = rank === 'S';
  const spawnPos = { x: dropPoint.x, z: dropPoint.z };

  lastLaunchPoint = { ...dropPoint };
  launcherExitTimer = LAUNCHER_EXIT_DURATION_SEC;

  vfxManager.clearTrails();
  vfxManager.spawnShootLaunchVfx(dropPoint, isPerfect);
  if (isPerfect) {
    cameraDirector.triggerImpactShake(0.32);
  }
  burstExplodedFlags = [false, false];
  rewardedCurrentMatch = false;

  engine.launch(params.tiltDeg, assembledSelection, {
    spawnPos,
    launchDir: params.launchDir,
    power: timingPower,
    omegaBonusRatio,
  });

  hud.triggerShootCutIn(rank, label, omegaBonusRatio);
  resetShootSequence();
}

const openTitleScreen = (): void => {
  resetShootSequence();
  matchmakingOverlay.stopAndHide();
  vfxManager.clearTrails();
  burstExplodedFlags = [false, false];
  rewardedCurrentMatch = false;
  previewSelection = { ...assembledSelection };
  engine.resetToReady(14, assembledSelection);
  appMode = 'showcase';
  titleScreen.setVisible(true);
  bottomNav.setVisible(false);
  homeOverlay.setVisible(false);
  customizeOverlay.setVisible(false);
  customizeOverlay.setAssembleBannerVisible(false);
  gachaOverlay.setVisible(false);
  hud.setVisible(false);
  cameraDirector.snapToCustomize();
};

const openMainTab = (tab: MainTabId): void => {
  if (gachaOverlay.isBusy() || appMode === 'assembling') return;
  resetShootSequence();
  matchmakingOverlay.stopAndHide();
  vfxManager.clearTrails();
  burstExplodedFlags = [false, false];
  rewardedCurrentMatch = false;

  if (tab !== 'custom') {
    previewSelection = { ...assembledSelection };
    customizeOverlay.syncDraftToAssembled();
  }
  engine.resetToReady(14, tab === 'custom' ? previewSelection : assembledSelection);

  appMode = tab === 'custom' ? 'customize' : 'showcase';
  titleScreen.setVisible(false);
  bottomNav.setVisible(true);
  bottomNav.setActiveTab(tab);
  homeOverlay.setVisible(tab === 'home');
  customizeOverlay.setVisible(tab === 'custom');
  customizeOverlay.setAssembleBannerVisible(false);
  gachaOverlay.setVisible(tab === 'gacha');
  hud.setVisible(false);

  if (tab === 'home') {
    homeOverlay.refresh(assembledSelection);
  } else if (tab === 'custom') {
    customizeOverlay.refresh();
  } else {
    gachaOverlay.syncStatus();
  }
  cameraDirector.snapToCustomize();
};

const startMatchmakingFlow = (): void => {
  resetShootSequence();
  vfxManager.clearTrails();
  burstExplodedFlags = [false, false];
  rewardedCurrentMatch = false;
  appMode = 'showcase';
  titleScreen.setVisible(false);
  bottomNav.setVisible(false);
  homeOverlay.setVisible(false);
  customizeOverlay.setVisible(false);
  customizeOverlay.setAssembleBannerVisible(false);
  gachaOverlay.setVisible(false);
  hud.setVisible(false);
  matchmakingOverlay.start(assembledSelection);
};

const enterBattleWithRival = (rival: CpuRivalProfile): void => {
  resetShootSequence();
  vfxManager.clearTrails();
  burstExplodedFlags = [false, false];
  rewardedCurrentMatch = false;
  engine.setCpuSelection(rival.loadout);
  engine.resetToReady(14, assembledSelection, false);
  hud.setOpponentName(rival.handle);
  hud.resetHitCounter();
  appMode = 'battle';
  bottomNav.setVisible(false);
  homeOverlay.setVisible(false);
  customizeOverlay.setVisible(false);
  gachaOverlay.setVisible(false);
  hud.setVisible(true);
  cameraDirector.snapToOverview();
};

const startCustomAssemblePreview = (selection: LoadoutSelection): void => {
  assembledSelection = { ...selection };
  previewSelection = { ...selection };
  progressStore.setAssembledLoadout(assembledSelection);
  homeOverlay.refresh(assembledSelection);
  engine.setReadyPreview(14, assembledSelection);

  appMode = 'assembling';
  assembleTimer = 0;
  assembleSnapped = false;
  customizeOverlay.setVisible(false);
  customizeOverlay.setAssembleBannerVisible(false);
  bottomNav.setVisible(false);
};

const titleScreen = new TitleScreen(app, {
  onStart: () => {
    openMainTab('home');
  },
});

const matchmakingOverlay = new MatchmakingOverlay(app, progressStore, {
  onCancel: () => {
    openMainTab('home');
  },
  onMatchReady: (rival) => {
    enterBattleWithRival(rival);
  },
});

const homeOverlay = new HomeOverlay(app, assembledSelection, progressStore, {
  onStartMatchmaking: () => {
    startMatchmakingFlow();
  },
  onInspectLayer: (layer) => {
    openMainTab('custom');
    customizeOverlay.setActiveLayer(layer);
  },
  onReturnToTitle: () => {
    openTitleScreen();
  },
});

const gachaOverlay = new GachaOverlay(app, progressStore, {
  onPullCompleted: () => {
    customizeOverlay.refresh();
    homeOverlay.refresh(assembledSelection);
  },
  onEquipPulledPart: (category, partId) => {
    openMainTab('custom');
    customizeOverlay.equipPart(category, partId);
  },
});

const customizeOverlay = new CustomizeOverlay(app, assembledSelection, progressStore, {
  onDraftChange: (selection, activeLayer) => {
    previewSelection = { ...selection };
    highlightLayer = activeLayer;
    engine.setReadyPreview(14, previewSelection);
  },
  onAssembleConfirm: (selection) => {
    startCustomAssemblePreview(selection);
  },
});

const bottomNav = new BottomNav(app, {
  onSelectTab: (tab) => {
    openMainTab(tab);
  },
});

const hud = new Hud(app, {
  onFieldPointerDown: (clientX, clientY, pointerId) => {
    if (appMode !== 'battle' || engine.getState().phase !== 'ready') return;
    if (shootStage !== 'idle') return;

    activePointerId = pointerId;
    shootStage = 'countdown';
    countdownTimer = 0;
    goTimer = 0;
    shootBeatTimer = 0;
    dropLanded = false;
    hasMovedInDrop = false;
    holdScreen = { x: clientX, y: clientY };
    dragAnchorScreen = { x: clientX, y: clientY };
    dragCurrentScreen = { x: clientX, y: clientY };
    dropPoint = sceneManager.screenToStadiumPoint(clientX, clientY);
  },
  onFieldPointerMove: (clientX, clientY, pointerId) => {
    if (activePointerId !== pointerId) return;

    if (shootStage === 'countdown') {
      holdScreen = { x: clientX, y: clientY };
      dropPoint = sceneManager.screenToStadiumPoint(clientX, clientY);
    } else if (shootStage === 'go') {
      // GO! 拍中は指の位置を追従しつつ、着地後のフライング引き始めも先読み記録
      dragCurrentScreen = { x: clientX, y: clientY };
      if (!hasMovedInDrop) {
        const dist = Math.hypot(
          dragCurrentScreen.x - dragAnchorScreen.x,
          dragCurrentScreen.y - dragAnchorScreen.y,
        );
        if (dropLanded && dist > 14) {
          hasMovedInDrop = true;
          dragStartedTime = performance.now();
        }
      }
    } else if (shootStage === 'shoot') {
      dragCurrentScreen = { x: clientX, y: clientY };
      const dist = Math.hypot(
        dragCurrentScreen.x - dragAnchorScreen.x,
        dragCurrentScreen.y - dragAnchorScreen.y,
      );
      if (!hasMovedInDrop && dist > 8) {
        hasMovedInDrop = true;
        dragStartedTime = performance.now();
      }
      // SHOOOOT!!! 拍中に大きく素早く下へ引き抜いたらスパッと発射！
      const dy = dragCurrentScreen.y - dragAnchorScreen.y;
      if (dist >= AUTO_LAUNCH_DRAG_PX && dy > 60 && shootBeatTimer >= 0.1) {
        executeShootFromDrop(true);
      }
    }
  },
  onFieldPointerUp: (clientX, clientY, pointerId) => {
    if (activePointerId !== pointerId) return;

    if (shootStage === 'countdown') {
      // 3-2-1 カウント途中で指を離した場合はキャンセルして待機へ戻す
      resetShootSequence();
    } else if (shootStage === 'go') {
      // GO! 着地後にすぐ離した場合でも発射可能（着地前ならキャンセル）
      if (dropLanded) {
        dragCurrentScreen = { x: clientX, y: clientY };
        executeShootFromDrop(false);
      } else {
        resetShootSequence();
      }
    } else if (shootStage === 'shoot') {
      dragCurrentScreen = { x: clientX, y: clientY };
      executeShootFromDrop(true);
    }
  },
  onGimmickTrigger: (slot) => {
    engine.triggerPlayerGimmick(slot);
  },
  onReset: () => {
    resetShootSequence();
    vfxManager.clearTrails();
    burstExplodedFlags = [false, false];
    rewardedCurrentMatch = false;
    engine.resetToReady(14, assembledSelection, false);
    cameraDirector.snapToOverview();
  },
  onRematch: () => {
    startMatchmakingFlow();
  },
  onOpenHome: () => {
    openMainTab('home');
  },
  onOpenGacha: () => {
    openMainTab('gacha');
  },
});

openTitleScreen();

const handleResize = (): void => {
  sceneManager.resize(window.innerWidth, window.innerHeight);
  cameraDirector.resize(window.innerWidth, window.innerHeight);
};
window.addEventListener('resize', handleResize);

window.addEventListener('beforeunload', () => {
  window.removeEventListener('resize', handleResize);
  vfxManager.dispose();
  beyRenderer.dispose();
  sceneManager.dispose();
});

let lastTime = performance.now();

const animate = (now: number): void => {
  requestAnimationFrame(animate);

  const rawDt = Math.min(Math.max((now - lastTime) / 1000, 0), MAX_FRAME_DT);
  lastTime = now;

  let assembleProgress = 0;

  if (appMode === 'assembling') {
    assembleTimer += rawDt;
    assembleProgress = Math.min(1, assembleTimer / ASSEMBLE_DURATION_SEC);
    const justSnapped = !assembleSnapped && assembleProgress >= ASSEMBLE_SNAP_RATIO;
    if (justSnapped) {
      assembleSnapped = true;
      cameraDirector.triggerAssembleSnapShake();
      customizeOverlay.setAssembleBannerVisible(true);
    }

    vfxManager.updateAssembleEffect(
      true,
      assembleProgress,
      { x: 0, y: 1.34, z: 0 },
      justSnapped,
    );

    if (assembleProgress >= 1) {
      // カスタマイズのアセンブル演出完了後はバトルへ行かずカスタム画面へ復帰（ホームタブから出撃）
      appMode = 'customize';
      vfxManager.updateAssembleEffect(false, 0, { x: 0, y: 0, z: 0 }, false);
      customizeOverlay.setAssembleBannerVisible(false);
      customizeOverlay.setVisible(true);
      bottomNav.setVisible(true);
      bottomNav.setActiveTab('custom');
      customizeOverlay.showToast('アセンブル完了！ホームから出撃できます');
    }
  } else {
    vfxManager.updateAssembleEffect(false, 0, { x: 0, y: 0, z: 0 }, false);
  }

  // バトル待機中の 3, 2, 1, GO!, SHOOOOT!!! 5拍進行
  if (appMode === 'battle' && engine.getState().phase === 'ready') {
    if (shootStage === 'countdown') {
      countdownTimer += rawDt;
      if (countdownTimer >= COUNTDOWN_TOTAL_SEC) {
        // 4拍目 GO! 突入：抑えていた地点へベイが落下開始
        shootStage = 'go';
        goTimer = 0;
        shootBeatTimer = 0;
        dropLanded = false;
        hasMovedInDrop = false;
        dragAnchorScreen = { ...holdScreen };
        dragCurrentScreen = { ...holdScreen };
        dragStartedTime = now;
      }
    } else if (shootStage === 'go') {
      goTimer += rawDt;
      if (!dropLanded && goTimer >= DROP_FALL_DURATION_SEC) {
        dropLanded = true;
        vfxManager.spawnDropLandingVfx(dropPoint);
      }
      if (goTimer >= GO_BEAT_DURATION_SEC) {
        // 5拍目 SHOOOOT!!! 突入！
        shootStage = 'shoot';
        shootBeatTimer = 0;
        if (!hasMovedInDrop) {
          dragAnchorScreen = { ...dragCurrentScreen };
          dragStartedTime = now;
        }
      }
    } else if (shootStage === 'shoot') {
      shootBeatTimer += rawDt;
      if (shootBeatTimer >= SHOOT_BEAT_WINDOW_SEC) {
        // 受付時間経過時は現在のドラッグ状態で自動シュート（操作不能防止）
        executeShootFromDrop(true, true);
      }
    }
  }

  if (launcherExitTimer > 0) {
    launcherExitTimer = Math.max(0, launcherExitTimer - rawDt);
  }

  if (appMode === 'battle') {
    engine.update(rawDt);
  }

  const world = engine.getState();

  if (appMode === 'battle') {
    if (world.recentCollisions.length > 0) {
      vfxManager.spawnCollisionVfx(world.recentCollisions);
    }
    if (world.recentGimmicks.length > 0) {
      vfxManager.spawnGimmickVfx(world.recentGimmicks);
      cameraDirector.triggerImpactShake(0.35);
    }
    if (world.recentActions.length > 0) {
      vfxManager.spawnActionVfx(world.recentActions);
      for (const act of world.recentActions) {
        if (act.type === 'wall_bounce') {
          cameraDirector.triggerImpactShake(Math.min(0.65, act.intensity * 0.42));
        } else if (act.type === 'xdash_start') {
          cameraDirector.triggerImpactShake(0.42);
        } else if (act.type === 'air_land') {
          cameraDirector.triggerImpactShake(Math.min(0.4, act.intensity * 0.28));
        }
      }
    }
    for (let i = 0; i < 2; i += 1) {
      const bey = world.beys[i];
      if (bey.isBursted && !burstExplodedFlags[i]) {
        burstExplodedFlags[i] = true;
        vfxManager.spawnBurstExplosion({
          x: bey.pos.x,
          y: bey.pos.y + 0.35,
          z: bey.pos.z,
        });
        cameraDirector.triggerImpactShake(0.85);
      }
    }
  }

  const accelActive =
    appMode === 'battle' &&
    world.phase === 'running' &&
    (world.beys[0].onAccelRail || world.beys[1].onAccelRail);
  sceneManager.updateArena(rawDt, accelActive);

  const vfxScale =
    appMode !== 'battle'
      ? 1.0
      : world.effectiveTimeScale === 0
        ? 0.04
        : world.effectiveTimeScale;
  vfxManager.syncTrails(
    world.beys,
    rawDt * vfxScale,
    appMode === 'battle' && world.phase === 'running',
  );
  vfxManager.update(rawDt * vfxScale);

  // シュート演出用スナップショットを構築（描画層・HUDへ読み取り専用で渡す）
  let cueText = '';
  if (shootStage === 'countdown') {
    const step = Math.floor(countdownTimer / COUNTDOWN_STEP_SEC);
    cueText = step === 0 ? '3' : step === 1 ? '2' : '1';
  } else if (shootStage === 'go') {
    // GO. -> GO.. -> GO... -> GO.... とタメが増え、次の SHOOOOT!!! の存在を暗示！
    const dotCount = Math.min(4, 1 + Math.floor((goTimer / GO_BEAT_DURATION_SEC) * 4));
    cueText = `GO${'.'.repeat(dotCount)}`;
  } else if (shootStage === 'shoot') {
    cueText = 'SHOOOOT!!!';
  }

  let dragPreview: ShootSequenceVisual['dragPreview'] = null;
  let dragLine: ShootHudState['dragLine'] = null;
  let pullProgress = 0;
  let pullDir = { x: 0, z: 1 };
  if ((shootStage === 'go' || shootStage === 'shoot') && hasMovedInDrop) {
    const dp = computeDragLaunchParams();
    dragPreview = {
      x: dp.launchDir.x,
      z: dp.launchDir.z,
      tiltRad: dp.tiltRad,
      powerRatio: dp.powerRatio,
    };
    dragLine = {
      x1: dragAnchorScreen.x,
      y1: dragAnchorScreen.y,
      x2: dragCurrentScreen.x,
      y2: dragCurrentScreen.y,
      power: dp.powerRatio,
    };
    const dx = dragCurrentScreen.x - dragAnchorScreen.x;
    const dy = dragCurrentScreen.y - dragAnchorScreen.y;
    const dist = Math.hypot(dx, dy);
    pullProgress = Math.min(1, dist / 145);
    if (dist > 6) {
      pullDir = { x: dx / dist, z: Math.max(0.2, dy / dist) };
    }
  }

  const shootVisual: ShootSequenceVisual = {
    stage: shootStage,
    dropPoint,
    dropProgress:
      shootStage === 'shoot'
        ? 1
        : shootStage === 'go'
          ? Math.min(1, goTimer / DROP_FALL_DURATION_SEC)
          : 0,
    chargeRatio:
      shootStage === 'countdown'
        ? Math.min(1, countdownTimer / COUNTDOWN_TOTAL_SEC)
        : 1,
    pullProgress,
    pullDir,
    launcherExitProgress:
      launcherExitTimer > 0
        ? 1 - launcherExitTimer / LAUNCHER_EXIT_DURATION_SEC
        : 0,
    lastLaunchPoint,
    dragPreview,
  };

  const shootHud: ShootHudState = {
    stage: shootStage,
    cueText,
    holdPoint: shootStage !== 'idle' ? { ...holdScreen } : null,
    dragLine,
  };

  cameraDirector.update(
    rawDt,
    appMode,
    world.micro,
    world.cameraCue,
    assembleProgress,
  );
  sceneManager.updateWallOcclusion(
    sceneManager.camera.position,
    cameraDirector.getCurrentTarget(),
    true,
  );
  beyRenderer.sync(
    world.beys,
    world.phase,
    appMode,
    rawDt,
    highlightLayer,
    assembleProgress,
    shootVisual,
  );
  if (appMode === 'battle') {
    if (world.phase === 'finished' && !rewardedCurrentMatch) {
      rewardedCurrentMatch = true;
      const earned = progressStore.awardBattleReward(
        world.result.winner,
        world.result.finishType,
      );
      hud.setBattleRewardDiamonds(earned, progressStore.getSnapshot().diamonds);
      customizeOverlay.refresh();
      homeOverlay.refresh(assembledSelection);
      gachaOverlay.syncStatus();
    }
    hud.sync(world, rawDt, shootHud);
  }
  sceneManager.render();
};

requestAnimationFrame(animate);
