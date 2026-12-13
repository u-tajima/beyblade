import * as THREE from 'three';
import { STADIUM_CONFIG, getStadiumHeight } from '../physics/stadium';
import type { DynamicCameraCue, MicroCameraFocus } from '../physics/types';

export type CameraMode = 'customize' | 'assembling' | 'battle';

const BASE_FOV = 42;
const MICRO_FOV = 42;
const AIR_FOV = 44;
const CUSTOMIZE_FOV = 42;
const SKILL_FOV = 41;

export class CameraDirector {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly overviewPos = new THREE.Vector3();
  private readonly overviewTarget = new THREE.Vector3();
  private readonly customizePos = new THREE.Vector3();
  private readonly customizeTarget = new THREE.Vector3();
  private readonly currentPos = new THREE.Vector3();
  private readonly currentTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private shakeSeed = 0;
  private customShake = 0;
  private viewportAspect = 1;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.resize(window.innerWidth, window.innerHeight);
    this.currentPos.copy(this.customizePos);
    this.currentTarget.copy(this.customizeTarget);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
  }

  public resize(width: number, height: number): void {
    const safeHeight = Math.max(1, height);
    this.viewportAspect = width / safeHeight;
    this.camera.aspect = this.viewportAspect;
    this.camera.updateProjectionMatrix();

    // 1. バトル俯瞰カメラ（390x844 でスタジアム全体が見切れず収まる）
    const vFovRad = THREE.MathUtils.degToRad(BASE_FOV);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad * 0.5) * this.viewportAspect);

    const requiredRadius = STADIUM_CONFIG.bowlRadius + 1.55;
    const distForWidth = requiredRadius / Math.sin(Math.min(hFovRad * 0.5, 1.3));
    const distForHeight = requiredRadius / Math.sin(vFovRad * 0.5);
    const distance = Math.max(distForWidth, distForHeight) * 1.02;

    const elevationRad = THREE.MathUtils.degToRad(56);
    this.overviewPos.set(
      0,
      Math.sin(elevationRad) * distance,
      Math.cos(elevationRad) * distance,
    );
    const targetZOffset = this.viewportAspect < 0.75 ? 0.45 : 0;
    this.overviewTarget.set(0, 0.25, targetZOffset);

    // 2. カスタマイズ＆アセンブリ専用クローズアップカメラ（壁の内側 r<6.2 かつ大型AAAブレード刃先まで余白付きで収まる）
    const customDist = this.viewportAspect < 0.7 ? 5.45 : 4.15;
    this.customizePos.set(0, 2.72, customDist);
    this.customizeTarget.set(0, 1.16, 0);
  }

  public triggerAssembleSnapShake(): void {
    this.customShake = Math.max(this.customShake, 0.85);
  }

  public triggerImpactShake(amount: number): void {
    this.customShake = Math.max(this.customShake, Math.min(1.0, amount));
  }

  public getCurrentTarget(): Readonly<THREE.Vector3> {
    return this.currentTarget;
  }

  /**
   * 引きローアングル時の床めり込み防止のみ行う。
   * 距離は引きのアングルを保ったまま維持し、手前側の壁は SceneManager の自動シースルーで透過する。
   */
  private clampAboveFloor(
    camX: number,
    camY: number,
    camZ: number,
  ): { x: number; y: number; z: number } {
    const camR = Math.hypot(camX, camZ);
    const bowlR = STADIUM_CONFIG.bowlRadius;
    const floorY =
      camR <= bowlR + 0.5
        ? getStadiumHeight(Math.min(camR, bowlR))
        : 0.4;
    return {
      x: camX,
      y: Math.max(camY, floorY + 0.48),
      z: camZ,
    };
  }

  public snapToOverview(): void {
    this.currentPos.copy(this.overviewPos);
    this.currentTarget.copy(this.overviewTarget);
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
  }

  public snapToCustomize(): void {
    this.currentPos.copy(this.customizePos);
    this.currentTarget.copy(this.customizeTarget);
    this.camera.fov = CUSTOMIZE_FOV;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
  }

  public update(
    rawDt: number,
    mode: CameraMode,
    micro: Readonly<MicroCameraFocus>,
    cameraCue: Readonly<DynamicCameraCue>,
    assembleProgress = 0,
  ): void {
    this.customShake = Math.max(0, this.customShake - rawDt * 3.5);
    let targetFov = BASE_FOV;
    let lerpRate = 7.5;

    if (mode === 'customize') {
      this.desiredPos.copy(this.customizePos);
      this.desiredTarget.copy(this.customizeTarget);
      targetFov = CUSTOMIZE_FOV;
      lerpRate = 8.0;
    } else if (mode === 'assembling') {
      const punch = assembleProgress < 0.55 ? 0.86 : 0.96;
      this.desiredPos.set(
        0,
        this.customizePos.y * 0.92,
        this.customizePos.z * punch,
      );
      this.desiredTarget.set(0, 1.25, 0);
      targetFov = CUSTOMIZE_FOV - 2;
      lerpRate = 10.0;
    } else {
      const microW = THREE.MathUtils.clamp(micro.zoomWeight, 0, 1);
      const easedMicroW = microW * microW * (3 - 2 * microW);

      if (easedMicroW > 0.05) {
        // 優先度1: 衝突スロー（2機と吹き飛び軌道が見渡せる引きのローアングル！）
        const baseSideX = -micro.axisDir.z;
        const baseSideZ = micro.axisDir.x;
        const sideLen = Math.max(1e-4, Math.hypot(baseSideX, baseSideZ));
        const ux = baseSideX / sideLen;
        const uz = baseSideZ / sideLen;

        const baseZoomDist = this.viewportAspect < 0.7 ? 7.2 : 5.7;
        // 手前 (+Z) 寄りで見やすい側を優先選択
        let nx = ux;
        let nz = uz;
        if (uz < 0.1) {
          nx = -ux;
          nz = -uz;
        }

        const rawCamX = micro.focusPoint.x * 0.55 + nx * baseZoomDist;
        const rawCamZ = micro.focusPoint.z * 0.55 + nz * baseZoomDist;
        const rawCamY = Math.max(1.45, micro.focusPoint.y + 1.15);
        const safeCam = this.clampAboveFloor(rawCamX, rawCamY, rawCamZ);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, easedMicroW),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, micro.focusPoint.x * 0.78, easedMicroW),
          THREE.MathUtils.lerp(
            this.overviewTarget.y,
            micro.focusPoint.y + 0.2,
            easedMicroW,
          ),
          THREE.MathUtils.lerp(this.overviewTarget.z, micro.focusPoint.z * 0.78, easedMicroW),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, MICRO_FOV, easedMicroW);
        lerpRate = micro.active ? 13.5 : 6.8;
      } else if (cameraCue.kind === 'air' && cameraCue.weight > 0.02) {
        // 優先度2: 空中浮き上がり引きローアングル（床とのギャップとスタジアム全体の迫力を両立！）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const groundY = getStadiumHeight(Math.hypot(tp.x, tp.z));
        const dist = this.viewportAspect < 0.7 ? 7.8 : 6.2;

        // 手前側 (+Z) からスタジアム全体を広く見渡すローアングル
        const airCamX = tp.x * 0.42;
        const airCamZ = tp.z * 0.45 + dist;
        const airCamY = Math.max(1.45, groundY + 1.25);
        const safeCam = this.clampAboveFloor(airCamX, airCamY, airCamZ);

        const targetLookY = groundY + cameraCue.airHeight * 0.6 + 0.24;
        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x * 0.72, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, targetLookY, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z * 0.72, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, AIR_FOV, ew);
        lerpRate = 11.5;
      } else if (cameraCue.kind === 'skill' && cameraCue.weight > 0.02) {
        // 優先度3: 技（ギミック）発動追従カメラ（スローモーション＋周囲が見渡せる引きローアングル）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const dist = this.viewportAspect < 0.7 ? 6.9 : 5.5;

        const sideOffset = tp.x >= 0 ? -1.1 : 1.1;
        const skillCamX = tp.x * 0.5 + sideOffset;
        const skillCamZ = tp.z * 0.5 + dist;
        const skillCamY = Math.max(2.05, tp.y + 2.05);
        const safeCam = this.clampAboveFloor(skillCamX, skillCamY, skillCamZ);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x * 0.78, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, tp.y + 0.26, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z * 0.78, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, SKILL_FOV, ew);
        lerpRate = 10.5;
      } else {
        this.desiredPos.copy(this.overviewPos);
        this.desiredTarget.copy(this.overviewTarget);
        targetFov = BASE_FOV;
        lerpRate = 6.2;
      }
    }

    const alpha = 1 - Math.exp(-lerpRate * rawDt);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentTarget.lerp(this.desiredTarget, alpha);

    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, alpha);
      this.camera.updateProjectionMatrix();
    }

    this.camera.position.copy(this.currentPos);
    const totalShake = Math.max(micro.shakeIntensity, this.customShake);
    if (totalShake > 0.01) {
      this.shakeSeed += rawDt * 72;
      const amp = totalShake * 0.28;
      this.camera.position.x += Math.sin(this.shakeSeed * 1.3) * amp;
      this.camera.position.y += Math.cos(this.shakeSeed * 1.9) * amp * 0.7;
      this.camera.position.z += Math.sin(this.shakeSeed * 2.3) * amp * 0.6;
    }

    this.camera.lookAt(this.currentTarget);
  }
}
