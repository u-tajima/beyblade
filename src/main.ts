import './style.css';
import { MacroEngine, MAX_FRAME_DT } from './physics/macroEngine';
import { BeyRenderer } from './render/beyRenderer';
import { CameraDirector } from './render/cameraDirector';
import { SceneManager } from './render/sceneManager';
import { Hud } from './ui/hud';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) {
  throw new Error('#app element not found');
}

const engine = new MacroEngine();
const sceneManager = new SceneManager(app);
const cameraDirector = new CameraDirector(sceneManager.camera);
const beyRenderer = new BeyRenderer(sceneManager.scene);

const hud = new Hud(app, {
  onPreviewChange: (tiltDeg, selection) => {
    engine.setReadyPreview(tiltDeg, selection);
  },
  onShoot: (tiltDeg, selection) => {
    beyRenderer.clearTrails();
    engine.launch(tiltDeg, selection);
  },
  onReset: () => {
    beyRenderer.clearTrails();
    engine.resetToReady(hud.getTiltDeg(), hud.getSelection());
    cameraDirector.snapToOverview();
  },
});

const handleResize = (): void => {
  sceneManager.resize(window.innerWidth, window.innerHeight);
  cameraDirector.resize(window.innerWidth, window.innerHeight);
};
window.addEventListener('resize', handleResize);

window.addEventListener('beforeunload', () => {
  window.removeEventListener('resize', handleResize);
  beyRenderer.dispose();
  sceneManager.dispose();
});

let lastTime = performance.now();

const animate = (now: number): void => {
  requestAnimationFrame(animate);

  const rawDt = Math.min(Math.max((now - lastTime) / 1000, 0), MAX_FRAME_DT);
  lastTime = now;

  engine.update(rawDt);

  const world = engine.getState();
  if (world.recentCollisions.length > 0) {
    sceneManager.spawnCollisionFlashes(world.recentCollisions);
  }

  const vfxScale = world.micro.timeScale === 0 ? 0.04 : world.micro.timeScale;
  sceneManager.updateEffects(rawDt * vfxScale);
  cameraDirector.update(rawDt, world.micro);
  beyRenderer.sync(world.beys, world.phase, hud.getTiltDeg());
  hud.sync(world);
  sceneManager.render();
};

requestAnimationFrame(animate);
