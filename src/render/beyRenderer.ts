import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getAllPartModelPaths } from '../data/partsCatalog';
import type { BeyId, BeyState, MatchPhase } from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

export type RenderDisplayMode = 'customize' | 'assembling' | 'battle';
export type HighlightLayer = 'top' | 'mid' | 'bottom';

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
  readonly statusRing: THREE.Mesh;
  readonly statusRingMaterial: THREE.MeshBasicMaterial;
  readonly burstLayerGroup: THREE.Group;
  mountedPaths: {
    top: string;
    mid: string;
    bottom: string;
  };
  inBurstWorldSpace: boolean;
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
  private showcaseAngle = 0;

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
      opacity: 0.82,
    });
    this.launchGuideLine = new THREE.Line(guideGeom, guideMat);
    this.scene.add(this.launchGuideLine);
    this.disposableGeometries.push(guideGeom);
    this.disposableMaterials.push(guideMat);

    this.preloadAllParts();
  }

  /**
   * 物理状態（読み取り専用）を3層合体・分解浮遊・アセンブリ・バースト物理飛散へ反映
   */
  public sync(
    beys: readonly [BeyState, BeyState],
    phase: MatchPhase,
    playerTiltDeg: number,
    displayMode: RenderDisplayMode,
    rawDt: number,
    highlightLayer: HighlightLayer,
    assembleProgress: number,
  ): void {
    this.showcaseAngle += rawDt * (displayMode === 'assembling' ? 9.5 : 0.75);

    for (const bey of beys) {
      const visual = this.visuals.get(bey.id);
      if (!visual) continue;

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

      // カスタマイズ / アセンブリ表示モード（プレイヤーコマのみ中央に大きく浮遊表示）
      if (displayMode !== 'battle') {
        this.attachToSpinGroup(visual);
        const isPlayer = bey.id === 'player';
        visual.root.visible = isPlayer;
        visual.statusRing.visible = false;
        if (!isPlayer) continue;

        const midStackH = getMidStackHeight(bey.heightOffset);
        const assembledTopY = BOTTOM_CONNECT_Y + midStackH - TOP_SEAT_OVERLAP;

        // 動画1風の3層分解浮遊（customize）→ 合体収束（assembling）
        let explode = 1.0;
        let snapBounce = 1.0;
        if (displayMode === 'assembling') {
          if (assembleProgress < 0.52) {
            const p = assembleProgress / 0.52;
            explode = 1 - p * p * p;
          } else {
            explode = 0;
            const after = (assembleProgress - 0.52) / 0.48;
            snapBounce = 1 + Math.sin(Math.min(1, after * 3.0) * Math.PI) * 0.08;
          }
        }

        const floatY =
          displayMode === 'customize'
            ? 1.02 + Math.sin(this.showcaseAngle * 2.0) * 0.03
            : 1.12;
        visual.root.position.set(0, floatY, 0);
        visual.root.scale.setScalar(1.16 * snapBounce);
        visual.tiltGroup.rotation.set(0.26, 0, 0);
        visual.spinGroup.rotation.y = this.showcaseAngle;

        const botGap = -0.22 * explode;
        const midGap = 0.04 * explode;
        const topGap = 0.30 * explode;

        visual.tipGroup.position.set(0, botGap, 0);
        visual.tipGroup.rotation.set(0, 0, 0);
        visual.midGroup.position.set(0, BOTTOM_CONNECT_Y + midGap, 0);
        visual.midGroup.rotation.set(0, 0, 0);
        visual.topGroup.position.set(0, assembledTopY + topGap, 0);
        visual.topGroup.rotation.set(0, 0, 0);

        // 選択中の層をわずかに拡大ハイライト
        const hi = displayMode === 'customize' ? 1.08 : 1.0;
        visual.topGroup.scale.setScalar(highlightLayer === 'top' ? hi : 1.0);
        visual.midGroup.scale.setScalar(highlightLayer === 'mid' ? hi : 1.0);
        visual.tipGroup.scale.setScalar(highlightLayer === 'bottom' ? hi : 1.0);
        continue;
      }

      // バトル表示モード
      visual.root.visible = true;
      visual.root.scale.setScalar(1.0);
      visual.topGroup.scale.setScalar(1.0);
      visual.tipGroup.scale.setScalar(1.0);

      // バースト物理飛散中（動画2 00:06〜00:07：3パーツが独立放物線バウンド）
      if (bey.isBursted && bey.burstDebris) {
        this.attachToBurstWorldSpace(visual);
        visual.statusRing.visible = false;

        const d = bey.burstDebris;
        visual.topGroup.position.set(d.top.pos.x, d.top.pos.y, d.top.pos.z);
        visual.topGroup.rotation.set(d.top.rot.x, d.top.rot.y, d.top.rot.z);

        visual.midGroup.position.set(d.mid.pos.x, d.mid.pos.y, d.mid.pos.z);
        visual.midGroup.rotation.set(d.mid.rot.x, d.mid.rot.y, d.mid.rot.z);
        visual.midGroup.scale.setScalar(1.0);

        visual.tipGroup.position.set(d.bottom.pos.x, d.bottom.pos.y, d.bottom.pos.z);
        visual.tipGroup.rotation.set(d.bottom.rot.x, d.bottom.rot.y, d.bottom.rot.z);
        continue;
      }

      this.attachToSpinGroup(visual);
      visual.statusRing.visible = true;

      const tiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      const groundLift =
        Math.sin(Math.min(tiltMag, Math.PI * 0.5)) * bey.radius * 0.42;

      visual.root.position.set(bey.pos.x, bey.pos.y + groundLift, bey.pos.z);
      visual.tiltGroup.rotation.set(bey.tilt.z, 0, -bey.tilt.x);
      visual.spinGroup.rotation.y = -bey.spinAngle;

      const midStackH = getMidStackHeight(bey.heightOffset);
      const topSeatY = BOTTOM_CONNECT_Y + midStackH - TOP_SEAT_OVERLAP;

      visual.tipGroup.position.set(0, 0, 0);
      visual.tipGroup.rotation.set(0, 0, 0);
      visual.midGroup.position.set(0, BOTTOM_CONNECT_Y, 0);
      visual.midGroup.rotation.set(0, 0, 0);
      // ウイング展開ギミック発動時は中段を水平方向にダイナミック展開！
      visual.midGroup.scale.set(bey.visualWingScale, 1.0, bey.visualWingScale);
      visual.topGroup.position.set(0, topSeatY, 0);
      visual.topGroup.rotation.set(0, 0, 0);

      const gimmickActive =
        bey.gimmicks.mid.activeTimer > 0 || bey.gimmicks.bottom.activeTimer > 0;
      if (gimmickActive) {
        visual.statusRingMaterial.opacity = 0.92;
      } else if (bey.onAccelRail) {
        visual.statusRingMaterial.opacity = 0.85;
      } else if (bey.isScraping) {
        visual.statusRingMaterial.opacity = 0.62;
      } else if (bey.isStopped || bey.isOut) {
        visual.statusRingMaterial.opacity = 0.0;
      } else {
        visual.statusRingMaterial.opacity = phase === 'ready' ? 0.52 : 0.26;
      }
    }

    if (displayMode === 'battle' && phase === 'ready') {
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
      this.scene.remove(visual.burstLayerGroup);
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

  private attachToSpinGroup(visual: BeyVisual): void {
    if (!visual.inBurstWorldSpace) return;
    visual.spinGroup.add(visual.tipGroup, visual.midGroup, visual.topGroup);
    visual.inBurstWorldSpace = false;
  }

  private attachToBurstWorldSpace(visual: BeyVisual): void {
    if (visual.inBurstWorldSpace) return;
    visual.burstLayerGroup.add(visual.tipGroup, visual.midGroup, visual.topGroup);
    visual.inBurstWorldSpace = true;
  }

  private preloadAllParts(): void {
    for (const relPath of getAllPartModelPaths()) {
      this.ensureLoaded(relPath);
    }
  }

  private ensureLoaded(relPath: string): void {
    if (
      !relPath ||
      this.templateCache.has(relPath) ||
      this.loadingPromises.has(relPath)
    ) {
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
    const burstLayerGroup = new THREE.Group();

    root.add(tiltGroup);
    tiltGroup.add(spinGroup);
    spinGroup.add(tipGroup, midGroup, topGroup);

    const ringGeom = new THREE.RingGeometry(0.68, 0.78, 36);
    ringGeom.rotateX(-Math.PI / 2);
    const statusRingMaterial = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const statusRing = new THREE.Mesh(ringGeom, statusRingMaterial);
    statusRing.position.y = 0.03;
    root.add(statusRing);

    this.scene.add(root);
    this.scene.add(burstLayerGroup);

    this.disposableGeometries.push(ringGeom);
    this.disposableMaterials.push(statusRingMaterial);

    return {
      id,
      root,
      tiltGroup,
      spinGroup,
      tipGroup,
      midGroup,
      topGroup,
      statusRing,
      statusRingMaterial,
      burstLayerGroup,
      mountedPaths: {
        top: '',
        mid: '',
        bottom: '',
      },
      inBurstWorldSpace: false,
    };
  }
}
