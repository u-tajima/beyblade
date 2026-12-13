import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import {
  STADIUM_CONFIG,
  getStadiumHeight,
  isAngleInOverPocket,
} from '../physics/stadium';
import { graphicsConfig } from './graphicsConfig';

export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly stadiumGroup: THREE.Group;
  private readonly arenaGroup: THREE.Group;
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly envRenderTarget: THREE.WebGLRenderTarget;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x070c18);
    this.scene.fog = new THREE.FogExp2(0x070c18, 0.015);

    this.camera = new THREE.PerspectiveCamera(
      42,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.1,
      140,
    );

    this.renderer = new THREE.WebGLRenderer({
      antialias: graphicsConfig.antialias,
      powerPreference: 'high-performance',
    });
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      graphicsConfig.pixelRatioMax,
    );
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = graphicsConfig.enableShadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    container.appendChild(this.renderer.domElement);

    // 金属パーツの質感を引き出す軽量プロシージャル環境マップ（白飛び防止のため強度を抑制）
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.58;
    roomEnv.dispose();
    pmrem.dispose();

    this.setupLights();

    this.stadiumGroup = new THREE.Group();
    this.buildStadium();
    this.scene.add(this.stadiumGroup);

    this.arenaGroup = new THREE.Group();
    this.buildArenaBackdrop();
    this.scene.add(this.arenaGroup);

    if (graphicsConfig.enableBloom) {
      this.setupPostProcessing(window.innerWidth, window.innerHeight, pixelRatio);
    }
  }

  public resize(width: number, height: number): void {
    const safeHeight = Math.max(1, height);
    const pixelRatio = Math.min(
      window.devicePixelRatio || 1,
      graphicsConfig.pixelRatioMax,
    );
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, safeHeight);
    if (this.composer) {
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(width, safeHeight);
    }
  }

  public render(): void {
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  public dispose(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }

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

  private setupPostProcessing(
    width: number,
    height: number,
    pixelRatio: number,
  ): void {
    const composer = new EffectComposer(this.renderer);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(width, height);

    const renderPass = new RenderPass(this.scene, this.camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      graphicsConfig.bloomStrength,
      graphicsConfig.bloomRadius,
      graphicsConfig.bloomThreshold,
    );
    const outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    this.composer = composer;
    this.bloomPass = bloomPass;
    this.outputPass = outputPass;
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xcbd5e1, 0x0f172a, 0.55);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.45);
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

    const rimCyan = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rimCyan.position.set(-9, 9, -10);
    this.scene.add(rimCyan);

    const rimWarm = new THREE.DirectionalLight(0xff8c42, 0.42);
    rimWarm.position.set(10, 6, -8);
    this.scene.add(rimWarm);
  }

  private buildStadium(): void {
    this.buildBowlMesh();
    this.buildGuideRingsAndCrosshair();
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

    const colCenter = new THREE.Color(0x132036);
    const colMid = new THREE.Color(0x192a46);
    const colRail = new THREE.Color(0x0c3954);
    const colEdge = new THREE.Color(0x213554);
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
          tempColor.lerp(new THREE.Color(0x991b1b), 0.78);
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
      roughness: 0.36,
      metalness: 0.24,
    });

    const bowlMesh = new THREE.Mesh(geom, mat);
    bowlMesh.receiveShadow = graphicsConfig.enableShadows;
    this.stadiumGroup.add(bowlMesh);

    this.disposableGeometries.push(geom);
    this.disposableMaterials.push(mat);
  }

  /**
   * 動画2風のオレンジ十字レーザーライン＋シアン同心円リング＋加速レール歯車
   */
  private buildGuideRingsAndCrosshair(): void {
    const ringSpecs = [
      { radius: 1.45, color: 0xff6b35, opacity: 0.85, width: 0.065 },
      { radius: 3.1, color: 0x38bdf8, opacity: 0.42, width: 0.045 },
      {
        radius: STADIUM_CONFIG.railInnerRadius,
        color: 0x38bdf8,
        opacity: 0.88,
        width: 0.085,
      },
      {
        radius: STADIUM_CONFIG.railOuterRadius,
        color: 0x22d3ee,
        opacity: 0.85,
        width: 0.085,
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
        posAttr.setY(i, getStadiumHeight(vr) + 0.018);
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

    // すり鉢曲面に沿う十字オレンジレーザーライン（動画2準拠）
    const crossAngles = [0, Math.PI * 0.5];
    const lineMat = new THREE.MeshBasicMaterial({
      color: 0xff6b35,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
    });
    this.disposableMaterials.push(lineMat);

    const halfW = 0.032;
    const steps = 40;
    const maxR = STADIUM_CONFIG.railInnerRadius - 0.06;
    for (const angle of crossAngles) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const px = -sin * halfW;
      const pz = cos * halfW;
      const positions: number[] = [];
      const indices: number[] = [];

      for (let i = 0; i <= steps; i += 1) {
        const s = -maxR + (i / steps) * (maxR * 2);
        const cx = cos * s;
        const cz = sin * s;
        const y = getStadiumHeight(Math.abs(s)) + 0.016;
        positions.push(cx + px, y, cz + pz);
        positions.push(cx - px, y, cz - pz);
        if (i < steps) {
          const a = i * 2;
          indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geom.setIndex(indices);
      const mesh = new THREE.Mesh(geom, lineMat);
      this.stadiumGroup.add(mesh);
      this.disposableGeometries.push(geom);
    }

    // 加速レールギアティック
    const tickCount = 36;
    const tickGeom = new THREE.BoxGeometry(0.18, 0.03, 0.34);
    const tickMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
    });
    this.disposableGeometries.push(tickGeom);
    this.disposableMaterials.push(tickMat);

    const railMidR =
      (STADIUM_CONFIG.railInnerRadius + STADIUM_CONFIG.railOuterRadius) * 0.5;
    const railMidY = getStadiumHeight(railMidR) + 0.018;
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
      color: 0x2a384f,
      roughness: 0.32,
      metalness: 0.62,
    });
    const wallTopAccentMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 1.05,
      roughness: 0.28,
      metalness: 0.3,
    });
    const pocketMarkerMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0xdc2626,
      emissiveIntensity: 1.15,
      roughness: 0.3,
      metalness: 0.2,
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
      STADIUM_CONFIG.wallThickness + 0.05,
      0.09,
      arcLen,
    );
    const pocketBarGeom = new THREE.BoxGeometry(0.18, 0.09, arcLen);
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
          rimY + 0.045,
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
      cap.position.set(cos * midR, topY + 0.045, sin * midR);
      cap.rotation.y = -angle;
      this.stadiumGroup.add(cap);
    }
  }

  private buildBasePlatform(): void {
    const outerRimR = STADIUM_CONFIG.bowlRadius + STADIUM_CONFIG.wallThickness;
    const rimY = getStadiumHeight(STADIUM_CONFIG.bowlRadius);

    const skirtGeom = new THREE.CylinderGeometry(
      outerRimR,
      outerRimR + 0.55,
      rimY + 1.8,
      64,
      1,
      true,
    );
    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.65,
      metalness: 0.35,
      side: THREE.DoubleSide,
    });
    const skirt = new THREE.Mesh(skirtGeom, skirtMat);
    skirt.position.y = (rimY - 1.8) * 0.5;
    this.stadiumGroup.add(skirt);

    const floorGeom = new THREE.CircleGeometry(outerRimR + 18, 48);
    floorGeom.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x060a14,
      roughness: 0.88,
      metalness: 0.12,
    });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.position.y = STADIUM_CONFIG.pocketFloorY - 0.1;
    floor.receiveShadow = graphicsConfig.enableShadows;
    this.stadiumGroup.add(floor);

    this.disposableGeometries.push(skirtGeom, floorGeom);
    this.disposableMaterials.push(skirtMat, floorMat);
  }

  /**
   * 動画1・2風の近未来ベイブレード競技場アリーナ背景（ネオンリング・電光帯・スポットライト柱）
   */
  private buildArenaBackdrop(): void {
    // 競技場スタンド外周シェル
    const standGeom = new THREE.CylinderGeometry(24, 21, 16, 48, 1, true);
    const standMat = new THREE.MeshStandardMaterial({
      color: 0x0c1528,
      roughness: 0.85,
      metalness: 0.25,
      side: THREE.BackSide,
    });
    const stand = new THREE.Mesh(standGeom, standMat);
    stand.position.y = 5.5;
    this.arenaGroup.add(stand);

    // 競技場壁面の青白ネオンライン（2層）＋オレンジリボン帯
    const neonSpecs = [
      { radius: 20.6, y: 2.2, tube: 0.11, color: 0x38bdf8 },
      { radius: 22.0, y: 6.2, tube: 0.13, color: 0x0ea5e9 },
      { radius: 23.0, y: 9.8, tube: 0.09, color: 0xff8c42 },
    ];
    for (const s of neonSpecs) {
      const g = new THREE.TorusGeometry(s.radius, s.tube, 8, 64);
      g.rotateX(Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({
        color: s.color,
        transparent: true,
        opacity: 0.62,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.position.y = s.y;
      this.arenaGroup.add(mesh);
      this.disposableGeometries.push(g);
      this.disposableMaterials.push(m);
    }

    // 競技場上空のスポットライト柱（4本・薄く透けるシアン＆ホワイト光柱）
    const beamGeom = new THREE.CylinderGeometry(0.45, 2.2, 16, 16, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.08,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const lightAngles = [
      Math.PI * 0.25,
      Math.PI * 0.75,
      -Math.PI * 0.25,
      -Math.PI * 0.75,
    ];
    for (const a of lightAngles) {
      const beam = new THREE.Mesh(beamGeom, beamMat);
      beam.position.set(Math.cos(a) * 14, 7.5, Math.sin(a) * 14);
      beam.lookAt(0, 0.5, 0);
      beam.rotateX(Math.PI / 2);
      this.arenaGroup.add(beam);
    }

    this.disposableGeometries.push(standGeom, beamGeom);
    this.disposableMaterials.push(standMat, beamMat);
  }
}
