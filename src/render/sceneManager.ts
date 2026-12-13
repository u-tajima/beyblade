import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  STADIUM_CONFIG,
  getStadiumHeight,
  isAngleInOverPocket,
} from '../physics/stadium';
import type { CollisionEvent, MicroContactKind } from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

interface FlashRing {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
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
}

const CONTACT_COLORS: Record<MicroContactKind, number> = {
  clash: 0xffd166,
  upper: 0xf472b6,
  smash: 0xfb7185,
};

export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly stadiumGroup: THREE.Group;
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly envRenderTarget: THREE.WebGLRenderTarget;
  private readonly flashRings: FlashRing[] = [];
  private readonly sparks: SparkParticle[] = [];
  private readonly flashRingGeometry: THREE.RingGeometry;
  private readonly sparkGeometry: THREE.BoxGeometry;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a0f1c);
    this.scene.fog = new THREE.FogExp2(0x0a0f1c, 0.018);

    this.camera = new THREE.PerspectiveCamera(
      42,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.1,
      120,
    );

    this.renderer = new THREE.WebGLRenderer({
      antialias: graphicsConfig.antialias,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, graphicsConfig.pixelRatioMax),
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = graphicsConfig.enableShadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    container.appendChild(this.renderer.domElement);

    // 金属パーツ（Blender GLB）の質感を引き出す軽量プロシージャル環境マップ
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    this.setupLights();

    this.stadiumGroup = new THREE.Group();
    this.buildStadium();
    this.scene.add(this.stadiumGroup);

    this.flashRingGeometry = new THREE.RingGeometry(0.16, 0.34, 28);
    this.flashRingGeometry.rotateX(-Math.PI / 2);
    this.sparkGeometry = new THREE.BoxGeometry(0.055, 0.055, 0.28);
    this.disposableGeometries.push(this.flashRingGeometry, this.sparkGeometry);
  }

  public resize(width: number, height: number): void {
    const safeHeight = Math.max(1, height);
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, graphicsConfig.pixelRatioMax),
    );
    this.renderer.setSize(width, safeHeight);
  }

  public spawnCollisionFlashes(events: readonly CollisionEvent[]): void {
    for (const ev of events) {
      const colorHex = CONTACT_COLORS[ev.kind];

      // 衝撃波リング
      if (this.flashRings.length < 16) {
        const mat = new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.flashRingGeometry, mat);
        mesh.position.set(ev.pos.x, ev.pos.y, ev.pos.z);
        mesh.scale.setScalar(0.65);
        this.scene.add(mesh);
        this.flashRings.push({
          mesh,
          material: mat,
          age: 0,
          duration: 0.28,
          maxScale: 2.6 + ev.intensity * 1.4,
        });
      }

      // 簡易スパークバースト（maxParticles 制限準拠）
      const sparkCount = Math.min(
        18,
        Math.max(6, Math.round(7 + ev.bladeEngagement * 11)),
      );
      for (let i = 0; i < sparkCount; i += 1) {
        if (this.sparks.length >= graphicsConfig.maxParticles) break;
        const angle = (i / sparkCount) * Math.PI * 2 + Math.random() * 0.4;
        const speed = 3.2 + Math.random() * (4.5 + ev.intensity * 3.0);
        const vy = 1.6 + Math.random() * (3.2 + (ev.kind === 'upper' ? 2.4 : 0));

        const mat = new THREE.MeshBasicMaterial({
          color: i % 3 === 0 ? 0xffffff : colorHex,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(this.sparkGeometry, mat);
        mesh.position.set(ev.pos.x, ev.pos.y, ev.pos.z);
        mesh.rotation.y = -angle;
        this.scene.add(mesh);

        this.sparks.push({
          mesh,
          material: mat,
          vx: Math.cos(angle) * speed,
          vy,
          vz: Math.sin(angle) * speed,
          age: 0,
          duration: 0.22 + Math.random() * 0.16,
        });
      }
    }
  }

  public updateEffects(dt: number): void {
    for (let i = this.flashRings.length - 1; i >= 0; i -= 1) {
      const ring = this.flashRings[i];
      ring.age += dt;
      const t = ring.age / ring.duration;
      if (t >= 1) {
        this.scene.remove(ring.mesh);
        ring.material.dispose();
        this.flashRings.splice(i, 1);
      } else {
        const s = 0.65 + (1 - (1 - t) * (1 - t)) * ring.maxScale;
        ring.mesh.scale.setScalar(s);
        ring.material.opacity = (1 - t) * 0.92;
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
        sp.vy -= 18 * dt;
        sp.mesh.position.x += sp.vx * dt;
        sp.mesh.position.y += sp.vy * dt;
        sp.mesh.position.z += sp.vz * dt;
        sp.material.opacity = 1 - t;
        sp.mesh.scale.setScalar(1 - t * 0.5);
      }
    }
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  public dispose(): void {
    for (const ring of this.flashRings) {
      this.scene.remove(ring.mesh);
      ring.material.dispose();
    }
    this.flashRings.length = 0;

    for (const sp of this.sparks) {
      this.scene.remove(sp.mesh);
      sp.material.dispose();
    }
    this.sparks.length = 0;

    for (const geom of this.disposableGeometries) {
      geom.dispose();
    }
    this.disposableGeometries.length = 0;

    for (const mat of this.disposableMaterials) {
      mat.dispose();
    }
    this.disposableMaterials.length = 0;

    this.envRenderTarget.dispose();
    this.renderer.dispose();
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.85);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.85);
    dir.position.set(7, 16, 9);
    if (graphicsConfig.enableShadows) {
      dir.castShadow = true;
      dir.shadow.bias = -0.0005;
      dir.shadow.normalBias = 0.025;
      dir.shadow.mapSize.set(
        graphicsConfig.shadowMapSize,
        graphicsConfig.shadowMapSize,
      );
      const d = STADIUM_CONFIG.bowlRadius + 2.5;
      dir.shadow.camera.left = -d;
      dir.shadow.camera.right = d;
      dir.shadow.camera.top = d;
      dir.shadow.camera.bottom = -d;
      dir.shadow.camera.near = 2;
      dir.shadow.camera.far = 36;
    }
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.65);
    rim.position.set(-9, 8, -10);
    this.scene.add(rim);
  }

  private buildStadium(): void {
    this.buildBowlMesh();
    this.buildGuideRings();
    this.buildOuterWallsAndPockets();
    this.buildBasePlatform();
  }

  private buildBowlMesh(): void {
    const radialSegments = 36;
    const angularSegments = 96;
    const maxR = STADIUM_CONFIG.bowlRadius;

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const colCenter = new THREE.Color(0x162238);
    const colMid = new THREE.Color(0x1b2b47);
    const colRail = new THREE.Color(0x0f3b57);
    const colEdge = new THREE.Color(0x233554);
    const tempColor = new THREE.Color();

    for (let ir = 0; ir <= radialSegments; ir += 1) {
      const r = (ir / radialSegments) * maxR;
      const y = getStadiumHeight(r);

      for (let ia = 0; ia <= angularSegments; ia += 1) {
        const theta = (ia / angularSegments) * Math.PI * 2;
        const x = Math.cos(theta) * r;
        const z = Math.sin(theta) * r;
        positions.push(x, y, z);

        if (r < 1.35) {
          tempColor.copy(colCenter);
        } else if (
          r >= STADIUM_CONFIG.railInnerRadius &&
          r <= STADIUM_CONFIG.railOuterRadius
        ) {
          tempColor.copy(colRail);
        } else if (r > STADIUM_CONFIG.railOuterRadius) {
          tempColor.copy(colEdge);
        } else {
          tempColor.copy(colMid);
        }

        if (r > STADIUM_CONFIG.railOuterRadius && isAngleInOverPocket(theta)) {
          tempColor.lerp(new THREE.Color(0x7f1d1d), 0.72);
        }

        colors.push(tempColor.r, tempColor.g, tempColor.b);
      }
    }

    const rowStride = angularSegments + 1;
    for (let ir = 0; ir < radialSegments; ir += 1) {
      for (let ia = 0; ia < angularSegments; ia += 1) {
        const a = ir * rowStride + ia;
        const b = a + 1;
        const c = (ir + 1) * rowStride + ia;
        const d = c + 1;
        indices.push(a, c, b);
        indices.push(b, c, d);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.18,
    });

    const bowlMesh = new THREE.Mesh(geom, mat);
    bowlMesh.receiveShadow = graphicsConfig.enableShadows;
    this.stadiumGroup.add(bowlMesh);

    this.disposableGeometries.push(geom);
    this.disposableMaterials.push(mat);
  }

  private buildGuideRings(): void {
    const ringSpecs = [
      { radius: 1.35, color: 0x38bdf8, opacity: 0.45, width: 0.05 },
      { radius: 3.0, color: 0x64748b, opacity: 0.28, width: 0.04 },
      {
        radius: STADIUM_CONFIG.railInnerRadius,
        color: 0x22d3ee,
        opacity: 0.75,
        width: 0.08,
      },
      {
        radius: STADIUM_CONFIG.railOuterRadius,
        color: 0x22d3ee,
        opacity: 0.75,
        width: 0.08,
      },
    ];

    for (const spec of ringSpecs) {
      const geom = new THREE.RingGeometry(
        spec.radius - spec.width * 0.5,
        spec.radius + spec.width * 0.5,
        84,
      );
      geom.rotateX(-Math.PI / 2);

      const posAttr = geom.getAttribute('position');
      for (let i = 0; i < posAttr.count; i += 1) {
        const vx = posAttr.getX(i);
        const vz = posAttr.getZ(i);
        const vr = Math.hypot(vx, vz);
        posAttr.setY(i, getStadiumHeight(vr) + 0.015);
      }
      posAttr.needsUpdate = true;

      const mat = new THREE.MeshBasicMaterial({
        color: spec.color,
        transparent: true,
        opacity: spec.opacity,
        side: THREE.DoubleSide,
      });

      const mesh = new THREE.Mesh(geom, mat);
      this.stadiumGroup.add(mesh);
      this.disposableGeometries.push(geom);
      this.disposableMaterials.push(mat);
    }

    const tickCount = 36;
    const tickGeom = new THREE.BoxGeometry(0.18, 0.03, 0.34);
    const tickMat = new THREE.MeshBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.6,
    });
    this.disposableGeometries.push(tickGeom);
    this.disposableMaterials.push(tickMat);

    const railMidR =
      (STADIUM_CONFIG.railInnerRadius + STADIUM_CONFIG.railOuterRadius) * 0.5;
    const railMidY = getStadiumHeight(railMidR) + 0.015;
    for (let i = 0; i < tickCount; i += 1) {
      const angle = (i / tickCount) * Math.PI * 2;
      const tick = new THREE.Mesh(tickGeom, tickMat);
      tick.position.set(
        Math.cos(angle) * railMidR,
        railMidY,
        Math.sin(angle) * railMidR,
      );
      tick.rotation.y = -angle;
      this.stadiumGroup.add(tick);
    }
  }

  private buildOuterWallsAndPockets(): void {
    const segments = 96;
    const innerR = STADIUM_CONFIG.bowlRadius;
    const outerR = innerR + STADIUM_CONFIG.wallThickness;
    const rimY = getStadiumHeight(innerR);
    const topY = rimY + STADIUM_CONFIG.wallHeight;

    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.35,
      metalness: 0.55,
    });
    const wallTopAccentMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.4,
    });
    const pocketMarkerMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xdc2626,
      emissiveIntensity: 0.55,
      roughness: 0.35,
      metalness: 0.25,
    });
    this.disposableMaterials.push(wallMat, wallTopAccentMat, pocketMarkerMat);

    const segArc = (Math.PI * 2) / segments;
    const arcLen = outerR * segArc * 1.05;
    const wallBlockGeom = new THREE.BoxGeometry(
      STADIUM_CONFIG.wallThickness,
      STADIUM_CONFIG.wallHeight,
      arcLen,
    );
    const wallCapGeom = new THREE.BoxGeometry(
      STADIUM_CONFIG.wallThickness + 0.04,
      0.08,
      arcLen,
    );
    const pocketBarGeom = new THREE.BoxGeometry(0.18, 0.08, arcLen);
    this.disposableGeometries.push(wallBlockGeom, wallCapGeom, pocketBarGeom);

    const midR = (innerR + outerR) * 0.5;
    for (let i = 0; i < segments; i += 1) {
      const angle = ((i + 0.5) / segments) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      if (isAngleInOverPocket(angle)) {
        const bar = new THREE.Mesh(pocketBarGeom, pocketMarkerMat);
        bar.position.set(
          cos * (innerR + 0.08),
          rimY + 0.04,
          sin * (innerR + 0.08),
        );
        bar.rotation.y = -angle;
        this.stadiumGroup.add(bar);
        continue;
      }

      const block = new THREE.Mesh(wallBlockGeom, wallMat);
      block.position.set(
        cos * midR,
        rimY + STADIUM_CONFIG.wallHeight * 0.5,
        sin * midR,
      );
      block.rotation.y = -angle;
      block.castShadow = graphicsConfig.enableShadows;
      block.receiveShadow = graphicsConfig.enableShadows;
      this.stadiumGroup.add(block);

      const cap = new THREE.Mesh(wallCapGeom, wallTopAccentMat);
      cap.position.set(cos * midR, topY + 0.04, sin * midR);
      cap.rotation.y = -angle;
      this.stadiumGroup.add(cap);
    }
  }

  private buildBasePlatform(): void {
    const outerRimR = STADIUM_CONFIG.bowlRadius + STADIUM_CONFIG.wallThickness;
    const rimY = getStadiumHeight(STADIUM_CONFIG.bowlRadius);

    const skirtGeom = new THREE.CylinderGeometry(
      outerRimR,
      outerRimR + 0.45,
      rimY + 1.8,
      64,
      1,
      true,
    );
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.7,
      metalness: 0.3,
      side: THREE.DoubleSide,
    });
    const skirt = new THREE.Mesh(skirtGeom, skirtMat);
    skirt.position.y = (rimY - 1.8) * 0.5;
    this.stadiumGroup.add(skirt);

    const floorGeom = new THREE.CircleGeometry(outerRimR + 8, 48);
    floorGeom.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x070b14,
      roughness: 0.9,
      metalness: 0.1,
    });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.position.y = STADIUM_CONFIG.pocketFloorY - 0.1;
    floor.receiveShadow = graphicsConfig.enableShadows;
    this.stadiumGroup.add(floor);

    this.disposableGeometries.push(skirtGeom, floorGeom);
    this.disposableMaterials.push(skirtMat, floorMat);
  }
}
