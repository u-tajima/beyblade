import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getAllPartModelPaths } from '../data/partsCatalog';
import type { BeyId, BeyState, MatchPhase } from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

const TRAIL_POINTS = 34;

/** 下段パーツ上面の接続高さ（Blender モデリング規格と一致） */
const BOTTOM_CONNECT_Y = 0.21;
/** 上段パーツの噛み合い沈み込み（隙間ゼロ化） */
const TOP_SEAT_OVERLAP = 0.015;

function getMidStackHeight(heightOffset: number): number {
  if (heightOffset <= 0.88) return 0.14;
  if (heightOffset >= 1.12) return 0.27;
  return 0.20;
}

interface BeyVisual {
  readonly id: BeyId;
  readonly root: THREE.Group;
  readonly tiltGroup: THREE.Group;
  readonly spinGroup: THREE.Group;
  readonly tipGroup: THREE.Group;
  readonly midGroup: THREE.Group;
  readonly topGroup: THREE.Group;
  readonly statusRingMaterial: THREE.MeshBasicMaterial;
  readonly trailLine: THREE.Line;
  readonly trailPositions: Float32Array;
  trailCount: number;
  lastTrailX: number;
  lastTrailZ: number;
  mountedPaths: {
    top: string;
    mid: string;
    bottom: string;
  };
}

function disposeObjectSubtree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      if (obj.geometry instanceof THREE.BufferGeometry) {
        obj.geometry.dispose();
      }
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) m.dispose();
      } else if (obj.material instanceof THREE.Material) {
        obj.material.dispose();
      }
    }
  });
}

function clonePreparedTemplate(template: THREE.Group): THREE.Group {
  const clone = template.clone(true);
  clone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = graphicsConfig.enableShadows;
      obj.receiveShadow = graphicsConfig.enableShadows;
      // 固有のジオメトリ/マテリアル参照を分離し、パーツ解除時の安全な dispose を保証
      if (obj.geometry instanceof THREE.BufferGeometry) {
        obj.geometry = obj.geometry.clone();
      }
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => m.clone());
      } else if (obj.material instanceof THREE.Material) {
        obj.material = obj.material.clone();
      }
    }
  });
  return clone;
}

export class BeyRenderer {
  private readonly scene: THREE.Scene;
  private readonly loader: GLTFLoader;
  private readonly templateCache: Map<string, THREE.Group> = new Map();
  private readonly loadingPromises: Map<string, Promise<void>> = new Map();
  private readonly visuals: Map<BeyId, BeyVisual> = new Map();
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly launchGuideLine: THREE.Line;
  private readonly launchGuidePositions: Float32Array;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.loader = new GLTFLoader();

    this.visuals.set('player', this.createBeyVisual('player', 0x38bdf8));
    this.visuals.set('cpu', this.createBeyVisual('cpu', 0xfb7185));

