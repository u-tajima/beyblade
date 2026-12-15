import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { getInitialPreloadModelPaths } from '../data/partsCatalog';
import { getStadiumHeight } from '../physics/stadium';
import type { BeyId, BeyState, MatchPhase, Vec3 } from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

export type RenderDisplayMode = 'showcase' | 'customize' | 'assembling' | 'battle';
export type HighlightLayer = 'top' | 'mid' | 'bottom';

export interface ShootSequenceVisual {
  stage: 'idle' | 'countdown' | 'go' | 'shoot';
  dropPoint: Vec3;
  /** 0 = 上空ホバリング, 1 = スタジアム面着地完了 */
  dropProgress: number;
  /** 0..1 カウントダウン蓄積率（回転演出用） */
  chargeRatio: number;
  /** 0..1 ランチャー紐の引き抜き量（ドラッグ連動） */
  pullProgress: number;
  /** ランチャー紐の引き方向（XZ平面、デフォルト {x:0, z:1} = 画面下方向） */
  pullDir: { x: number; z: number };
  /** 発射直後のランチャー上空退場タイマー（0 = 非表示, >0 = 退場演出中） */
  launcherExitProgress: number;
  /** 発射時の最終ドロップ地点（退場演出用） */
  lastLaunchPoint: Vec3;
  /** ドラッグ中の射出プレビュー */
  dragPreview: { x: number; z: number; tiltRad: number; powerRatio: number } | null;
}

/** 下段パーツ上面の接続高さ（Blender モデリング規格と一致） */
const BOTTOM_CONNECT_Y = 0.21;
/** 上段パーツの噛み合い沈み込み（隙間ゼロ化） */
const TOP_SEAT_OVERLAP = 0.015;

/**
 * 中段パーツごとの高さ差を視覚的にも明確に反映する（55超低 〜 85超高でハッキリ背丈が変わる）
 */
function getMidStackHeight(heightOffset: number): number {
  if (heightOffset <= 0.73) return 0.11;
  if (heightOffset <= 0.83) return 0.15;
  if (heightOffset <= 0.89) return 0.17;
  if (heightOffset <= 0.97) return 0.21;
  if (heightOffset <= 1.06) return 0.23;
  if (heightOffset <= 1.18) return 0.26;
  return 0.34;
}

function getMidVerticalScale(heightOffset: number): number {
  if (heightOffset >= 1.2) return 1.22;
  if (heightOffset <= 0.73) return 0.92;
  return 1.0;
}

