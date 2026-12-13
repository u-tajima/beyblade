export interface GraphicsConfig {
  /** デバイスピクセル比の上限（スマホ向け軽量化時に 1〜1.5 へ引き下げ可能） */
  pixelRatioMax: number;
  /** ブルーム（発光ポストプロセス）の有効化 */
  enableBloom: boolean;
  /** シャドウマップの有効化 */
  enableShadows: boolean;
  /** アンチエイリアスの有効化 */
  antialias: boolean;
  /** シャドウマップ解像度 */
  shadowMapSize: number;
  /** パーティクル最大数 */
  maxParticles: number;
}

export const graphicsConfig: GraphicsConfig = {
  pixelRatioMax: 2,
  enableBloom: true,
  enableShadows: true,
  antialias: true,
  shadowMapSize: 1024,
  maxParticles: 120,
};
