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
import type { Vec3 } from '../physics/types';
import { graphicsConfig } from './graphicsConfig';

function createScoreboardTexture(
  accentHex: string,
  subHex: string,
  codeText: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#081224';
    ctx.fillRect(0, 0, 256, 64);

    // サイバー背景グリッド
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
    ctx.lineWidth = 1;
    for (let x = 0; x <= 256; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, 64);
      ctx.stroke();
    }
    for (let y = 0; y <= 64; y += 16) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(256, y);
      ctx.stroke();
    }

    // 上下アクセントバー
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 0, 256, 5);
    ctx.fillStyle = subHex;
    ctx.fillRect(0, 59, 256, 5);

    // 斜め装飾ストライプ（左端・右端）
    ctx.fillStyle = accentHex;
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(10 + i * 12, 14);
      ctx.lineTo(18 + i * 12, 14);
      ctx.lineTo(12 + i * 12, 50);
      ctx.lineTo(4 + i * 12, 50);
      ctx.closePath();
      ctx.fill();
    }

    // 中央の競技場デジタルロゴ
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 22px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(codeText, 142, 33);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface WallSegmentRef {
  block: THREE.Mesh;
  cap: THREE.Mesh;
  shroud: THREE.Mesh;
  x: number;
  z: number;
  isOccluded: boolean;
}