interface LauncherRig {
  readonly root: THREE.Group;
  readonly gearCore: THREE.Mesh;
  readonly cordMesh: THREE.Mesh;
  readonly handleGroup: THREE.Group;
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
  private readonly reticleGroup: THREE.Group;
  private readonly reticleOuter: THREE.Mesh;
  private readonly reticleInner: THREE.Mesh;
  private readonly reticleBeam: THREE.Mesh;
  private readonly playerLauncher: LauncherRig;
  private readonly cpuLauncher: LauncherRig;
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
      opacity: 0.9,
    });
    this.launchGuideLine = new THREE.Line(guideGeom, guideMat);
    this.scene.add(this.launchGuideLine);
    this.disposableGeometries.push(guideGeom);
    this.disposableMaterials.push(guideMat);

    // 3,2,1,GO 用の 3D ターゲットレティクル（2重リング＋細い垂直レーザー）
    this.reticleGroup = new THREE.Group();
    this.reticleGroup.visible = false;

    const outerGeom = new THREE.RingGeometry(0.76, 0.88, 36);
    outerGeom.rotateX(-Math.PI / 2);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reticleOuter = new THREE.Mesh(outerGeom, outerMat);

    const innerGeom = new THREE.RingGeometry(0.32, 0.42, 24);
    innerGeom.rotateX(-Math.PI / 2);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reticleInner = new THREE.Mesh(innerGeom, innerMat);

    const beamGeom = new THREE.CylinderGeometry(0.03, 0.14, 2.3, 14, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.reticleBeam = new THREE.Mesh(beamGeom, beamMat);
    this.reticleBeam.position.y = 1.15;

    this.reticleGroup.add(this.reticleOuter, this.reticleInner, this.reticleBeam);
    this.scene.add(this.reticleGroup);
    this.disposableGeometries.push(outerGeom, innerGeom, beamGeom);
    this.disposableMaterials.push(outerMat, innerMat, beamMat);

    // 本家風の3D射出機（ランチャー）＋ワインダー紐＋T字プルハンドル（プレイヤー／CPU 各1基）
    this.playerLauncher = this.createLauncherRig(0x38bdf8);
    this.cpuLauncher = this.createLauncherRig(0xfb7185);
    this.scene.add(this.playerLauncher.root);
    this.scene.add(this.cpuLauncher.root);

    this.preloadAllParts();
  }

  private createLauncherRig(accentColor: number): LauncherRig {
    const root = new THREE.Group();
    root.visible = false;

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x162238,
      roughness: 0.34,
      metalness: 0.68,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.25,
      metalness: 0.85,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: accentColor,
      emissive: accentColor,
      emissiveIntensity: 0.72,
      roughness: 0.22,
      metalness: 0.35,
    });
    const cordMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.65,
      roughness: 0.3,
      metalness: 0.2,
    });
    this.disposableMaterials.push(bodyMat, trimMat, accentMat, cordMat);

    // 1. ランチャーメインハウジング（8角形メカ筐体）
    const bodyGeom = new THREE.CylinderGeometry(0.68, 0.74, 0.32, 8);
    const bodyMesh = new THREE.Mesh(bodyGeom, bodyMat);
    bodyMesh.position.y = 0.24;
    root.add(bodyMesh);

    // 上部ベゼル＆発光インジケーターリング
    const bezelGeom = new THREE.RingGeometry(0.32, 0.56, 24);
    bezelGeom.rotateX(-Math.PI / 2);
    const bezelMesh = new THREE.Mesh(bezelGeom, accentMat);
    bezelMesh.position.y = 0.41;
    root.add(bezelMesh);

    // 左右グリップ翼（本家ランチャーの握り手シルエット）
    const wingGeom = new THREE.BoxGeometry(0.46, 0.22, 0.36);
    const wingL = new THREE.Mesh(wingGeom, bodyMat);
    wingL.position.set(-0.78, 0.25, 0);
    wingL.rotation.z = 0.14;
    const wingR = new THREE.Mesh(wingGeom, bodyMat);
    wingR.position.set(0.78, 0.25, 0);
    wingR.rotation.z = -0.14;
    root.add(wingL, wingR);

    // 中央の回転ギヤコア（紐を引くほど高速回転）
    const gearGeom = new THREE.CylinderGeometry(0.30, 0.30, 0.12, 10);
    const gearCore = new THREE.Mesh(gearGeom, trimMat);
    gearCore.position.y = 0.43;
    root.add(gearCore);

    // 下向きプロング爪（2本：ベイ上面ランチャーフックをホールド）
    const prongGeom = new THREE.BoxGeometry(0.08, 0.24, 0.14);
    const prongL = new THREE.Mesh(prongGeom, trimMat);
    prongL.position.set(-0.26, -0.02, 0);
    const prongR = new THREE.Mesh(prongGeom, trimMat);
    prongR.position.set(0.26, -0.02, 0);
    root.add(prongL, prongR);

    // 紐出口ノズル（手前 +Z 側）
    const nozzleGeom = new THREE.BoxGeometry(0.24, 0.18, 0.26);
    const nozzle = new THREE.Mesh(nozzleGeom, trimMat);
    nozzle.position.set(0, 0.22, 0.72);
    root.add(nozzle);

    // 2. 伸びる3Dワインダー紐（単位長さ1.0を Z 軸方向へ配置し scale.z で伸縮）
    const cordGeom = new THREE.CylinderGeometry(0.036, 0.036, 1.0, 8);
    cordGeom.rotateX(Math.PI / 2);
    cordGeom.translate(0, 0, 0.5);
    const cordMesh = new THREE.Mesh(cordGeom, cordMat);
    cordMesh.position.set(0, 0.22, 0.78);
    root.add(cordMesh);

    // 3. 本家風 T字プルハンドル（指を掛けて下に引くグリップ）
    const handleGroup = new THREE.Group();
    const stemGeom = new THREE.BoxGeometry(0.14, 0.12, 0.22);
    const stem = new THREE.Mesh(stemGeom, bodyMat);
    const barGeom = new THREE.BoxGeometry(0.76, 0.14, 0.16);
    const bar = new THREE.Mesh(barGeom, accentMat);
    bar.position.z = 0.16;
    const ringGeom = new THREE.TorusGeometry(0.14, 0.038, 8, 18);
    ringGeom.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeom, trimMat);
    ring.position.z = 0.28;
    handleGroup.add(stem, bar, ring);
    handleGroup.position.set(0, 0.22, 1.35);
    root.add(handleGroup);

    this.disposableGeometries.push(
      bodyGeom,
      bezelGeom,
      wingGeom,
      gearGeom,
      prongGeom,
      nozzleGeom,
      cordGeom,
      stemGeom,
      barGeom,
      ringGeom,
    );

    return { root, gearCore, cordMesh, handleGroup };
  }

  /**
   * 物理状態（読み取り専用）を3層合体・分解浮遊・アセンブリ・カウントダウンホバリング・バースト飛散へ反映
   */
  public sync(
    beys: readonly [BeyState, BeyState],
    phase: MatchPhase,
    displayMode: RenderDisplayMode,
    rawDt: number,
    highlightLayer: HighlightLayer,
    assembleProgress: number,
    shootVisual: Readonly<ShootSequenceVisual>,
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
        this.reticleGroup.visible = false;
        this.attachToSpinGroup(visual);
        const isPlayer = bey.id === 'player';
        visual.root.visible = isPlayer;
        visual.statusRing.visible = false;
        if (!isPlayer) continue;

        const midStackH = getMidStackHeight(bey.heightOffset);
        const assembledTopY = BOTTOM_CONNECT_Y + midStackH - TOP_SEAT_OVERLAP;

        // 3層分解浮遊（customize）/ 合体展示（showcase）/ 合体収束（assembling）
        let explode = displayMode === 'customize' ? 1.0 : 0.0;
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
            : displayMode === 'showcase'
              ? 1.18 + Math.sin(this.showcaseAngle * 1.6) * 0.035
              : 1.12;
        visual.root.position.set(0, floatY, 0);
        visual.root.scale.setScalar((displayMode === 'showcase' ? 1.24 : 1.16) * snapBounce);
        visual.tiltGroup.rotation.set(displayMode === 'showcase' ? 0.30 : 0.26, 0, 0);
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
        const midYScale = getMidVerticalScale(bey.heightOffset);
        visual.topGroup.scale.setScalar(highlightLayer === 'top' ? hi : 1.0);
        visual.midGroup.scale.set(
          highlightLayer === 'mid' ? hi : 1.0,
          (highlightLayer === 'mid' ? hi : 1.0) * midYScale,
          highlightLayer === 'mid' ? hi : 1.0,
        );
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

      const midStackH = getMidStackHeight(bey.heightOffset);
      const topSeatY = BOTTOM_CONNECT_Y + midStackH - TOP_SEAT_OVERLAP;

      // シュート待機中の「3-2-1 ランチャーホバリング → GO.... 落下着地 → 紐引き抜き傾き反映」
      if (phase === 'ready' && shootVisual.stage !== 'idle') {
        const hoverHeight = 2.05;
        const dropEase =
          shootVisual.stage === 'countdown'
            ? 0
            : Math.min(1, shootVisual.dropProgress * shootVisual.dropProgress);
        const yLift = hoverHeight * (1 - dropEase);

        let targetX: number;
        let targetZ: number;
        let groundY: number;
        if (bey.id === 'player') {
          targetX = shootVisual.dropPoint.x;
          targetZ = shootVisual.dropPoint.z;
          groundY = shootVisual.dropPoint.y;
        } else {
          // CPU は物理エンジンが自由に選んだ射出地点の上空からホバリング＆同期落下
          targetX = bey.pos.x;
          targetZ = bey.pos.z;
          groundY = getStadiumHeight(Math.hypot(targetX, targetZ));
        }

        visual.root.position.set(targetX, groundY + yLift, targetZ);
        if (bey.id === 'player' && shootVisual.dragPreview) {
          const dp = shootVisual.dragPreview;
          visual.tiltGroup.rotation.set(
            dp.z * dp.tiltRad,
            0,
            -dp.x * dp.tiltRad,
          );
        } else {
          visual.tiltGroup.rotation.set(0, 0, 0);
        }
        const spinPreviewRate =
          shootVisual.stage === 'countdown'
            ? 3.0 + shootVisual.chargeRatio * 14.0
            : 24.0;
        visual.spinGroup.rotation.y -= rawDt * spinPreviewRate;

        visual.tipGroup.position.set(0, 0, 0);
        visual.tipGroup.rotation.set(0, 0, 0);
        visual.midGroup.position.set(0, BOTTOM_CONNECT_Y, 0);
        visual.midGroup.rotation.set(0, 0, 0);
        visual.midGroup.scale.set(1, 1, 1);
        visual.topGroup.position.set(0, topSeatY, 0);
        visual.topGroup.rotation.set(0, 0, 0);
        visual.statusRingMaterial.opacity = 0.65;
        continue;
      }

      const tiltMag = Math.hypot(bey.tilt.x, bey.tilt.z);
      const groundLift =
        Math.sin(Math.min(tiltMag, Math.PI * 0.5)) * bey.radius * 0.42;

      visual.root.position.set(bey.pos.x, bey.pos.y + groundLift, bey.pos.z);
      // 空中浮き上がり時、足元リングをすり鉢の床面に残すことで「宙に浮いた高さ」が一目でわかる！
      visual.statusRing.position.y = 0.03 - bey.airOffsetY - groundLift;
      const airScale = Math.max(0.55, 1.0 - bey.airOffsetY * 0.25);
      visual.statusRing.scale.setScalar(airScale);
      visual.tiltGroup.rotation.set(bey.tilt.z, 0, -bey.tilt.x);
      visual.spinGroup.rotation.y =
        phase === 'ready' ? this.showcaseAngle : -bey.spinAngle;

      visual.tipGroup.position.set(0, 0, 0);
      visual.tipGroup.rotation.set(0, 0, 0);
      visual.midGroup.position.set(0, BOTTOM_CONNECT_Y, 0);
      visual.midGroup.rotation.set(0, 0, 0);
      // 巨大刃展開（wing_slash）時は水平展開＋中段高さに応じた縦スケール反映
      const midYScale = getMidVerticalScale(bey.heightOffset);
      visual.midGroup.scale.set(bey.visualWingScale, midYScale, bey.visualWingScale);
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

    // ターゲットレティクル・3Dランチャー＆紐・ドラッグ射出ラインの更新
    const cpuBey = beys[1];
    if (displayMode === 'battle' && phase === 'ready' && shootVisual.stage !== 'idle') {
      const dp = shootVisual.dropPoint;
      this.reticleGroup.visible = true;
      this.reticleGroup.position.set(dp.x, dp.y + 0.04, dp.z);

      const pulse =
        shootVisual.stage === 'countdown'
          ? 1.12 - shootVisual.chargeRatio * 0.28
          : 0.92;
      this.reticleOuter.scale.setScalar(pulse);
      this.reticleOuter.rotation.z += rawDt * 2.4;
      this.reticleInner.rotation.z -= rawDt * 3.8;
      this.reticleBeam.visible = shootVisual.stage === 'countdown';

      // プレイヤー3Dランチャー＆紐の更新
      this.playerLauncher.root.visible = true;
      const launcherY = dp.y + (shootVisual.stage === 'countdown' ? 2.52 : 2.38);
      this.playerLauncher.root.position.set(dp.x, launcherY, dp.z);

      // 紐の方向に合わせてランチャーをわずかに回転
      const pullYaw = Math.atan2(shootVisual.pullDir.x, shootVisual.pullDir.z);
      this.playerLauncher.root.rotation.y = pullYaw * 0.45;

      // GO.... の間は T字ハンドルが手前へ脈動して「下へ引け！」を強烈に暗示
      const invitePulse =
        shootVisual.stage === 'go' || shootVisual.stage === 'shoot'
          ? Math.sin(this.showcaseAngle * 14) * 0.16 + 0.22
          : 0;
      const cordLen = 0.45 + invitePulse + shootVisual.pullProgress * 2.45;
      this.playerLauncher.cordMesh.scale.set(1, 1, cordLen);
      this.playerLauncher.handleGroup.position.set(0, 0.22, 0.78 + cordLen);
      this.playerLauncher.gearCore.rotation.y -=
        rawDt * (4.0 + shootVisual.chargeRatio * 10.0 + shootVisual.pullProgress * 28.0);

      // CPU 3Dランチャーも CPU の自由配置スポット上空へ表示
      const cpuGroundY = getStadiumHeight(Math.hypot(cpuBey.pos.x, cpuBey.pos.z));
      this.cpuLauncher.root.visible = true;
      this.cpuLauncher.root.position.set(cpuBey.pos.x, cpuGroundY + 2.48, cpuBey.pos.z);
      this.cpuLauncher.root.rotation.y = Math.PI;
      const cpuCordLen =
        shootVisual.stage === 'shoot' ? 1.85 : shootVisual.stage === 'go' ? 0.85 : 0.42;
      this.cpuLauncher.cordMesh.scale.set(1, 1, cpuCordLen);
      this.cpuLauncher.handleGroup.position.set(0, 0.22, 0.78 + cpuCordLen);
      this.cpuLauncher.gearCore.rotation.y -= rawDt * 12.0;

      if (
        (shootVisual.stage === 'go' || shootVisual.stage === 'shoot') &&
        shootVisual.dragPreview
      ) {
        const drag = shootVisual.dragPreview;
        const len = 1.1 + drag.powerRatio * 2.4;
        this.launchGuidePositions[0] = dp.x;
        this.launchGuidePositions[1] = dp.y + 0.28;
        this.launchGuidePositions[2] = dp.z;
        this.launchGuidePositions[3] = dp.x + drag.x * len;
        this.launchGuidePositions[4] = dp.y + 0.28;
        this.launchGuidePositions[5] = dp.z + drag.z * len;
        this.launchGuideLine.geometry.attributes.position.needsUpdate = true;
        this.launchGuideLine.visible = true;
      } else {
        this.launchGuideLine.visible = false;
      }
    } else if (
      displayMode === 'battle' &&
      phase === 'running' &&
      shootVisual.launcherExitProgress > 0 &&
      shootVisual.launcherExitProgress < 1
    ) {
      // 発射直後：紐がシュルッと巻き戻りつつ3Dランチャーが上空へ爽快退場！
      this.reticleGroup.visible = false;
      this.launchGuideLine.visible = false;
      const p = shootVisual.launcherExitProgress;
      const ease = p * p;
      const lp = shootVisual.lastLaunchPoint;
      this.playerLauncher.root.visible = true;
      this.playerLauncher.root.position.set(lp.x, lp.y + 2.45 + ease * 7.5, lp.z);
      const retractLen = Math.max(0.25, (1 - p) * 2.2);
      this.playerLauncher.cordMesh.scale.set(1, 1, retractLen);
      this.playerLauncher.handleGroup.position.set(0, 0.22, 0.78 + retractLen);
      this.playerLauncher.gearCore.rotation.y -= rawDt * 32.0;

      this.cpuLauncher.root.visible = true;
      this.cpuLauncher.root.position.set(
        this.cpuLauncher.root.position.x,
        this.cpuLauncher.root.position.y + rawDt * 14.0,
        this.cpuLauncher.root.position.z,
      );
      this.cpuLauncher.cordMesh.scale.set(1, 1, Math.max(0.25, (1 - p) * 1.4));
    } else {
      this.reticleGroup.visible = false;
      this.launchGuideLine.visible = false;
      this.playerLauncher.root.visible = false;
      this.cpuLauncher.root.visible = false;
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
    this.scene.remove(this.reticleGroup);
    this.scene.remove(this.playerLauncher.root);
    this.scene.remove(this.cpuLauncher.root);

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
    // 初期起動の軽量化：スターター6種を先行ロードし、他21種は装備・対戦時にオンデマンドキャッシュ
    for (const relPath of getInitialPreloadModelPaths()) {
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
