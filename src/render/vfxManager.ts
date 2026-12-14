import * as THREE from 'three';
import type {
  ActionVfxEvent,
  BeyId,
  BeyState,
  CollisionEvent,
  GimmickTriggerEvent,
  MicroContactKind,
  Vec3,
} from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

const RIBBON_SAMPLES = 28;

interface TrailSample {
  x: number;
  y: number;
  z: number;
  width: number;
}

interface RibbonTrail {
  readonly id: BeyId;
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.MeshBasicMaterial;
  readonly positions: Float32Array;
  readonly colors: Float32Array;
  readonly headColor: THREE.Color;
  readonly tailColor: THREE.Color;
  readonly samples: TrailSample[];
  sparkEmitAcc: number;
}

interface ShockRing {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  startScale: number;
  maxScale: number;
}

interface SparkParticle {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  duration: number;
  gravityScale: number;
}

const CONTACT_COLORS: Record<MicroContactKind, [number, number]> = {
  clash: [0xffd166, 0x38bdf8],
  upper: [0xf472b6, 0xff9f1c],
  smash: [0xfb7185, 0xa855f7],
};

export class VfxManager {
  private readonly scene: THREE.Scene;
  private readonly trails: Map<BeyId, RibbonTrail> = new Map();
  private readonly shockRings: ShockRing[] = [];
  private readonly sparks: SparkParticle[] = [];
  private readonly ringGeom: THREE.RingGeometry;
  private readonly sparkGeom: THREE.BoxGeometry;

  // アセンブリ合体用の螺旋オーラリング＆光柱
  private readonly assembleGroup: THREE.Group;
  private readonly assembleCyanRing: THREE.Mesh;
  private readonly assembleOrangeRing: THREE.Mesh;
  private readonly assembleBeam: THREE.Mesh;
  private readonly assembleMaterials: THREE.MeshBasicMaterial[] = [];
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.ringGeom = new THREE.RingGeometry(0.18, 0.36, 36);
    this.ringGeom.rotateX(-Math.PI / 2);
    this.sparkGeom = new THREE.BoxGeometry(0.048, 0.048, 0.36);
    this.disposableGeometries.push(this.ringGeom, this.sparkGeom);

    // プレイヤー＝電撃シアン、CPU＝炎オレンジのリボン軌跡（動画2準拠）
    this.trails.set(
      'player',
      this.createRibbonTrail('player', 0x7dd3fc, 0x0284c7),
    );
    this.trails.set(
      'cpu',
      this.createRibbonTrail('cpu', 0xfef08a, 0xea580c),
    );

    // アセンブリ演出グループ（通常は非表示）
    this.assembleGroup = new THREE.Group();
    this.assembleGroup.visible = false;

    const helixGeom1 = new THREE.TorusGeometry(0.95, 0.045, 10, 48);
    helixGeom1.rotateX(Math.PI * 0.42);
    const matCyan = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.assembleCyanRing = new THREE.Mesh(helixGeom1, matCyan);

