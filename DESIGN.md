# 3Dベイブレード風バトル スマホゲーム 設計書

Antigravity と MCP だけで開発を進めるための設計書です。
まずは Phase 0（環境構築と MCP の疎通確認）をクリアしてから、段階的に実装を進めます。

---

## 1. プロジェクト概要・技術スタック
- **コンセプト**：3D物理演算による「見守る楽しさ」と、衝突時のスローモーション＆任意発動ギミックによる「アニメ的な派手さ」を両立したコマ対戦ゲーム。
- **フロントエンド / 3D**：Vite + TypeScript + Three.js（`UnrealBloomPass` 等のポストプロセス含む）
- **物理演算**：自作 TypeScript 物理エンジン（2層構造：マクロ移動物理 ＋ ミクロ衝突物理）
- **3Dアセット**：Blender MCP 経由でプロシージャル生成（GLB 出力 ＋ 極座標プロファイル JSON 抽出）
- **デバッグ・検証**：Antigravity 標準ブラウザ検証ツール / Chrome DevTools（ブラウザ自動操作・スクリーンショット確認・コンソール監視）

---

## 2. Phase 0：環境構築・MCP疎通確認
実装に入る前に、ローカル環境と Antigravity の MCP 連携が正しく動くかを確認します。

### 2.1 前提ツールの確認（Windows 11）
ターミナルで以下が通ることを確認します。
- **Node.js (v20以上)**：`node -v` / `npm -v`
- **Python / uv（Blender MCP用）**：`uvx --version`（未導入なら `pip install uv` または公式インストーラ）
- **Blender（v4.x〜5.x）**：インストール済みであり、Blender 側に `blender-mcp` アドオンを導入してサーバー待機（Start MCP Server）状態にできること。

### 2.2 Antigravity 用 MCP 設定
グローバル設定（`~/.gemini/config/mcp_config.json`）またはプロジェクト設定に MCP サーバーを定義します。

```json
{
  "mcpServers": {
    "blender": {
      "command": "uvx",
      "args": ["mcp-for-blender"],
      "timeoutSeconds": 300
    },
    "context7": {
      "command": "npx",
      "args": ["-y", "@upstash/context7-mcp@latest"]
    }
  }
}
```

### 2.3 疎通確認テスト（Antigravity への初回プロンプト）
設定後、以下の3点を確認してから本開発に入ります。
- **Vite 環境確認**：`npm create vite@latest . -- --template vanilla-ts` と `three` / `@types/three` のインストール。
- **Blender MCP 疎通**：Blender 上にテスト用のモデルを生成し、`public/models/test_top.glb` へ書き出せるか。
- **ブラウザ検証疎通**：`npm run dev` を起動し、`390x844` で開いてスクリーンショット取得＆コンソールエラー 0 件を確認できるか。

---

## 3. ディレクトリ構成
責務が混在しないよう、物理・描画・データを明確に分離します。

```text
├── AGENTS.md                  # Antigravity向け実装ルール
├── DESIGN.md                  # 本設計書
├── public/
│   └── models/                # Blender MCPから書き出したGLBファイル
├── src/
│   ├── main.ts                # エントリーポイント・メインループ
│   ├── data/
│   │   ├── parts_top.json     # 上段パーツ（極座標プロファイル含む）
│   │   ├── parts_mid.json     # 中段パーツ（高さ・衝突ギミック）
│   │   └── parts_bottom.json  # 下段パーツ（軸先・軌道ギミック）
│   ├── physics/
│   │   ├── types.ts           # 状態・パーツの型定義
│   │   ├── macroEngine.ts     # 俯瞰シーン（すり鉢・遠心力・傾き）
│   │   ├── microEngine.ts     # 衝突シーン（極座標接触・高低差判定）
│   │   └── gimmickSystem.ts   # アクティブ／パッシブギミック処理
│   ├── render/
│   │   ├── graphicsConfig.ts  # 画質プリセット・スマホ軽量化設定
│   │   ├── sceneManager.ts    # Three.jsシーン・ライト・ポストプロセス
│   │   ├── cameraDirector.ts  # 俯瞰⇔衝突ズーム・シェイク・スロー演出
│   │   ├── beyRenderer.ts     # 3層パーツの合体表示・回転・傾き反映
│   │   └── vfxManager.ts      # トレイル（軌跡）・火花・衝撃波
│   └── ui/
│       ├── hud.ts             # スタミナ・バーストゲージ・ギミックボタン
│       └── customize.ts       # 上中下段のパーツ選択画面
└── tools/
    └── extract_profile.py     # Blender上で上段メッシュから極座標JSONを抽出するスクリプト
```

---

## 4. 3層パーツのデータ構造設計
上段・中段・下段のパーツを組み合わせることで、コマの物理挙動が決定します。

