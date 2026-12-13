import * as THREE from 'three';
import { STADIUM_CONFIG, getStadiumHeight } from '../physics/stadium';
import type { DynamicCameraCue, MicroCameraFocus } from '../physics/types';

export type CameraMode = 'customize' | 'assembling' | 'battle';

const BASE_FOV = 42;
const MICRO_FOV = 34;
const CUSTOMIZE_FOV = 36;
const SKILL_FOV = 35;

/** 壁の内側へ安全に収めるカメラ最大水平半径（bowlRadius=6.2 の内側） */
const SAFE_INNER_CAM_RADIUS = STADIUM_CONFIG.bowlRadius - 0.58;
/** 外周壁の天面高さ（壁＋トップアクセント＋余裕） */
const WALL_TOP_CLEAR_Y =
  getStadiumHeight(STADIUM_CONFIG.bowlRadius) + STADIUM_CONFIG.wallHeight + 0.28;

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

  public getCurrentTarget(): Readonly<THREE.Vector3> {
    return this.currentTarget;
  }

  /**
   * ローアングルカメラがスタジアム外周壁の裏側に入って視線を遮られないよう補正する。
   * 1) 可能な限り壁の内側（SAFE_INNER_CAM_RADIUS）へ回り込む／引き寄せる
   * 2) ターゲットが壁際・場外で壁外へ出る場合は、視線が壁上端を越える高度を確保する
   * 3) すり鉢の床面へのめり込みを防止する
   */
  private resolveWallClearCameraPos(
    targetX: number,
    targetY: number,
    targetZ: number,
    rawCamX: number,
    rawCamY: number,
    rawCamZ: number,
    minHorizontalDist: number,
  ): { x: number; y: number; z: number } {
    let camX = rawCamX;
    let camY = rawCamY;
    let camZ = rawCamZ;

    let camR = Math.hypot(camX, camZ);
    const bowlR = STADIUM_CONFIG.bowlRadius;

    // カメラが壁の近く・外側に出ている場合、まずターゲット→カメラ線上で壁内側へ引き戻す
    if (camR > SAFE_INNER_CAM_RADIUS) {
      const dx = camX - targetX;
      const dz = camZ - targetZ;
      const dist = Math.hypot(dx, dz);
      if (dist > 1e-4) {
        // |T + t * D|^2 = SAFE_INNER_CAM_RADIUS^2 の正の解を求める
        const a = dx * dx + dz * dz;
        const b = 2 * (targetX * dx + targetZ * dz);
        const c =
          targetX * targetX +
          targetZ * targetZ -
          SAFE_INNER_CAM_RADIUS * SAFE_INNER_CAM_RADIUS;
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const tHit = (-b + Math.sqrt(disc)) / (2 * a);
          if (tHit > 0 && tHit < 1) {
            const pulledDist = dist * tHit;
            if (pulledDist >= minHorizontalDist) {
              camX = targetX + dx * tHit;
              camZ = targetZ + dz * tHit;
              camR = Math.hypot(camX, camZ);
            } else {
              // 最小距離を保ちつつ可能な範囲まで寄せる
              const clampedT = Math.min(1, minHorizontalDist / dist);
              camX = targetX + dx * clampedT;
              camZ = targetZ + dz * clampedT;
              camR = Math.hypot(camX, camZ);
            }
          }
        }
      }
    }

    // それでもカメラが壁の外側寄りにある場合は、壁半径を通過する視線が壁天面を越える高さへ持ち上げる
    if (camR > bowlR - 0.32) {
      const dx = targetX - camX;
      const dz = targetZ - camZ;
      const a = dx * dx + dz * dz;
      const b = 2 * (camX * dx + camZ * dz);
      const c = camX * camX + camZ * camZ - bowlR * bowlR;
      const disc = b * b - 4 * a * c;
      let crossT = 0.35;
      if (a > 1e-4 && disc >= 0) {
        const sqrtD = Math.sqrt(disc);
        const t1 = (-b - sqrtD) / (2 * a);
        const t2 = (-b + sqrtD) / (2 * a);
        if (t1 > 0 && t1 < 1) {
          crossT = t1;
        } else if (t2 > 0 && t2 < 1) {
          crossT = t2;
        }
      }
      // y(crossT) = camY * (1 - crossT) + targetY * crossT >= WALL_TOP_CLEAR_Y
      const oneMinusT = Math.max(0.18, 1 - crossT);
      const requiredCamY = (WALL_TOP_CLEAR_Y - targetY * crossT) / oneMinusT;
      camY = Math.max(camY, requiredCamY);
    }

    // すり鉢床面へのめり込み防止
    const floorY = getStadiumHeight(Math.min(camR, bowlR));
    camY = Math.max(camY, floorY + 0.42);

    return { x: camX, y: camY, z: camZ };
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
        // 優先度1: 衝突スロー（壁に遮られない内周優先のローアングル！）
        const baseSideX = -micro.axisDir.z;
        const baseSideZ = micro.axisDir.x;
        const sideLen = Math.max(1e-4, Math.hypot(baseSideX, baseSideZ));
        const ux = baseSideX / sideLen;
        const uz = baseSideZ / sideLen;

        const baseZoomDist = this.viewportAspect < 0.7 ? 4.35 : 3.45;
        // 2候補 (+side / -side) のうち、壁の内側に収まりやすい側を優先（同程度なら手前 +Z 側）
        const candPosR = Math.hypot(
          micro.focusPoint.x + ux * baseZoomDist,
          micro.focusPoint.z + uz * baseZoomDist,
        );
        const candNegR = Math.hypot(
          micro.focusPoint.x - ux * baseZoomDist,
          micro.focusPoint.z - uz * baseZoomDist,
        );
        let nx = ux;
        let nz = uz;
        const posScore = candPosR - (uz > 0 ? 0.85 : 0);
        const negScore = candNegR - (-uz > 0 ? 0.85 : 0);
        if (negScore < posScore) {
          nx = -ux;
          nz = -uz;
        }

        const rawCamX = micro.focusPoint.x + nx * baseZoomDist;
        const rawCamZ = micro.focusPoint.z + nz * baseZoomDist;
        const rawCamY = Math.max(0.78, micro.focusPoint.y + 0.56);
        const safeCam = this.resolveWallClearCameraPos(
          micro.focusPoint.x,
          micro.focusPoint.y + 0.12,
          micro.focusPoint.z,
          rawCamX,
          rawCamY,
          rawCamZ,
          2.45,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, easedMicroW),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, easedMicroW),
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
        // 優先度2: 空中浮き上がりローアングル（スタジアム内側から見上げて壁遮蔽を回避！）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const groundY = getStadiumHeight(Math.hypot(tp.x, tp.z));
        const dist = this.viewportAspect < 0.7 ? 4.65 : 3.8;

        // ターゲットが外周にいるほどスタジアム中心側へ回り込み、壁の内側から床との隙間を撮る
        const tR = Math.hypot(tp.x, tp.z);
        const inwardBlend = THREE.MathUtils.clamp((tR - 1.2) / 3.5, 0, 0.85);
        const inX = tR > 1e-4 ? -tp.x / tR : 0;
        const inZ = tR > 1e-4 ? -tp.z / tR : 1;
        let dirX = inX * inwardBlend;
        let dirZ = (1 - inwardBlend) * 1.0 + inZ * inwardBlend;
        const dLen = Math.hypot(dirX, dirZ);
        if (dLen < 0.15) {
          dirX = 0.6;
          dirZ = 0.8;
        }
        const normLen = Math.hypot(dirX, dirZ);
        dirX /= normLen;
        dirZ /= normLen;

        const targetLookY = groundY + cameraCue.airHeight * 0.62 + 0.18;
        const rawCamX = tp.x + dirX * dist;
        const rawCamZ = tp.z + dirZ * dist;
        const rawCamY = Math.max(0.76, groundY + 0.64);
        const safeCam = this.resolveWallClearCameraPos(
          tp.x,
          targetLookY,
          tp.z,
          rawCamX,
          rawCamY,
          rawCamZ,
          2.55,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, targetLookY, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, 36, ew);
        lerpRate = 12.5;
      } else if (cameraCue.kind === 'skill' && cameraCue.weight > 0.02) {
        // 優先度3: 技（ギミック）発動追従カメラ（スローモーション＋壁回避内周ズーム）
        const w = cameraCue.weight;
        const ew = w * w * (3 - 2 * w);
        const tp = cameraCue.targetPos;
        const dist = this.viewportAspect < 0.7 ? 4.55 : 3.65;

        const tR = Math.hypot(tp.x, tp.z);
        const inwardBlend = THREE.MathUtils.clamp((tR - 1.4) / 3.4, 0, 0.78);
        const inX = tR > 1e-4 ? -tp.x / tR : 0;
        const inZ = tR > 1e-4 ? -tp.z / tR : 1;
        const sideSign = tp.x >= 0 ? -0.22 : 0.22;
        let dirX = sideSign * (1 - inwardBlend) + inX * inwardBlend;
        let dirZ = (1 - inwardBlend) * 0.98 + inZ * inwardBlend;
        const dLen = Math.max(0.15, Math.hypot(dirX, dirZ));
        dirX /= dLen;
        dirZ /= dLen;

        const rawCamX = tp.x + dirX * dist;
        const rawCamZ = tp.z + dirZ * dist;
        const rawCamY = Math.max(1.45, tp.y + 1.55);
        const safeCam = this.resolveWallClearCameraPos(
          tp.x,
          tp.y + 0.22,
          tp.z,
          rawCamX,
          rawCamY,
          rawCamZ,
          2.6,
        );

        this.desiredPos.set(
          THREE.MathUtils.lerp(this.overviewPos.x, safeCam.x, ew),
          THREE.MathUtils.lerp(this.overviewPos.y, safeCam.y, ew),
          THREE.MathUtils.lerp(this.overviewPos.z, safeCam.z, ew),
        );
        this.desiredTarget.set(
          THREE.MathUtils.lerp(this.overviewTarget.x, tp.x, ew),
          THREE.MathUtils.lerp(this.overviewTarget.y, tp.y + 0.22, ew),
          THREE.MathUtils.lerp(this.overviewTarget.z, tp.z, ew),
        );
        targetFov = THREE.MathUtils.lerp(BASE_FOV, SKILL_FOV, ew);
        lerpRate = 11.5;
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
