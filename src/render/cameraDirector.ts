import * as THREE from 'three';
import { STADIUM_CONFIG } from '../physics/stadium';
import type { MicroCameraFocus } from '../physics/types';

export type CameraMode = 'customize' | 'assembling' | 'battle';

const BASE_FOV = 42;
const MICRO_FOV = 34;
const CUSTOMIZE_FOV = 36;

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

    // 2. カスタマイズ＆アセンブリ専用クローズアップカメラ（動画1構図：3層分解コマが上下HUDの中央に綺麗に収まる）
    const customDist = this.viewportAspect < 0.7 ? 5.65 : 4.05;
    this.customizePos.set(0, 2.55, customDist);
    this.customizeTarget.set(0, 1.24, 0);
  }

  public triggerAssembleSnapShake(): void {
    this.customShake = 0.85;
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
    assembleProgress = 0,
  ): void {
    this.customShake = Math.max(0, this.customShake - rawDt * 3.4);
    let targetFov = BASE_FOV;
    let lerpRate = 7.5;

    if (mode === 'customize') {
      this.desiredPos.copy(this.customizePos);
      this.desiredTarget.copy(this.customizeTarget);
      targetFov = CUSTOMIZE_FOV;
      lerpRate = 8.0;
    } else if (mode === 'assembling') {
      // アセンブリ合体時：わずかに寄り→合体後に引くダイナミックカメラ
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
      const w = THREE.MathUtils.clamp(micro.zoomWeight, 0, 1);
      const easedW = w * w * (3 - 2 * w);

      if (easedW > 0.001) {
        let sideX = -micro.axisDir.z;
        let sideZ = micro.axisDir.x;
        if (sideZ < 0.15) {
          sideX = -sideX;
          sideZ = -sideZ;
        }
        const baseZoomDist = this.viewportAspect < 0.7 ? 4.25 : 3.35;
        const sideLen = Math.max(1e-4, Math.hypot(sideX, sideZ));
        const nx = sideX / sideLen;
        const nz = sideZ / sideLen;

        const microCamX = micro.focusPoint.x + nx * baseZoomDist;
        const microCamZ = micro.focusPoint.z + nz * baseZoomDist;
        const microCamY = Math.max(1.05, micro.focusPoint.y + 0.95);

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, microCamX, easedW),
          THREE.MathUtils.lerp(this.overviewPos.y, microCamY, easedW),
          THREE.MathUtils.lerp(this.overviewPos.z, microCamZ, easedW),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, micro.focusPoint.x, easedW),
          THREE.MathUtils.lerp(
            this.overviewTarget.y,
            micro.focusPoint.y + 0.08,
            easedW,
          ),
          THREE.MathUtils.lerp(this.overviewTarget.z, micro.focusPoint.z, easedW),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, MICRO_FOV, easedW);
        lerpRate = micro.active ? 14.0 : 6.8;
      } else {
        this.desiredPos.copy(this.overviewPos);
        this.desiredTarget.copy(this.overviewTarget);
        targetFov = BASE_FOV;
        lerpRate = 6.8;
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
