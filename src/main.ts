import './style.css';
import { getDefaultSelection, type LoadoutSelection } from './data/partsCatalog';
import { MacroEngine, MAX_FRAME_DT } from './physics/macroEngine';
import {
  BeyRenderer,
  type HighlightLayer,
  type RenderDisplayMode,
} from './render/beyRenderer';
import { CameraDirector } from './render/cameraDirector';
import { SceneManager } from './render/sceneManager';
import { VfxManager } from './render/vfxManager';
import { CustomizeOverlay } from './ui/customize';
import { Hud } from './ui/hud';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) {
  throw new Error('#app element not found');
}

const ASSEMBLE_DURATION_SEC = 1.25;
const ASSEMBLE_SNAP_RATIO = 0.52;

const engine = new MacroEngine();
const sceneManager = new SceneManager(app);
const cameraDirector = new CameraDirector(sceneManager.camera);
const beyRenderer = new BeyRenderer(sceneManager.scene);
const vfxManager = new VfxManager(sceneManager.scene);

let appMode: RenderDisplayMode = 'customize';
let currentSelection: LoadoutSelection = getDefaultSelection('player');
let highlightLayer: HighlightLayer = 'top';
let assembleTimer = 0;
let assembleSnapped = false;
let burstExplodedFlags: [boolean, boolean] = [false, false];

const customizeOverlay = new CustomizeOverlay(app, currentSelection, {
  onSelectionChange: (selection, activeLayer) => {
    currentSelection = selection;
    highlightLayer = activeLayer;
    engine.setReadyPreview(hud.getTiltDeg(), currentSelection);
  },
  onConfirmAssemble: (selection) => {
    currentSelection = selection;
    engine.resetToReady(hud.getTiltDeg(), currentSelection);
    appMode = 'assembling';
    assembleTimer = 0;
    assembleSnapped = false;
    customizeOverlay.setVisible(false);
    customizeOverlay.setAssembleBannerVisible(false);
    hud.setVisible(false);
  },
});

const hud = new Hud(app, {
  onTiltChange: (tiltDeg) => {
    engine.setReadyPreview(tiltDeg, currentSelection);
  },
  onShoot: (tiltDeg) => {
    vfxManager.clearTrails();
    burstExplodedFlags = [false, false];
    engine.launch(tiltDeg, currentSelection);
  },
  onGimmickTrigger: (slot) => {
    engine.triggerPlayerGimmick(slot);
  },
  onReset: () => {
    vfxManager.clearTrails();
    burstExplodedFlags = [false, false];
    engine.resetToReady(hud.getTiltDeg(), currentSelection);
    cameraDirector.snapToOverview();
  },
  onOpenCustomize: () => {
    vfxManager.clearTrails();
    burstExplodedFlags = [false, false];
    engine.resetToReady(hud.getTiltDeg(), currentSelection);
    appMode = 'customize';
    hud.setVisible(false);
    customizeOverlay.setAssembleBannerVisible(false);
    customizeOverlay.setVisible(true);
    cameraDirector.snapToCustomize();
  },
});

// 初期状態：カスタマイズ画面（3層分解浮遊）
customizeOverlay.setVisible(true);
hud.setVisible(false);
cameraDirector.snapToCustomize();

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
      appMode = 'battle';
      vfxManager.updateAssembleEffect(false, 0, { x: 0, y: 0, z: 0 }, false);
      customizeOverlay.setAssembleBannerVisible(false);
      hud.setVisible(true);
    }
  } else {
    vfxManager.updateAssembleEffect(false, 0, { x: 0, y: 0, z: 0 }, false);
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
    }
    // バースト発生の瞬間に爆発VFXを1回だけ炸裂させる
    for (let i = 0; i < 2; i += 1) {
      const bey = world.beys[i];
      if (bey.isBursted && !burstExplodedFlags[i]) {
        burstExplodedFlags[i] = true;
        vfxManager.spawnBurstExplosion({
          x: bey.pos.x,
          y: bey.pos.y + 0.35,
          z: bey.pos.z,
        });
      }
    }
  }

  const vfxScale =
    appMode !== 'battle'
      ? 1.0
      : world.micro.timeScale === 0
        ? 0.04
        : world.micro.timeScale;
  vfxManager.syncTrails(
    world.beys,
    rawDt * vfxScale,
    appMode === 'battle' && world.phase === 'running',
  );
  vfxManager.update(rawDt * vfxScale);

  cameraDirector.update(rawDt, appMode, world.micro, assembleProgress);
  beyRenderer.sync(
    world.beys,
    world.phase,
    hud.getTiltDeg(),
    appMode,
    rawDt,
    highlightLayer,
    assembleProgress,
  );
  if (appMode === 'battle') {
    hud.sync(world, rawDt);
  }
  sceneManager.render();
};

requestAnimationFrame(animate);