    const helixGeom2 = new THREE.TorusGeometry(0.88, 0.045, 10, 48);
    helixGeom2.rotateX(-Math.PI * 0.42);
    const matOrange = new THREE.MeshBasicMaterial({
      color: 0xff8c1a,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.assembleOrangeRing = new THREE.Mesh(helixGeom2, matOrange);

    const beamGeom = new THREE.CylinderGeometry(0.08, 0.24, 3.0, 20, 1, true);
    const matBeam = new THREE.MeshBasicMaterial({
      color: 0xff9f1c,
      transparent: true,
      opacity: 0.55,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.assembleBeam = new THREE.Mesh(beamGeom, matBeam);
    this.assembleBeam.position.y = -0.35;

    this.assembleGroup.add(
      this.assembleCyanRing,
      this.assembleOrangeRing,
      this.assembleBeam,
    );
    this.scene.add(this.assembleGroup);

    this.assembleMaterials.push(matCyan, matOrange, matBeam);
    this.disposableGeometries.push(helixGeom1, helixGeom2, beamGeom);
    this.disposableMaterials.push(matCyan, matOrange, matBeam);
  }

  public clearTrails(): void {
    for (const trail of this.trails.values()) {
      trail.samples.length = 0;
      trail.geometry.setDrawRange(0, 0);
      trail.mesh.visible = false;
    }
  }

  /**
   * カスタマイズ「決定」時の3層合体オーラ演出を更新（progress: 0..1）
   */
  public updateAssembleEffect(
    active: boolean,
    progress: number,
    center: Vec3,
    justSnapped: boolean,
  ): void {
    this.assembleGroup.visible = active;
    if (!active) return;

    this.assembleGroup.position.set(center.x, center.y, center.z);
    // 合体前後でリングが回転しながらギュッと収束→開放
    const tighten = progress < 0.52 ? 1.15 - progress * 0.85 : 0.7 + (progress - 0.52) * 1.4;
    this.assembleCyanRing.scale.setScalar(Math.max(0.45, tighten));
    this.assembleOrangeRing.scale.setScalar(Math.max(0.45, tighten * 0.94));
    this.assembleCyanRing.rotation.y = progress * Math.PI * 6.5;
    this.assembleOrangeRing.rotation.y = -progress * Math.PI * 7.2;

    const fade = progress < 0.15 ? progress / 0.15 : progress > 0.72 ? Math.max(0, 1 - (progress - 0.72) / 0.28) : 1;
    this.assembleMaterials[0].opacity = 0.72 * fade;
    this.assembleMaterials[1].opacity = 0.72 * fade;
    this.assembleMaterials[2].opacity = (progress < 0.6 ? 0.34 : 0.34 * fade);

    if (justSnapped) {
      // ガチャン合体の瞬間に衝撃波＋大量の黄金＆シアンスパーク炸裂！
      this.spawnRing(center, 0x38bdf8, 0.38, 0.45, 3.8);
      this.spawnRing(center, 0xffa62b, 0.30, 0.35, 2.8);
      this.spawnSparkBurst(center, 0xffd166, 0x38bdf8, 32, 6.2, 4.2);
    }
  }

  /**
   * 毎フレームの走行軌跡（発光リボン）と床擦れ／レール火花を更新
   */
  public syncTrails(beys: readonly [BeyState, BeyState], dt: number, isRunning: boolean): void {
    for (const bey of beys) {
      const trail = this.trails.get(bey.id);
      if (!trail) continue;

      if (!isRunning || bey.isOut || bey.isBursted || bey.isStopped) {
        if (trail.samples.length > 0 && dt > 0) {
          trail.samples.pop();
          this.rebuildRibbonGeometry(trail);
        }
        continue;
      }

      const speed = Math.hypot(bey.vel.x, bey.vel.z);
      const gimmickActive =
        bey.gimmicks.mid.activeTimer > 0 || bey.gimmicks.bottom.activeTimer > 0;
      const isXDash = bey.xDashTimer > 0;
      const baseWidth =
        0.18 +
        Math.min(0.24, speed * 0.022) +
        (bey.onAccelRail ? 0.14 : 0) +
        (gimmickActive ? 0.12 : 0) +
        (isXDash ? 0.30 : 0);

      const y = bey.pos.y + 0.26;
      const head = trail.samples[0];
      const movedSq = head
        ? (bey.pos.x - head.x) ** 2 + (bey.pos.z - head.z) ** 2
        : 999;

      if (movedSq > 0.012) {
        trail.samples.unshift({ x: bey.pos.x, y, z: bey.pos.z, width: baseWidth });
        if (trail.samples.length > RIBBON_SAMPLES) {
          trail.samples.pop();
        }
        this.rebuildRibbonGeometry(trail);
      }

      // 走行中の火花エミッター（X-DASH中は凄まじいギヤ火花を連射！）
      const emitRate = isXDash
        ? 42
        : bey.isScraping
          ? 26
          : bey.onAccelRail
            ? 22
            : speed > 4.5
              ? 10
              : 0;
      if (emitRate > 0) {
        trail.sparkEmitAcc += emitRate * dt;
        while (trail.sparkEmitAcc >= 1) {
          trail.sparkEmitAcc -= 1;
          const colorHex = bey.id === 'player' ? 0x38bdf8 : 0xff9f1c;
          this.spawnSingleSpark(
            { x: bey.pos.x, y: bey.pos.y + 0.18, z: bey.pos.z },
            bey.isScraping ? 0xffd166 : colorHex,
            -bey.vel.x * 0.35 + (Math.random() - 0.5) * 2.6,
            1.2 + Math.random() * 2.2,
            -bey.vel.z * 0.35 + (Math.random() - 0.5) * 2.6,
            0.22 + Math.random() * 0.14,
          );
        }
      }
    }
  }

  public spawnCollisionVfx(events: readonly CollisionEvent[]): void {
    for (const ev of events) {
      const [primaryHex, secondaryHex] = CONTACT_COLORS[ev.kind];
      const scaleBoost = ev.recoilCounteredBy ? 1.45 : 1.0;

      // 2重衝撃波リング（接触点＆グラウンド）
      this.spawnRing(ev.pos, primaryHex, 0.32, 0.55, (3.2 + ev.intensity * 1.5) * scaleBoost);
      this.spawnRing(
        { x: ev.pos.x, y: Math.max(0.05, ev.pos.y - 0.28), z: ev.pos.z },
        secondaryHex,
        0.38,
        0.4,
        (2.4 + ev.intensity * 1.3) * scaleBoost,
      );

      // 動画2レベルの放射状白熱スパークバースト
      const count = Math.min(
        34,
        Math.round((14 + ev.bladeEngagement * 16) * scaleBoost),
      );
      this.spawnSparkBurst(
        ev.pos,
        primaryHex,
        secondaryHex,
        count,
        4.2 + ev.intensity * 3.8,
        2.4 + (ev.kind === 'upper' ? 2.8 : 1.4),
      );
    }
  }

  public spawnGimmickVfx(events: readonly GimmickTriggerEvent[]): void {
    for (const ev of events) {
      const mainHex = ev.isJust
        ? 0xffd166
        : ev.gimmickId === 'overdrive'
          ? 0x38bdf8
          : ev.gimmickId === 'iron_guard'
            ? 0x10b981
            : ev.gimmickId === 'wing_slash'
              ? 0xf97316
              : 0xd946ef;
      this.spawnRing(ev.pos, mainHex, 0.42, 0.65, ev.isJust ? 4.4 : 3.6);
      this.spawnRing(ev.pos, 0xffffff, 0.28, 0.35, 2.3);
      this.spawnSparkBurst(ev.pos, mainHex, 0xffffff, ev.isJust ? 30 : 20, 5.4, 4.2);
    }
  }

  public spawnActionVfx(events: readonly ActionVfxEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'xdash_start') {
        const mainHex = ev.beyId === 'player' ? 0x38bdf8 : 0xff8c42;
        this.spawnRing(ev.pos, mainHex, 0.40, 0.6, 4.2);
        this.spawnRing(ev.pos, 0xffffff, 0.26, 0.4, 2.5);
        this.spawnSparkBurst(ev.pos, mainHex, 0xfef08a, 24, 6.4, 3.6);
      } else if (ev.type === 'wall_bounce') {
        this.spawnRing(ev.pos, 0xfbbf24, 0.30, 0.45, 2.8 + ev.intensity * 0.8);
        this.spawnSparkBurst(ev.pos, 0xff9f1c, 0xffffff, 18, 5.5, 3.5);
      } else if (ev.type === 'air_land') {
        this.spawnRing(ev.pos, 0x7dd3fc, 0.30, 0.5, 2.6 + ev.intensity * 0.8);
        this.spawnSparkBurst(ev.pos, 0x38bdf8, 0xfbbf24, 12, 3.8, 2.2);
      }
    }
  }

  public spawnDropLandingVfx(pos: Vec3): void {
    this.spawnRing({ x: pos.x, y: pos.y + 0.06, z: pos.z }, 0x38bdf8, 0.34, 0.45, 2.8);
    this.spawnSparkBurst({ x: pos.x, y: pos.y + 0.14, z: pos.z }, 0x38bdf8, 0xfbbf24, 14, 3.8, 2.5);
  }

  public spawnShootLaunchVfx(pos: Vec3, isPerfect: boolean): void {
    this.spawnRing({ x: pos.x, y: pos.y + 0.1, z: pos.z }, isPerfect ? 0xfbbf24 : 0x38bdf8, 0.38, 0.5, isPerfect ? 4.2 : 3.2);
    this.spawnSparkBurst({ x: pos.x, y: pos.y + 0.2, z: pos.z }, isPerfect ? 0xfde047 : 0x38bdf8, 0xff8c42, isPerfect ? 26 : 16, 5.4, 3.2);
  }

  public spawnBurstExplosion(pos: Vec3): void {
    this.spawnRing(pos, 0xffd166, 0.45, 0.6, 5.2);
    this.spawnRing(pos, 0x38bdf8, 0.55, 0.5, 4.4);
    this.spawnSparkBurst(pos, 0xffd166, 0xff6b35, 42, 7.4, 5.2);
  }

  public update(dt: number): void {
    for (let i = this.shockRings.length - 1; i >= 0; i -= 1) {
      const ring = this.shockRings[i];
      ring.age += dt;
      const t = ring.age / ring.duration;
      if (t >= 1) {
        this.scene.remove(ring.mesh);
        ring.material.dispose();
        this.shockRings.splice(i, 1);
      } else {
        const ease = 1 - (1 - t) * (1 - t);
        ring.mesh.scale.setScalar(
          ring.startScale + ease * (ring.maxScale - ring.startScale),
        );
        ring.material.opacity = (1 - t) * 0.95;
      }
    }

    for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
      const sp = this.sparks[i];
      sp.age += dt;
      const t = sp.age / sp.duration;
      if (t >= 1) {
        this.scene.remove(sp.mesh);
        sp.material.dispose();
        this.sparks.splice(i, 1);
      } else {
        sp.vy -= 18 * sp.gravityScale * dt;
        sp.mesh.position.x += sp.vx * dt;
        sp.mesh.position.y += sp.vy * dt;
        sp.mesh.position.z += sp.vz * dt;
        // 進行方向へ細長い火花を向ける
        const speed = Math.hypot(sp.vx, sp.vy, sp.vz);
        if (speed > 0.1) {
          sp.mesh.lookAt(
            sp.mesh.position.x + sp.vx,
            sp.mesh.position.y + sp.vy,
            sp.mesh.position.z + sp.vz,
          );
        }
        sp.material.opacity = 1 - t * t;
        sp.mesh.scale.set(1 - t * 0.4, 1 - t * 0.4, 1.15 - t * 0.55);
      }
    }
  }

