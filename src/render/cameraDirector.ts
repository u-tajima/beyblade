import * as THREE from 'three';
import { STADIUM_CONFIG } from '../physics/stadium';
import type { MicroCameraFocus } from '../physics/types';

const BASE_FOV = 42;
const MICRO_FOV = 35;

export class CameraDirector {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly overviewPos = new THREE.Vector3();
  private readonly overviewTarget = new THREE.Vector3();
  private readonly currentPos = new THREE.Vector3();
  private readonly currentTarget = new THREE.Vector3();
  private readonly desiredPos = new THREE.Vector3();
  private readonly desiredTarget = new THREE.Vector3();
  private shakeSeed = 0;
  private viewportAspect = 1;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
    this.resize(window.innerWidth, window.innerHeight);
    this.currentPos.copy(this.overviewPos);
    this.currentTarget.copy(this.overviewTarget);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
  }

  /**
   * 縦画面 (390x844) でもスタジアム全体が見切れず収まる俯瞰カメラを算出
   */
  public resize(width: number, height: number): void {
    const safeHeight = Math.max(1, height);
    this.viewportAspect = width / safeHeight;
    this.camera.aspect = this.viewportAspect;
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();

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
  }

  public snapToOverview(): void {
    this.currentPos.copy(this.overviewPos);
    this.currentTarget.copy(this.overviewTarget);
    this.camera.fov = BASE_FOV;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
  }

  /**
   * 俯瞰 ⇔ 衝突スロー（2体の中間点へ斜め下から寄り）＋ インパクトシェイク
   */
  public update(rawDt: number, micro: Readonly<MicroCameraFocus>): void {
    const w = THREE.MathUtils.clamp(micro.zoomWeight, 0, 1);
    const easedW = w * w * (3 - 2 * w);

    if (easedW > 0.001) {
      // 衝突軸に対して直交する横側から斜め下アングルで寄る
      // 常に手前側 (+Z 寄り) から撮ることでカメラの大反転を防ぐ
      let sideX = -micro.axisDir.z;
      let sideZ = micro.axisDir.x;
      if (sideZ < 0.15) {
        sideX = -sideX;
        sideZ = -sideZ;
      }
      // 縦画面では左右に2体が収まるよう少し距離を補正
      const baseZoomDist = this.viewportAspect < 0.7 ? 4.35 : 3.45;
      const sideLen = Math.max(1e-4, Math.hypot(sideX, sideZ));
      const nx = sideX / sideLen;
      const nz = sideZ / sideLen;

      // 2体の中間点へ斜め下（低めのカメラ位置からやや見上げ〜水平寄り）で寄る
      const microCamX = micro.focusPoint.x + nx * baseZoomDist;
      const microCamZ = micro.focusPoint.z + nz * baseZoomDist;
      const microCamY = Math.max(1.15, micro.focusPoint.y + 1.05);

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
    } else {
      this.desiredPos.copy(this.overviewPos);
      this.desiredTarget.copy(this.overviewTarget);
    }

    // スロー突入時は素早く寄り、復帰時は滑らかに戻す
    const lerpRate = micro.active ? 13.5 : 6.5;
    const alpha = 1 - Math.exp(-lerpRate * rawDt);
    this.currentPos.lerp(this.desiredPos, alpha);
    this.currentTarget.lerp(this.desiredTarget, alpha);

    // FOV 補間
    const targetFov = THREE.MathUtils.lerp(BASE_FOV, MICRO_FOV, easedW);
    if (Math.abs(this.camera.fov - targetFov) > 0.02) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, alpha);
      this.camera.updateProjectionMatrix();
    }

    // カメラシェイク適用（ヒットストップ解放インパクト）
    this.camera.position.copy(this.currentPos);
    if (micro.shakeIntensity > 0.01) {
      this.shakeSeed += rawDt * 68;
      const amp = micro.shakeIntensity * 0.26;
      this.camera.position.x += Math.sin(this.shakeSeed * 1.3) * amp;
      this.camera.position.y += Math.cos(this.shakeSeed * 1.9) * amp * 0.7;
      this.camera.position.z += Math.sin(this.shakeSeed * 2.3) * amp * 0.6;
    }

    this.camera.lookAt(this.currentTarget);
  }
}