```ts
// src/physics/types.ts

export interface TopPart {
  id: string;
  name: string;
  modelPath: string;
  mass: number;               // 質量
  inertia: number;            // 慣性モーメント（回転の維持しやすさ）
  /** 360度をN分割（例: 72分割=5度刻み）した外周形状プロファイル */
  profile: {
    radius: number[];         // 各角度での外周半径
    slopeAngle: number[];     // 刃の傾斜角（+: アッパー / -: スマッシュ / 0: フラット）
  };
}

export interface MidPart {
  id: string;
  name: string;
  modelPath: string;
  heightOffset: number;       // 重心および上段の高さ（低: 0.8 / 中: 1.0 / 高: 1.2）
  burstResistance: number;    // バースト耐性（最大ゲージ量）
  gimmickId: 'none' | 'free_ring' | 'recoil_spring' | 'wing_deploy';
}

export interface BottomPart {
  id: string;
  name: string;
  modelPath: string;
  friction: number;           // 床との摩擦係数（高いほど暴れる・加速する）
  recovery: number;           // 傾きからの復元力
  staminaDrain: number;       // 回転数の減衰係数
  gimmickId: 'none' | 'mode_change' | 'anchor_lock' | 'bearing_guard';
}
```

---

## 5. 2層物理エンジン設計
固定タイムステップ（`dt = 1 / 120` 秒）で演算し、スローモーション時は入力時間に乗算する `timeScale` のみを変化させます。

### 5.1 俯瞰シーン（`macroEngine.ts`）
- **スタジアム形状**：中心を原点とするすり鉢関数 $y = k \cdot r^2$（描画用の3Dスタジアムもこの数式から生成して完全一致させる）。
- **移動と力**：
  - すり鉢の傾斜による中心向きの重力成分
  - 回転（角速度 $\omega$）＋軸先摩擦（`BottomPart.friction`）による接線方向の推進力
  - 外周付近の「加速レール（エクストリームゾーン）」に乗った際の強制ブーストベクトル
- **姿勢（傾き）**：
  - 回転数 $\omega$ が高いほど垂直を維持（ジャイロ効果）。
  - 減速や被弾で傾き角 $\theta$ が増大し、一定以上で地面に擦れて火花＆急減速。

### 5.2 衝突シーン（`microEngine.ts`）
- **移行トリガー**：2体の中心間距離が $(R_1 + R_2) \times 1.15$ 以下、かつ相対速度が閾値以上。
- **カメラ＆時間制御**：`timeScale` を `0.15` に落とし、2体の中間点へ斜め下から寄るカメラへ切り替え。
- **接触演算（極座標＋高低差）**：
  - 衝突点における両者の回転角度から `TopPart.profile` を参照し、刃の突起量と傾斜角を取得。
  - `MidPart.heightOffset` の差を判定：
    - **高低差なし**：刃同士の正面衝突（反発力・火花 MAX）。
    - **低い側 → 高い側**：中段への潜り込み判定（傾きダメージ＆バーストゲージ蓄積大）。
    - **高い側 → 低い側**：上からのスマッシュ判定（相手のスタミナを直接削る）。
  - 刃の噛み合いが大きい場合は反発係数を `1.0` 超えにし、ヒットストップ（3〜5フレーム停止）後に吹き飛ばしベクトルを `macroEngine` へ書き戻す。

### 5.3 決着条件
- **スピンフィニッシュ**：角速度 $\omega \le 0$（または傾きが限界を超えて接地停止）
- **オーバーフィニッシュ**：スタジアム外周半径を超過
- **バーストフィニッシュ**：`burstDamage >= MidPart.burstResistance` でパーツが3層に分離して飛散

---

## 6. プレイヤー介入（ギミック仕様）
試合中は基本観戦とし、「中段スキル」「下段スキル」の2ボタン（各1試合1〜2回限定）で任意のタイミングに介入します。

| 部位 | ギミック名 | 発動タイミング | 物理パラメータへの効果 |
|---|---|---|---|
| 中段 | リコイル・スプリング | 衝突スロー中（ジャスト入力） | 相手の衝撃ベクトルを反転・増幅して跳ね返す |
| 中段 | ウイング展開 | 任意（数秒間） | `profile.radius` を一時拡大しリーチ増（スタミナ消費増） |
| 下段 | 軸先モードチェンジ | 任意（トグル） | 低摩擦（中央待機）⇔ 高摩擦（外周高速アタック）を切替 |
| 下段 | アンカーロック | 吹き飛び中（数秒間） | 質量と摩擦を一時的に爆増させ、場外ギリギリで踏みとどまる |

---

## 7. 開発ロードマップ（段階的実装順）
物理と描画が破綻しないよう、以下の5段階で進めます。

1. **Step 1：環境構築＆疎通確認（完了）**
   Vite + Three.js 立ち上げ、Blender MCP・標準ブラウザ検証ツールの動作確認。
2. **Step 2：マクロ物理プロトタイプ**
   すり鉢スタジアムと仮の円盤2体で、シュート角度による軌道変化・傾き・場外判定までを実装。
3. **Step 3：ミクロ衝突＆スロー演出**
   極座標プロファイルによる跳ね返りの違い、高低差判定、衝突時のスローモーション＆カメラ寄り・ヒットストップを実装。
4. **Step 4：Blender MCP で3層パーツ量産**
   上・中・下段を各3種類ずつ Blender MCP でモデリング＆GLB 出力し、極座標 JSON を自動生成して合体表示。
5. **Step 5：ギミック・VFX・UI仕上げ**
   軌跡（トレイル）、火花、バースト飛散演出、パーツ選択画面とギミックボタンを実装。