  public dispose(): void {
    for (const trail of this.trails.values()) {
      this.scene.remove(trail.mesh);
      trail.geometry.dispose();
      trail.material.dispose();
    }
    this.trails.clear();

    for (const ring of this.shockRings) {
      this.scene.remove(ring.mesh);
      ring.material.dispose();
    }
    this.shockRings.length = 0;

    for (const sp of this.sparks) {
      this.scene.remove(sp.mesh);
      sp.material.dispose();
    }
    this.sparks.length = 0;

    this.scene.remove(this.assembleGroup);

    for (const g of this.disposableGeometries) g.dispose();
    this.disposableGeometries.length = 0;
    for (const m of this.disposableMaterials) m.dispose();
    this.disposableMaterials.length = 0;
  }

  private createRibbonTrail(
    id: BeyId,
    headHex: number,
    tailHex: number,
  ): RibbonTrail {
    const vertCount = RIBBON_SAMPLES * 2;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices: number[] = [];

    for (let i = 0; i < RIBBON_SAMPLES - 1; i += 1) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, c, b, b, c, d);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.setDrawRange(0, 0);

    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.scene.add(mesh);

    return {
      id,
      mesh,
      geometry,
      material,
      positions,
      colors,
      headColor: new THREE.Color(headHex),
      tailColor: new THREE.Color(tailHex),
      samples: [],
      sparkEmitAcc: 0,
    };
  }

  private rebuildRibbonGeometry(trail: RibbonTrail): void {
    const n = trail.samples.length;
    if (n < 2) {
      trail.mesh.visible = false;
      trail.geometry.setDrawRange(0, 0);
      return;
    }

    trail.mesh.visible = true;
    const tmpCol = new THREE.Color();

    for (let i = 0; i < n; i += 1) {
      const cur = trail.samples[i];
      const prev = trail.samples[Math.max(0, i - 1)];
      const next = trail.samples[Math.min(n - 1, i + 1)];

      let dx = prev.x - next.x;
      let dz = prev.z - next.z;
      const len = Math.hypot(dx, dz);
      if (len > 1e-4) {
        dx /= len;
        dz /= len;
      } else {
        dx = 1;
        dz = 0;
      }

      // 進行方向と水平直交ベクトル
      const px = -dz;
      const pz = dx;
      const t = i / (n - 1); // 0=先端, 1=尾端
      const halfW = cur.width * (1 - t * 0.88);
      const brightness = (1 - t) * (1 - t * 0.45);

      const leftIdx = i * 2 * 3;
      const rightIdx = (i * 2 + 1) * 3;

      trail.positions[leftIdx] = cur.x + px * halfW;
      trail.positions[leftIdx + 1] = cur.y;
      trail.positions[leftIdx + 2] = cur.z + pz * halfW;

      trail.positions[rightIdx] = cur.x - px * halfW;
      trail.positions[rightIdx + 1] = cur.y;
      trail.positions[rightIdx + 2] = cur.z - pz * halfW;

      tmpCol.copy(trail.headColor).lerp(trail.tailColor, t).multiplyScalar(brightness * 0.88);

      trail.colors[leftIdx] = tmpCol.r;
      trail.colors[leftIdx + 1] = tmpCol.g;
      trail.colors[leftIdx + 2] = tmpCol.b;

      trail.colors[rightIdx] = tmpCol.r;
      trail.colors[rightIdx + 1] = tmpCol.g;
      trail.colors[rightIdx + 2] = tmpCol.b;
    }

    const posAttr = trail.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = trail.geometry.getAttribute('color') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    trail.geometry.setDrawRange(0, (n - 1) * 6);
  }

  private spawnRing(
    pos: Vec3,
    colorHex: number,
    duration: number,
    startScale: number,
    maxScale: number,
  ): void {
    if (this.shockRings.length >= 20) return;
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.ringGeom, mat);
    mesh.position.set(pos.x, pos.y, pos.z);
    mesh.scale.setScalar(startScale);
    this.scene.add(mesh);
    this.shockRings.push({
      mesh,
      material: mat,
      age: 0,
      duration,
      startScale,
      maxScale,
    });
  }

  private spawnSparkBurst(
    pos: Vec3,
    colorA: number,
    colorB: number,
    count: number,
    speedBase: number,
    upBase: number,
  ): void {
    for (let i = 0; i < count; i += 1) {
      if (this.sparks.length >= graphicsConfig.maxParticles) break;
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.45;
      const spd = speedBase * (0.55 + Math.random() * 0.85);
      const vy = upBase * (0.4 + Math.random() * 1.15);
      const hex = i % 4 === 0 ? 0xffffff : i % 2 === 0 ? colorA : colorB;
      this.spawnSingleSpark(
        pos,
        hex,
        Math.cos(angle) * spd,
        vy,
        Math.sin(angle) * spd,
        0.26 + Math.random() * 0.24,
      );
    }
  }

  private spawnSingleSpark(
    pos: Vec3,
    colorHex: number,
    vx: number,
    vy: number,
    vz: number,
    duration: number,
  ): void {
    if (this.sparks.length >= graphicsConfig.maxParticles) return;
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 1.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.sparkGeom, mat);
    mesh.position.set(pos.x, pos.y, pos.z);
    this.scene.add(mesh);
    this.sparks.push({
      mesh,
      material: mat,
      vx,
      vy,
      vz,
      age: 0,
      duration,
      gravityScale: 0.9,
    });
  }
}
