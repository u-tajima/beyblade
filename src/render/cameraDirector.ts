import * as THREE from 'three';
import { STADIUM_CONFIG, getStadiumHeight } from '../physics/stadium';
import type { DynamicCameraCue, MicroCameraFocus } from '../physics/types';

export type CameraMode = 'customize' | 'assembling' | 'battle';

const BASE_FOV = 42;
const MICRO_FOV = 34;
const CUSTOMIZE_FOV = 36;
const XDASH_FOV = 50;
const SKILL_FOV = 35;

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

    // 2. カスタマイズ＆アセンブリ専用クローズアップカメラ
    const customDist = this.viewportAspect < 0.7 ? 5.65 : 4.05;
    this.customizePos.set(0, 2.55, customDist);
    this.customizeTarget.set(0, 1.24, 0);
  }

  public triggerAssembleSnapShake(): void {
    this.customShake = Math.max(this.customShake, 0.85);
  }

  public triggerImpactShake(amount: number): void {
    this.customShake = Math.max(this.customShake, Math.min(1.0, amount));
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
        // 優先度1: 衝突スロー（浮き上がりもはっきり見える低めローアングル！）
        let sideX = -micro.axisDir.z;
        let sideZ = micro.axisDir.x;
        if (sideZ < 0.15) {
          sideX = -sideX;
          sideZ = -sideZ;
        }
        const baseZoomDist = this.viewportAspect < 0.7 ? 4.45 : 3.55;
        const sideLen = Math.max(1e-4, Math.hypot(sideX, sideZ));
        const nx = sideX / sideLen;
        const nz = sideZ / sideLen;

        const microCamX = micro.focusPoint.x + nx * baseZoomDist;
        const microCamZ = micro.focusPoint.z + nz * baseZoomDist;
        // 床とコマの隙間・浮き上がりがくっきりわかる水平寄りローアングル！
        const microCamY = Math.max(0.75, micro.focusPoint.y + 0.52);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, microCamX, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.y, microCamY, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.z, microCamZ, easedMicroW),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, micro.focusPoint.x, easedMicroW),
          THREE.MathUtils.lerp(
            this.overviewTarget.y,
            micro.focusPoint.y + 0.12,
            easedMicroW,
          ),
          THREE.MathUtils.lerp(this.overviewTarget.z, micro.focusPoint.z, easedMicroW),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, MICRO_FOV, easedMicroW);
        lerpRate = micro.active ? 14.5 : 7.0;
      } else if (cameraCue.kind === 'air' && cameraCue.weight > 0.02) {
        // 優先度2: 空中浮き上がりローアングル（ベイが空中に浮いているのが一目でわかる横〜見上げ画角！）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const groundY = getStadiumHeight(Math.hypot(tp.x, tp.z));
        const dist = this.viewportAspect < 0.7 ? 5.1 : 4.1;

        // 常に手前側 (+Z) から低い仰角で見上げて床とのギャップを強調
        const airCamX = tp.x * 0.65;
        const airCamZ = tp.z + dist;
        const airCamY = Math.max(0.78, groundY + 0.68);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, airCamX, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, airCamY, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, airCamZ, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, groundY + cameraCue.airHeight * 0.65 + 0.18, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, 36, ew);
        lerpRate = 12.5;
      } else if (cameraCue.kind === 'skill' && cameraCue.weight > 0.02) {
        // 優先度3: 技（ギミック）発動追従カメラ（技を使ったベイへグッと寄って追いかける！）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const dist = this.viewportAspect < 0.7 ? 4.8 : 3.8;

        const skillCamX = tp.x * 0.75 + (tp.x >= 0 ? -0.9 : 0.9);
        const skillCamZ = tp.z + dist;
        const skillCamY = Math.max(1.5, tp.y + 1.65);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, skillCamX, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, skillCamY, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, skillCamZ, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, tp.y + 0.22, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, SKILL_FOV, ew);
        lerpRate = 11.5;
      } else if (cameraCue.kind === 'xdash' && cameraCue.weight > 0.02) {
        // 優先度4: ベイブレードX式エクストリームダッシュ追従カメラ（後方斜めから爆走をトラッキング＋ワイドFOV！）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const tv = cameraCue.targetVel;
        const vLen = Math.hypot(tv.x, tv.z);
        // 進行方向の後方＋わずかに外周寄りから追いかけるダイナミック画角
        const bx = vLen > 0.5 ? -tv.x / vLen : 0;
        const bz = vLen > 0.5 ? -tv.z / vLen : 1;
        const rLen = Math.max(1e-4, Math.hypot(tp.x, tp.z));
        const ox = tp.x / rLen;
        const oz = tp.z / rLen;

        const chaseDist = this.viewportAspect < 0.7 ? 6.0 : 4.8;
        const chaseDirX = bx * 0.72 + ox * 0.45;
        const chaseDirZ = bz * 0.72 + oz * 0.45;
        const cLen = Math.max(1e-4, Math.hypot(chaseDirX, chaseDirZ));

        const dashCamX = tp.x + (chaseDirX / cLen) * chaseDist;
        const dashCamZ = tp.z + (chaseDirZ / cLen) * chaseDist;
        const dashCamY = Math.max(2.1, tp.y + 2.35);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, dashCamX, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, dashCamY, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, dashCamZ, ew),
        );
        // 視線はダッシュ中のベイと進行方向先（中央側）の中間を見る
        const lookAheadX = tp.x + (vLen > 0.5 ? (tv.x / vLen) * 1.1 : 0);
        const lookAheadZ = tp.z + (vLen > 0.5 ? (tv.z / vLen) * 1.1 : 0);
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, lookAheadX, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, tp.y + 0.2, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, lookAheadZ, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, XDASH_FOV, ew);
        lerpRate = 11.0;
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