export class SceneManager {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private readonly stadiumGroup: THREE.Group;
  private readonly arenaGroup: THREE.Group;
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];
  private readonly disposableTextures: THREE.Texture[] = [];
  private readonly envRenderTarget: THREE.WebGLRenderTarget;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly hitPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.45);
  private readonly hitOut = new THREE.Vector3();

  private railPulseMaterials: THREE.MeshBasicMaterial[] = [];
  private wallSegments: WallSegmentRef[] = [];
  private wallNormalMat: THREE.MeshStandardMaterial | null = null;
  private wallCapNormalMat: THREE.MeshStandardMaterial | null = null;
  private wallShroudNormalMat: THREE.MeshStandardMaterial | null = null;
  private wallOccludedMat: THREE.MeshStandardMaterial | null = null;
  private wallCapOccludedMat: THREE.MeshStandardMaterial | null = null;
  private skirtMat: THREE.MeshStandardMaterial | null = null;
  private crowdPoints: THREE.Points | null = null;
  private ambientDust: THREE.Points | null = null;
  private arenaTime = 0;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private outputPass: OutputPass | null = null;

  constructor(container: HTMLElement) {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060b16);
    this.scene.fog = new THREE.FogExp2(0x060b16, 0.013);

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
    this.buildArenaDeckAndStand();
    this.scene.add(this.arenaGroup);

    if (graphicsConfig.enableBloom) {
      this.setupPostProcessing(window.innerWidth, window.innerHeight, pixelRatio);
    }
  }

  /**
   * 画面座標（指の位置）からすり鉢スタジアム上のワールド座標を算出する
   */
  public screenToStadiumPoint(clientX: number, clientY: number): Vec3 {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.ndc.set(
      ((clientX - rect.left) / w) * 2 - 1,
      -((clientY - rect.top) / h) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hit = this.raycaster.ray.intersectPlane(this.hitPlane, this.hitOut);
    let x = hit ? this.hitOut.x : 0;
    let z = hit ? this.hitOut.z : 2.6;

    // スタジアム内の安全なドロップ範囲にクランプ
    const maxR = STADIUM_CONFIG.bowlRadius - 1.5;
    const r = Math.hypot(x, z);
    if (r > maxR && r > 1e-4) {
      x = (x / r) * maxR;
      z = (z / r) * maxR;
    } else if (r < 0.85) {
      const a = r > 1e-4 ? Math.atan2(z, x) : Math.PI * 0.5;
      x = Math.cos(a) * 0.85;
      z = Math.sin(a) * 0.85;
    }

    const finalR = Math.hypot(x, z);
    return { x, y: getStadiumHeight(finalR), z };
  }

  /**
   * 競技場の空間パーティクル・観客ペンライト・加速レール脈動を更新
   */
  public updateArena(dt: number, accelRailActive: boolean): void {
    this.arenaTime += dt;

    if (this.crowdPoints) {
      this.crowdPoints.rotation.y = Math.sin(this.arenaTime * 0.25) * 0.015;
    }

    if (this.ambientDust) {
      this.ambientDust.rotation.y += dt * 0.06;
      this.ambientDust.position.y = Math.sin(this.arenaTime * 0.7) * 0.18;
    }

    const targetOpacity = accelRailActive
      ? 0.95
      : 0.62 + Math.sin(this.arenaTime * 2.8) * 0.1;
    for (const mat of this.railPulseMaterials) {
      mat.opacity += (targetOpacity - mat.opacity) * Math.min(1, dt * 10);
    }
  }

  /**
   * ローアングル撮影時にカメラと注視点の間に入り込む手前側の外周壁・スカートを
   * クリア透過へ切り替え、ベイへの視線が壁に遮られないようにする
   */
  public updateWallOcclusion(
    cameraPos: Readonly<THREE.Vector3>,
    targetPos: Readonly<THREE.Vector3>,
    enabled = true,
  ): void {
    if (
      !this.wallNormalMat ||
      !this.wallCapNormalMat ||
      !this.wallShroudNormalMat ||
      !this.wallOccludedMat ||
      !this.wallCapOccludedMat
    ) {
      return;
    }

    const lowAngle = enabled && cameraPos.y < 7.4;
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    const abX = targetPos.x - camX;
    const abZ = targetPos.z - camZ;
    const abLenSq = Math.max(1e-4, abX * abX + abZ * abZ);

    for (const seg of this.wallSegments) {
      let shouldOcclude = false;
      if (lowAngle) {
        const apX = seg.x - camX;
        const apZ = seg.z - camZ;
        const distCamSq = apX * apX + apZ * apZ;
        // 1) カメラ近傍の壁は即クリア透過（引きローアングルでも手前が塞がらない）
        if (distCamSq < 4.2 * 4.2) {
          shouldOcclude = true;
        } else {
          // 2) カメラ〜注視点の水平視線コリドー内に入る手前側の壁を広くクリア透過
          const t = (apX * abX + apZ * abZ) / abLenSq;
          if (t > -0.2 && t < 0.96) {
            const projX = camX + abX * t;
            const projZ = camZ + abZ * t;
            const perpSq =
              (seg.x - projX) * (seg.x - projX) +
              (seg.z - projZ) * (seg.z - projZ);
            if (perpSq < 4.0 * 4.0) {
              shouldOcclude = true;
            }
          }
        }
      }

      if (shouldOcclude !== seg.isOccluded) {
        seg.isOccluded = shouldOcclude;
        seg.block.material = shouldOcclude
          ? this.wallOccludedMat
          : this.wallNormalMat;
        seg.cap.material = shouldOcclude
          ? this.wallCapOccludedMat
          : this.wallCapNormalMat;
        seg.shroud.material = shouldOcclude
          ? this.wallOccludedMat
          : this.wallShroudNormalMat;
        seg.block.castShadow = !shouldOcclude && graphicsConfig.enableShadows;
      }
    }

    // ローアングル時は外周スカートも広くクリア透過にして視界を完全開放
    if (this.skirtMat) {
      const fadeSkirt = lowAngle && cameraPos.y < 6.0;
      const targetSkirtOpacity = fadeSkirt ? 0.08 : 1.0;
      if (Math.abs(this.skirtMat.opacity - targetSkirtOpacity) > 0.01) {
        this.skirtMat.opacity = targetSkirtOpacity;
        this.skirtMat.depthWrite = !fadeSkirt;
      }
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

    for (const tex of this.disposableTextures) tex.dispose();
    this.disposableTextures.length = 0;

    for (const geom of this.disposableGeometries) geom.dispose();
    this.disposableGeometries.length = 0;

    for (const mat of this.disposableMaterials) mat.dispose();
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

        if (r < STADIUM_CONFIG.centerRadius) {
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

  private buildGuideRingsAndCrosshair(): void {
    const ringSpecs = [
      {
        radius: STADIUM_CONFIG.centerRadius,
        color: 0xff6b35,
        opacity: 0.85,
        width: 0.075,
        pulse: false,
      },
      { radius: 3.25, color: 0x38bdf8, opacity: 0.36, width: 0.045, pulse: false },
      {
        radius: STADIUM_CONFIG.railInnerRadius,
        color: 0x38bdf8,
        opacity: 0.78,
        width: 0.095,
        pulse: true,
      },
      {
        radius: STADIUM_CONFIG.railOuterRadius,
        color: 0x22d3ee,
        opacity: 0.78,
        width: 0.095,
        pulse: true,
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

      if (spec.pulse) {
        this.railPulseMaterials.push(mat);
      }

      const mesh = new THREE.Mesh(geom, mat);
      this.stadiumGroup.add(mesh);
      this.disposableGeometries.push(geom);
      this.disposableMaterials.push(mat);
    }

    // 十字オレンジレーザーライン
    const crossAngles = [0, Math.PI * 0.5];
    const lineMat = new THREE.MeshBasicMaterial({
      color: 0xff6b35,
      transparent: true,
      opacity: 0.68,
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

    // X-LINE 立体エクストリームギヤトラック（72歯の精密ギヤレール）
    const tickCount = 72;
    const tickGeom = new THREE.BoxGeometry(0.22, 0.06, 0.14);
    const tickMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
    });
    this.railPulseMaterials.push(tickMat);
    this.disposableGeometries.push(tickGeom);
    this.disposableMaterials.push(tickMat);

    const railMidR = STADIUM_CONFIG.xLineTrackRadius;
    const railMidY = getStadiumHeight(railMidR) + 0.032;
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
    const wallShroudNormalMat = new THREE.MeshStandardMaterial({
      color: 0x7dd3fc,
      emissive: 0x0284c7,
      emissiveIntensity: 0.35,
      roughness: 0.16,
      metalness: 0.25,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const wallOccludedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      roughness: 0.22,
      metalness: 0.25,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
    });
    const wallCapOccludedMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.5,
      roughness: 0.28,
      metalness: 0.2,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
    });
    const pocketMarkerMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0xdc2626,
      emissiveIntensity: 1.05,
      roughness: 0.3,
      metalness: 0.3,
    });
    const pocketBayMat = new THREE.MeshStandardMaterial({
      color: 0x162238,
      roughness: 0.42,
      metalness: 0.55,
    });
    this.wallNormalMat = wallMat;
    this.wallCapNormalMat = wallTopAccentMat;
    this.wallShroudNormalMat = wallShroudNormalMat;
    this.wallOccludedMat = wallOccludedMat;
    this.wallCapOccludedMat = wallCapOccludedMat;
    this.disposableMaterials.push(
      wallMat,
      wallTopAccentMat,
      wallShroudNormalMat,
      wallOccludedMat,
      wallCapOccludedMat,
      pocketMarkerMat,
      pocketBayMat,
    );

    const segArc = (Math.PI * 2) / segments;
    const arcLen = outerR * segArc * 1.05;
    const wallBlockGeom = new THREE.BoxGeometry(
      STADIUM_CONFIG.wallThickness,
      STADIUM_CONFIG.wallHeight,
      arcLen,
    );
    const wallCapGeom = new THREE.BoxGeometry(
      STADIUM_CONFIG.wallThickness + 0.06,
      0.09,
      arcLen,
    );
    // 内向き返しシュラウド（飛び出しを跳ね返すクリアアッパーガード）
    const wallShroudGeom = new THREE.BoxGeometry(0.42, 0.07, arcLen);
    // オーバーポケット入り口の傾斜オーバーリップ段差（高さ STADIUM_CONFIG.pocketLipHeight と一致）
    const pocketLipGeom = new THREE.BoxGeometry(
      0.24,
      STADIUM_CONFIG.pocketLipHeight,
      arcLen,
    );
    this.disposableGeometries.push(
      wallBlockGeom,
      wallCapGeom,
      wallShroudGeom,
      pocketLipGeom,
    );

    const midR = (innerR + outerR) * 0.5;
    for (let i = 0; i < segments; i += 1) {
      const angle = ((i + 0.5) / segments) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      if (isAngleInOverPocket(angle)) {
        const lip = new THREE.Mesh(pocketLipGeom, pocketMarkerMat);
        lip.position.set(
          cos * (innerR + 0.08),
          rimY + STADIUM_CONFIG.pocketLipHeight * 0.5,
          sin * (innerR + 0.08),
        );
        lip.rotation.y = -angle;
        lip.rotation.z = 0.24;
        this.stadiumGroup.add(lip);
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

      const shroud = new THREE.Mesh(wallShroudGeom, wallShroudNormalMat);
      shroud.position.set(
        cos * (innerR - 0.14),
        topY + 0.03,
        sin * (innerR - 0.14),
      );
      shroud.rotation.y = -angle;
      shroud.rotation.z = 0.18;
      this.stadiumGroup.add(shroud);

      this.wallSegments.push({
        block,
        cap,
        shroud,
        x: cos * midR,
        z: sin * midR,
        isOccluded: false,
      });
    }

    // 2箇所のオーバーポケット外側に専用キャッチベイ（凹んだ落とし穴ボックス＋外周フェンス）を造形
    const bayFloorGeom = new THREE.BoxGeometry(1.55, 0.12, 2.25);
    const bayBackGeom = new THREE.BoxGeometry(0.18, 1.8, 2.35);
    const baySideGeom = new THREE.BoxGeometry(1.55, 1.6, 0.16);
    const bayStripeGeom = new THREE.BoxGeometry(1.3, 0.04, 1.9);
    this.disposableGeometries.push(
      bayFloorGeom,
      bayBackGeom,
      baySideGeom,
      bayStripeGeom,
    );

    for (const pocket of STADIUM_CONFIG.pockets) {
      const pocketGroup = new THREE.Group();
      pocketGroup.rotation.y = -pocket.centerAngle;

      const bayR = outerR + 0.68;
      const bayFloorY = STADIUM_CONFIG.pocketFloorY + 0.35;

      const bayFloor = new THREE.Mesh(bayFloorGeom, pocketBayMat);
      bayFloor.position.set(bayR, bayFloorY, 0);
      pocketGroup.add(bayFloor);

      const bayStripe = new THREE.Mesh(bayStripeGeom, pocketMarkerMat);
      bayStripe.position.set(bayR, bayFloorY + 0.08, 0);
      pocketGroup.add(bayStripe);

      const bayBack = new THREE.Mesh(bayBackGeom, wallMat);
      bayBack.position.set(bayR + 0.72, bayFloorY + 0.9, 0);
      pocketGroup.add(bayBack);

      for (const s of [-1, 1] as const) {
        const baySide = new THREE.Mesh(baySideGeom, wallMat);
        baySide.position.set(bayR, bayFloorY + 0.8, s * 1.12);
        pocketGroup.add(baySide);
      }

      this.stadiumGroup.add(pocketGroup);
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
      transparent: true,
      opacity: 1.0,
    });
    this.skirtMat = skirtMat;
    const skirt = new THREE.Mesh(skirtGeom, skirtMat);
    skirt.position.y = (rimY - 1.8) * 0.5;
    this.stadiumGroup.add(skirt);

    const floorGeom = new THREE.CircleGeometry(outerRimR + 22, 48);
    floorGeom.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x070d1b,
      roughness: 0.85,
      metalness: 0.18,
    });
    const floor = new THREE.Mesh(floorGeom, floorMat);
    floor.position.y = STADIUM_CONFIG.pocketFloorY - 0.1;
    floor.receiveShadow = graphicsConfig.enableShadows;
    this.stadiumGroup.add(floor);

    this.disposableGeometries.push(skirtGeom, floorGeom);
    this.disposableMaterials.push(skirtMat, floorMat);
  }

  /**
   * 動画2級の近未来ベイブレード競技場アリーナ：
   * 俯瞰カメラの上下左右にしっかり映るメカニカルデッキ・電光ビジョンボード・観客ペンライト・スポットライト塔・空間パーティクル
   */
  private buildArenaDeckAndStand(): void {
    const deckY = STADIUM_CONFIG.pocketFloorY + 0.25;

    // 1. スタジアム周囲のメカニカル競技場デッキ（半径 7.2 〜 14.5）
    const deckGeom = new THREE.RingGeometry(7.2, 14.5, 64);
    deckGeom.rotateX(-Math.PI / 2);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0x0c162b,
      roughness: 0.58,
      metalness: 0.42,
    });
    const deckMesh = new THREE.Mesh(deckGeom, deckMat);
    deckMesh.position.y = deckY;
    deckMesh.receiveShadow = graphicsConfig.enableShadows;
    this.arenaGroup.add(deckMesh);

    // 放射状デッキリブ＆外周シアンガイドリング（俯瞰で画面上下が格好良く埋まる！）
    const spokeGeom = new THREE.BoxGeometry(6.8, 0.08, 0.16);
    const spokeMat = new THREE.MeshStandardMaterial({
      color: 0x1e2f4d,
      roughness: 0.45,
      metalness: 0.55,
    });
    for (let i = 0; i < 16; i += 1) {
      const a = (i / 16) * Math.PI * 2;
      const spoke = new THREE.Mesh(spokeGeom, spokeMat);
      spoke.position.set(Math.cos(a) * 10.6, deckY + 0.04, Math.sin(a) * 10.6);
      spoke.rotation.y = -a;
      this.arenaGroup.add(spoke);
    }

    const deckRingSpecs = [
      { r: 7.45, w: 0.12, c: 0x38bdf8, op: 0.55 },
      { r: 9.8, w: 0.08, c: 0x0ea5e9, op: 0.35 },
      { r: 12.2, w: 0.14, c: 0x38bdf8, op: 0.65 },
    ];
    for (const s of deckRingSpecs) {
      const rg = new THREE.RingGeometry(s.r - s.w * 0.5, s.r + s.w * 0.5, 72);
      rg.rotateX(-Math.PI / 2);
      const rm = new THREE.MeshBasicMaterial({
        color: s.c,
        transparent: true,
        opacity: s.op,
        side: THREE.DoubleSide,
      });
      const rMesh = new THREE.Mesh(rg, rm);
      rMesh.position.y = deckY + 0.06;
      this.arenaGroup.add(rMesh);
      this.disposableGeometries.push(rg);
      this.disposableMaterials.push(rm);
    }

    // 4コーナーのランチャーアンカーパッド（シアン＆オレンジ発光アクセント）
    const padGeom = new THREE.BoxGeometry(2.2, 0.16, 1.15);
    const padBlueMat = new THREE.MeshStandardMaterial({
      color: 0x1e3a5f,
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.65,
    });
    const padOrgMat = new THREE.MeshStandardMaterial({
      color: 0x432010,
      emissive: 0xea580c,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.65,
    });
    for (let i = 0; i < 4; i += 1) {
      const a = i * (Math.PI * 0.5) + Math.PI * 0.25;
      const pad = new THREE.Mesh(padGeom, i % 2 === 0 ? padBlueMat : padOrgMat);
      pad.position.set(Math.cos(a) * 8.6, deckY + 0.08, Math.sin(a) * 8.6);
      pad.rotation.y = -a + Math.PI * 0.5;
      this.arenaGroup.add(pad);
    }

    // 2. 斜め立ち上がりの競技場観客スタンド壁（俯瞰画面の上端に映り込む配置）
    const standGeom = new THREE.CylinderGeometry(18.5, 12.8, 10.5, 48, 1, true);
    const standMat = new THREE.MeshStandardMaterial({
      color: 0x0b1528,
      roughness: 0.8,
      metalness: 0.28,
      side: THREE.BackSide,
    });
    const standMesh = new THREE.Mesh(standGeom, standMat);
    standMesh.position.y = deckY + 5.1;
    this.arenaGroup.add(standMesh);

    // 観客スタンドの青白＆オレンジ多層ネオンリング
    const neonSpecs = [
      { radius: 13.4, y: deckY + 1.1, tube: 0.09, color: 0x38bdf8, op: 0.72 },
      { radius: 15.2, y: deckY + 3.8, tube: 0.11, color: 0x0ea5e9, op: 0.68 },
      { radius: 17.0, y: deckY + 6.8, tube: 0.1, color: 0xff8c42, op: 0.62 },
    ];
    for (const s of neonSpecs) {
      const g = new THREE.TorusGeometry(s.radius, s.tube, 8, 64);
      g.rotateX(Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({
        color: s.color,
        transparent: true,
        opacity: s.op,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.position.y = s.y;
      this.arenaGroup.add(mesh);
      this.disposableGeometries.push(g);
      this.disposableMaterials.push(m);
    }

    // 3. 動画2風の大型カラー電光ビジョンボード（上部スタンド全周8枚）
    const boardConfigs = [
      { accent: '#38bdf8', sub: '#0284c7', text: 'ARENA X-01' },
      { accent: '#f59e0b', sub: '#ea580c', text: 'EXTREME ZONE' },
      { accent: '#f472b6', sub: '#db2777', text: 'GRAND FINALS' },
      { accent: '#22d3ee', sub: '#0891b2', text: 'BEY STADIUM' },
    ];
    const boardGeom = new THREE.PlaneGeometry(5.2, 1.3);
    this.disposableGeometries.push(boardGeom);

    for (let i = 0; i < 8; i += 1) {
      const cfg = boardConfigs[i % boardConfigs.length];
      const tex = createScoreboardTexture(cfg.accent, cfg.sub, cfg.text);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0.88,
      });
      this.disposableTextures.push(tex);
      this.disposableMaterials.push(mat);

      const angle = (i / 8) * Math.PI * 2;
      const board = new THREE.Mesh(boardGeom, mat);
      const br = 13.6;
      board.position.set(Math.cos(angle) * br, deckY + 3.1, Math.sin(angle) * br);
      // 俯瞰カメラからも正面デザインが見えるようやや上向きにチルト
      board.lookAt(0, deckY + 11.5, 0);
      this.arenaGroup.add(board);
    }

    // 4. 満員の観客ペンライト点群（420粒・1ドローコール超軽量！）
    const crowdCount = 420;
    const crowdPos = new Float32Array(crowdCount * 3);
    const crowdCol = new Float32Array(crowdCount * 3);
    const palette = [
      new THREE.Color(0x38bdf8),
      new THREE.Color(0xfbbf24),
      new THREE.Color(0xf472b6),
      new THREE.Color(0xe2e8f0),
      new THREE.Color(0xfb7185),
    ];
    for (let i = 0; i < crowdCount; i += 1) {
      const tier = Math.floor(Math.random() * 5);
      const r = 13.4 + tier * 0.95 + (Math.random() - 0.5) * 0.4;
      const y = deckY + 1.4 + tier * 1.15 + (Math.random() - 0.5) * 0.3;
      const a = Math.random() * Math.PI * 2;
      crowdPos[i * 3] = Math.cos(a) * r;
      crowdPos[i * 3 + 1] = y;
      crowdPos[i * 3 + 2] = Math.sin(a) * r;

      const c = palette[i % palette.length];
      const dim = 0.55 + Math.random() * 0.45;
      crowdCol[i * 3] = c.r * dim;
      crowdCol[i * 3 + 1] = c.g * dim;
      crowdCol[i * 3 + 2] = c.b * dim;
    }
    const crowdGeom = new THREE.BufferGeometry();
    crowdGeom.setAttribute('position', new THREE.BufferAttribute(crowdPos, 3));
    crowdGeom.setAttribute('color', new THREE.BufferAttribute(crowdCol, 3));
    const crowdMat = new THREE.PointsMaterial({
      size: 0.24,
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
      sizeAttenuation: true,
    });
    this.crowdPoints = new THREE.Points(crowdGeom, crowdMat);
    this.arenaGroup.add(this.crowdPoints);

    // 5. 4コーナーのスポットライト塔＆斜め光のカーテン
    const pillarGeom = new THREE.CylinderGeometry(0.18, 0.28, 8.5, 8);
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.45,
      metalness: 0.7,
    });
    const headGeom = new THREE.BoxGeometry(0.95, 0.32, 0.45);
    const headMat = new THREE.MeshBasicMaterial({ color: 0xbae6fd });
    const beamGeom = new THREE.CylinderGeometry(0.35, 2.0, 14, 16, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const towerAngles = [
      Math.PI * 0.28,
      Math.PI * 0.72,
      -Math.PI * 0.28,
      -Math.PI * 0.72,
    ];
    for (const a of towerAngles) {
      const tx = Math.cos(a) * 11.4;
      const tz = Math.sin(a) * 11.4;
      const pillar = new THREE.Mesh(pillarGeom, pillarMat);
      pillar.position.set(tx, deckY + 4.2, tz);
      this.arenaGroup.add(pillar);

      const head = new THREE.Mesh(headGeom, headMat);
      head.position.set(tx, deckY + 8.3, tz);
      head.lookAt(0, 0.5, 0);
      this.arenaGroup.add(head);

      const beam = new THREE.Mesh(beamGeom, beamMat);
      beam.position.set(tx * 0.62, deckY + 4.6, tz * 0.62);
      beam.lookAt(0, 0.3, 0);
      beam.rotateX(Math.PI / 2);
      this.arenaGroup.add(beam);
    }

    // 6. スタジアム上空を漂う微細な光の塵パーティクル（奥行き・臨場感）
    const dustCount = 70;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const r = 1.2 + Math.random() * 10.5;
      dustPos[i * 3] = Math.cos(a) * r;
      dustPos[i * 3 + 1] = 0.6 + Math.random() * 5.2;
      dustPos[i * 3 + 2] = Math.sin(a) * r;
    }
    const dustGeom = new THREE.BufferGeometry();
    dustGeom.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 0.12,
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ambientDust = new THREE.Points(dustGeom, dustMat);
    this.arenaGroup.add(this.ambientDust);

    this.disposableGeometries.push(
      deckGeom,
      spokeGeom,
      padGeom,
      standGeom,
      crowdGeom,
      pillarGeom,
      headGeom,
      beamGeom,
      dustGeom,
    );
    this.disposableMaterials.push(
      deckMat,
      spokeMat,
      padBlueMat,
      padOrgMat,
      standMat,
      crowdMat,
      pillarMat,
      headMat,
      beamMat,
      dustMat,
    );
  }
}
