import * as THREE from 'three';
import { STADIUM_CONFIG, getStadiumHeight } from '../physics/stadium';
import type { DynamicCameraCue, MicroCameraFocus } from '../physics/types';

export type CameraMode = 'showcase' | 'customize' | 'assembling' | 'battle';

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
   * カメラ位置と注視点を結ぶ視線レイが、3ゾーン複合バンク型すり鉢の床（特に外周高バンクの縁）
   * に1ピクセルも遮られない最小カメラ高度を数学的に算出し補正する。
   */
  private ensureBowlSightlineClear(
    targetX: number,
    targetY: number,
    targetZ: number,
    camX: number,
    camY: number,
    camZ: number,
    margin = 0.58,
  ): { x: number; y: number; z: number } {
    const bowlR = STADIUM_CONFIG.bowlRadius;
    const samples = 18;
    let requiredCamY = camY;

    // 1) カメラ位置直下の床めり込み防止
    const camR = Math.hypot(camX, camZ);
    if (camR <= bowlR + 0.55) {
      const underY = getStadiumHeight(Math.min(camR, bowlR)) + margin;
      if (underY > requiredCamY) requiredCamY = underY;
    }

    // 2) カメラ(t=0) -> 注視点(t=1) の全線分で視線がすり鉢表面+marginを上回る高さを算出
    //    y_ray(t) = (1 - t) * camY + t * targetY >= y_bowl(r(t)) + margin
    for (let i = 1; i <= samples; i += 1) {
      const t = (i / (samples + 1)) * 0.92;
      const px = camX + (targetX - camX) * t;
      const pz = camZ + (targetZ - camZ) * t;
      const pr = Math.hypot(px, pz);
      if (pr > bowlR + 0.35) continue;

      const surfaceY = getStadiumHeight(Math.min(pr, bowlR));
      const minRayY = surfaceY + margin;
      const neededCamY = (minRayY - t * targetY) / Math.max(0.08, 1 - t);
      if (neededCamY > requiredCamY) {
        requiredCamY = neededCamY;
      }
    }

    return { x: camX, y: requiredCamY, z: camZ };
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
    let posLerpRate = 7.5;
    let targetLerpRate = 9.0;
    let applyBattleSightlineGuard = false;

    if (mode === 'customize' || mode === 'showcase') {
      this.desiredPos.copy(this.customizePos);
      this.desiredTarget.copy(this.customizeTarget);
      if (mode === 'showcase') {
        this.desiredPos.y += 0.22;
        this.desiredTarget.y += 0.14;
      }
      targetFov = CUSTOMIZE_FOV;
      posLerpRate = 8.0;
      targetLerpRate = 8.0;
    } else if (mode === 'assembling') {
      const punch = assembleProgress < 0.55 ? 0.86 : 0.96;
      this.desiredPos.set(
        0,
        this.customizePos.y * 0.92,
        this.customizePos.z * punch,
      );
      this.desiredTarget.set(0, 1.25, 0);
      targetFov = CUSTOMIZE_FOV - 2;
      posLerpRate = 10.0;
      targetLerpRate = 10.0;
    } else {
      applyBattleSightlineGuard = true;
      const microW = THREE.MathUtils.clamp(micro.zoomWeight, 0, 1);
      const easedMicroW = microW * microW * (3 - 2 * microW);

      if (easedMicroW > 0.05) {
        // 優先度1: 衝突スロー（2機と吹き飛び軌道が見渡せ、すり鉢の縁を越えて床に遮られない引きローアングル）
        const baseSideX = -micro.axisDir.z;
        const baseSideZ = micro.axisDir.x;
        const sideLen = Math.max(1e-4, Math.hypot(baseSideX, baseSideZ));
        const ux = baseSideX / sideLen;
        const uz = baseSideZ / sideLen;

        const baseZoomDist = this.viewportAspect < 0.7 ? 7.2 : 5.7;
        let nx = ux;
        let nz = uz;
        if (uz < 0.1) {
          nx = -ux;
          nz = -uz;
        }

        const lookX = micro.focusPoint.x * 0.72;
        const lookY = micro.focusPoint.y + 0.22;
        const lookZ = micro.focusPoint.z * 0.72;
        const rawCamX = micro.focusPoint.x * 0.52 + nx * baseZoomDist;
        const rawCamZ = micro.focusPoint.z * 0.52 + nz * baseZoomDist;
        const rawCamY = Math.max(2.35, micro.focusPoint.y + 1.65);
        const safeCam = this.ensureBowlSightlineClear(
          lookX,
          lookY,
          lookZ,
          rawCamX,
          rawCamY,
          rawCamZ,
          0.62,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, easedMicroW),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, lookX, easedMicroW),
          THREE.MathUtils.lerp(this.overviewTarget.y, lookY, easedMicroW),
          THREE.MathUtils.lerp(this.overviewTarget.z, lookZ, easedMicroW),
        );
        const returning = micro.phase === 'followthrough' || !micro.active;
        targetFov = returning
          ? THREE.MathUtils.lerp(BASE_FOV, BASE_FOV + 4, easedMicroW)
          : THREE.MathUtils.lerp(BASE_FOV, MICRO_FOV, easedMicroW);
        posLerpRate = returning ? 17.0 : 14.0;
        targetLerpRate = returning ? 20.0 : 15.0;
      } else if (cameraCue.kind === 'air' && cameraCue.weight > 0.02) {
        // 優先度2: 空中浮き上がり引きローアングル（床に遮られず床面とのギャップと全体像を両立）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const groundY = getStadiumHeight(Math.hypot(tp.x, tp.z));
        const dist = this.viewportAspect < 0.7 ? 7.6 : 6.0;

        const lookX = tp.x * 0.68;
        const lookY = groundY + cameraCue.airHeight * 0.58 + 0.26;
        const lookZ = tp.z * 0.68;
        const airCamX = tp.x * 0.42;
        const airCamZ = tp.z * 0.42 + dist;
        const airCamY = Math.max(2.35, groundY + 1.65);
        const safeCam = this.ensureBowlSightlineClear(
          lookX,
          lookY,
          lookZ,
          airCamX,
          airCamY,
          airCamZ,
          0.62,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, lookX, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, lookY, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, lookZ, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, AIR_FOV, ew);
        posLerpRate = 12.5;
        targetLerpRate = 14.0;
      } else if (cameraCue.kind === 'skill' && cameraCue.weight > 0.02) {
        // 優先度3: 技（ギミック）発動追従カメラ（スローモーション＋床遮蔽ゼロの引きローアングル）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const dist = this.viewportAspect < 0.7 ? 6.8 : 5.4;

        const lookX = tp.x * 0.72;
        const lookY = tp.y + 0.28;
        const lookZ = tp.z * 0.72;
        const sideOffset = tp.x >= 0 ? -1.0 : 1.0;
        const skillCamX = tp.x * 0.48 + sideOffset;
        const skillCamZ = tp.z * 0.48 + dist;
        const skillCamY = Math.max(2.6, tp.y + 2.15);
        const safeCam = this.ensureBowlSightlineClear(
          lookX,
          lookY,
          lookZ,
          skillCamX,
          skillCamY,
          skillCamZ,
          0.62,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, lookX, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, lookY, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, lookZ, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, SKILL_FOV, ew);
        posLerpRate = 11.5;
        targetLerpRate = 13.0;
      } else {
        // 俯瞰へ素早く復帰（戻る途中に展開を見逃さないよう高レスポンス＋一時ワイドFOV）
        this.desiredPos.copy(this.overviewPos);
        this.desiredTarget.copy(this.overviewTarget);
        const distToOverview = this.currentPos.distanceTo(this.overviewPos);
        const returnExtraFov = THREE.MathUtils.clamp((distToOverview - 0.6) * 0.45, 0, 4.5);
        targetFov = BASE_FOV + returnExtraFov;
        posLerpRate = 16.5;
        targetLerpRate = 20.0;
      }
    }

    const posAlpha = 1 - Math.exp(-posLerpRate * rawDt);
    const targetAlpha = 1 - Math.exp(-targetLerpRate * rawDt);
    this.currentPos.lerp(this.desiredPos, posAlpha);
    this.currentTarget.lerp(this.desiredTarget, targetAlpha);

    // 遷移中フレームも含め、バトル中は常にすり鉢の床で視線が遮られない高度を最終保証
    if (applyBattleSightlineGuard && this.currentPos.y < 7.5) {
      const guarded = this.ensureBowlSightlineClear(
        this.currentTarget.x,
        this.currentTarget.y,
        this.currentTarget.z,
        this.currentPos.x,
        this.currentPos.y,
        this.currentPos.z,
        0.52,
      );
      this.currentPos.y = guarded.y;
    }

    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, posAlpha);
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