    this.launchGuidePositions = new Float32Array(2 * 3);
    const guideGeom = new THREE.BufferGeometry();
    guideGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.launchGuidePositions, 3),
    );
    const guideMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
    });
    this.launchGuideLine = new THREE.Line(guideGeom, guideMat);
    this.scene.add(this.launchGuideLine);
    this.disposableGeometries.push(guideGeom);
    this.disposableMaterials.push(guideMat);

    // 9種の3層パーツGLBをすべてバックグラウンドでプリロード
    this.preloadAllParts();
  }

  public clearTrails(): void {
    for (const visual of this.visuals.values()) {
      visual.trailCount = 0;
      visual.trailLine.geometry.setDrawRange(0, 0);
    }
  }

  /**
   * 物理状態（読み取り専用）を3層合体GLBメッシュへ反映する
   */
  public sync(
    beys: readonly [BeyState, BeyState],
    phase: MatchPhase,
    playerTiltDeg: number,
  ): void {
    for (const bey of beys) {
      const visual = this.visuals.get(bey.id);
      if (!visual) continue;

      // 3層パーツ（下段・中段・上段）のGLBモデル装着同期
      this.syncLayerMesh(
        visual.tipGroup,
        bey.modelPaths.bottom,
        visual.mountedPaths.bottom,
        (p) => {
          visual.mountedPaths.bottom = p;
        },
      );
      this.syncLayerMesh(
        visual.midGroup,
        bey.modelPaths.mid,
        visual.mountedPaths.mid,
        (p) => {
          visual.mountedPaths.mid = p;
        },
      );
      this.syncLayerMesh(
        visual.topGroup,
        bey.modelPaths.top,
        visual.mountedPaths.top,
        (p) => {
          visual.mountedPaths.top = p;
        },
      );

      const tiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      const groundLift =
        Math.sin(Math.min(tiltMag, Math.PI * 0.5)) * bey.radius * 0.42;

      visual.root.position.set(bey.pos.x, bey.pos.y + groundLift, bey.pos.z);
      visual.tiltGroup.rotation.set(bey.tilt.z, 0, -bey.tilt.x);
      visual.spinGroup.rotation.y = -bey.spinAngle;

      // 共通接続規格に基づく3層スタッキング（またはバースト時の3層分離）
      const midStackH = getMidStackHeight(bey.heightOffset);
      const topSeatY = BOTTOM_CONNECT_Y + midStackH - TOP_SEAT_OVERLAP;

      if (bey.isBursted) {
        visual.tipGroup.position.set(-0.26, 0.0, 0.18);
        visual.tipGroup.rotation.set(0.32, 0, -0.25);
        visual.midGroup.position.set(0.30, BOTTOM_CONNECT_Y + 0.14, -0.22);
        visual.midGroup.rotation.set(-0.42, 0.4, 0.35);
        visual.topGroup.position.set(0.08, topSeatY + 0.38, 0.30);
        visual.topGroup.rotation.set(0.48, -0.3, -0.38);
      } else {
        visual.tipGroup.position.set(0, 0, 0);
        visual.tipGroup.rotation.set(0, 0, 0);
        visual.midGroup.position.set(0, BOTTOM_CONNECT_Y, 0);
        visual.midGroup.rotation.set(0, 0, 0);
        visual.topGroup.position.set(0, topSeatY, 0);
        visual.topGroup.rotation.set(0, 0, 0);
      }

      // 加速レール・床擦れ・プレイヤー識別の足元オーラリング
      if (bey.onAccelRail) {
        visual.statusRingMaterial.opacity = 0.85;
      } else if (bey.isScraping) {
        visual.statusRingMaterial.opacity = 0.62;
      } else if (bey.isStopped || bey.isOut || bey.isBursted) {
        visual.statusRingMaterial.opacity = 0.0;
      } else {
        visual.statusRingMaterial.opacity = phase === 'ready' ? 0.5 : 0.25;
      }

      if (
        phase === 'running' &&
        !bey.isOut &&
        !bey.isBursted &&
        !bey.isStopped
      ) {
        this.appendTrailPoint(
          visual,
          bey.pos.x,
          bey.pos.y + topSeatY * 0.6,
          bey.pos.z,
        );
      }
    }

    if (phase === 'ready') {
      const player = beys[0];
      const tiltRatio = Math.max(0, Math.min(35, playerTiltDeg)) / 35;
      const launchAngle = Math.PI * 0.52;
      const tx = -Math.sin(launchAngle);
      const tz = Math.cos(launchAngle);
      const rx = -Math.cos(launchAngle);
      const rz = -Math.sin(launchAngle);

      const len = 1.6 + tiltRatio * 1.6;
      const dirX =
        tx * (0.65 + tiltRatio * 0.35) + rx * (0.45 - tiltRatio * 0.32);
      const dirZ =
        tz * (0.65 + tiltRatio * 0.35) + rz * (0.45 - tiltRatio * 0.32);
      const dirInv = 1 / Math.hypot(dirX, dirZ);

      this.launchGuidePositions[0] = player.pos.x;
      this.launchGuidePositions[1] = player.pos.y + 0.24;
      this.launchGuidePositions[2] = player.pos.z;
      this.launchGuidePositions[3] = player.pos.x + dirX * dirInv * len;
      this.launchGuidePositions[4] = player.pos.y + 0.24;
      this.launchGuidePositions[5] = player.pos.z + dirZ * dirInv * len;
      this.launchGuideLine.geometry.attributes.position.needsUpdate = true;
      this.launchGuideLine.visible = true;
    } else {
      this.launchGuideLine.visible = false;
    }
  }

  public dispose(): void {
    for (const visual of this.visuals.values()) {
      this.clearGroup(visual.tipGroup);
      this.clearGroup(visual.midGroup);
      this.clearGroup(visual.topGroup);
      this.scene.remove(visual.root);
      this.scene.remove(visual.trailLine);
    }
    this.visuals.clear();
    this.scene.remove(this.launchGuideLine);

    for (const template of this.templateCache.values()) {
      disposeObjectSubtree(template);
    }
    this.templateCache.clear();
    this.loadingPromises.clear();

    for (const geom of this.disposableGeometries) {
      geom.dispose();
    }
    this.disposableGeometries.length = 0;

    for (const mat of this.disposableMaterials) {
      mat.dispose();
    }
    this.disposableMaterials.length = 0;
  }

  private preloadAllParts(): void {
    for (const relPath of getAllPartModelPaths()) {
      this.ensureLoaded(relPath);
    }
  }

  private ensureLoaded(relPath: string): void {
    if (!relPath || this.templateCache.has(relPath) || this.loadingPromises.has(relPath)) {
      return;
    }
    const url = `${import.meta.env.BASE_URL}${relPath}`;
    const promise = new Promise<void>((resolve) => {
      this.loader.load(
        url,
        (gltf) => {
          this.templateCache.set(relPath, gltf.scene);
          resolve();
        },
        undefined,
        (error) => {
          console.error(`Failed to load part GLB (${url}):`, error);
          resolve();
        },
      );
    });
    this.loadingPromises.set(relPath, promise);
  }

  private syncLayerMesh(
    targetGroup: THREE.Group,
    desiredPath: string,
    mountedPath: string,
    setMountedPath: (path: string) => void,
  ): void {
    if (desiredPath === mountedPath) return;

    const template = this.templateCache.get(desiredPath);
    if (!template) {
      this.ensureLoaded(desiredPath);
      return;
    }

    // 旧メッシュを確実に破棄（AGENTS.md 4: メモリリーク防止）
    this.clearGroup(targetGroup);
    const instance = clonePreparedTemplate(template);
    targetGroup.add(instance);
    setMountedPath(desiredPath);
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      disposeObjectSubtree(child);
    }
  }

  private createBeyVisual(id: BeyId, accentHex: number): BeyVisual {
    const root = new THREE.Group();
    const tiltGroup = new THREE.Group();
    const spinGroup = new THREE.Group();
    const tipGroup = new THREE.Group();
    const midGroup = new THREE.Group();
    const topGroup = new THREE.Group();

    root.add(tiltGroup);
    tiltGroup.add(spinGroup);
    spinGroup.add(tipGroup, midGroup, topGroup);

    // プレイヤー / CPU 識別用の足元ステータスリング（パーツをどれに変えても自機が一目で分かる）
    const ringGeom = new THREE.RingGeometry(0.68, 0.78, 36);
    ringGeom.rotateX(-Math.PI / 2);
    const statusRingMaterial = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const statusRing = new THREE.Mesh(ringGeom, statusRingMaterial);
    statusRing.position.y = 0.03;
    root.add(statusRing);

    this.scene.add(root);

    // 軌道トレイルライン
    const trailPositions = new Float32Array(TRAIL_POINTS * 3);
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(trailPositions, 3),
    );
    trailGeom.setDrawRange(0, 0);
    const trailMat = new THREE.LineBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.65,
    });
    const trailLine = new THREE.Line(trailGeom, trailMat);
    trailLine.frustumCulled = false;
    this.scene.add(trailLine);

    this.disposableGeometries.push(ringGeom, trailGeom);
    this.disposableMaterials.push(statusRingMaterial, trailMat);

    return {
      id,
      root,
      tiltGroup,
      spinGroup,
      tipGroup,
      midGroup,
      topGroup,
      statusRingMaterial,
      trailLine,
      trailPositions,
      trailCount: 0,
      lastTrailX: 0,
      lastTrailZ: 0,
      mountedPaths: {
        top: '',
        mid: '',
        bottom: '',
      },
    };
  }

  private appendTrailPoint(
    visual: BeyVisual,
    x: number,
    y: number,
    z: number,
  ): void {
    if (visual.trailCount > 0) {
      const dx = x - visual.lastTrailX;
      const dz = z - visual.lastTrailZ;
      if (dx * dx + dz * dz < 0.015) return;
    }

    visual.lastTrailX = x;
    visual.lastTrailZ = z;

    if (visual.trailCount < TRAIL_POINTS) {
      const idx = visual.trailCount * 3;
      visual.trailPositions[idx] = x;
      visual.trailPositions[idx + 1] = y;
      visual.trailPositions[idx + 2] = z;
      visual.trailCount += 1;
    } else {
      visual.trailPositions.copyWithin(0, 3);
      const idx = (TRAIL_POINTS - 1) * 3;
      visual.trailPositions[idx] = x;
      visual.trailPositions[idx + 1] = y;
      visual.trailPositions[idx + 2] = z;
    }

    const attr = visual.trailLine.geometry.getAttribute(
      'position',
    ) as THREE.BufferAttribute;
    attr.needsUpdate = true;
    visual.trailLine.geometry.setDrawRange(0, visual.trailCount);
  }
}
