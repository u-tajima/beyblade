import {
  getGachaVideoUrl,
  getPartThumbUrl,
  type PartCategory,
} from '../data/partsCatalog';
import {
  SINGLE_PULL_COST,
  type GachaPullItem,
  type PlayerProgressStore,
} from '../data/playerProgress';

export interface GachaCallbacks {
  onPullCompleted: () => void;
  onEquipPulledPart: (category: PartCategory, partId: string) => void;
}

const CATEGORY_LABEL: Record<PartCategory, string> = {
  top: 'TOP',
  mid: 'MID',
  bottom: 'BOT',
};

const VIDEO_FALLBACK_TIMEOUT_MS = 3200;

export class GachaOverlay {
  private readonly root: HTMLDivElement;
  private readonly diamondEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly stageBanner: HTMLDivElement;
  private readonly stageResult: HTMLDivElement;
  private readonly resultCard: HTMLDivElement;
  private readonly resultRarityEl: HTMLSpanElement;
  private readonly resultCatEl: HTMLSpanElement;
  private readonly resultStatusEl: HTMLSpanElement;
  private readonly resultImg: HTMLImageElement;
  private readonly resultNameEl: HTMLDivElement;
  private readonly resultSubEl: HTMLDivElement;
  private readonly equipBtn: HTMLButtonElement;
  private readonly pullBtn: HTMLButtonElement;

  // フルスクリーン3D演出動画レイヤー
  private readonly videoLayer: HTMLDivElement;
  private readonly videoEl: HTMLVideoElement;
  private readonly skipBtn: HTMLButtonElement;

  private readonly store: PlayerProgressStore;
  private readonly callbacks: GachaCallbacks;
  private fallbackTimerId: number | null = null;
  private isSummoning = false;
  private lastPulled: GachaPullItem | null = null;

  constructor(
    container: HTMLElement,
    store: PlayerProgressStore,
    callbacks: GachaCallbacks,
  ) {
    this.store = store;
    this.callbacks = callbacks;

    const chronosThumb = getPartThumbUrl('top_chronos');
    const bahamutThumb = getPartThumbUrl('top_bahamut');
    const omegaThumb = getPartThumbUrl('mid_omega_72');

    this.root = document.createElement('div');
    this.root.className = 'gacha-root hidden';
    this.root.innerHTML = `
      <div class="gacha-shell">
        <header class="gacha-header">
          <div class="gacha-title-wrap">
            <span class="gacha-badge">GACHA</span>
            <span class="collection-chip" data-role="gacha-collection">6 / 27</span>
          </div>
          <div class="diamond-pill">
            <svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true">
              <polygon points="10,2 17.5,8.2 10,18 2.5,8.2" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.3" />
              <polygon points="10,2 13.4,8.2 10,18 6.6,8.2" fill="rgba(224,242,254,0.45)" />
            </svg>
            <span data-role="gacha-diamonds">150</span>
          </div>
        </header>

        <main class="gacha-stage">
          <div class="gacha-banner" data-role="gacha-banner">
            <div class="gacha-banner-eyebrow">FEATURED PARTS</div>
            <div class="gacha-showcase-row">
              <div class="gacha-showcase-item">
                <img src="${chronosThumb}" alt="CHRONOS-X" />
                <span class="rarity-pill rarity-ssr">SSR</span>
              </div>
              <div class="gacha-showcase-item gacha-showcase-main">
                <img src="${bahamutThumb}" alt="BAHAMUT-Z" />
                <span class="rarity-pill rarity-ssr">SSR</span>
              </div>
              <div class="gacha-showcase-item">
                <img src="${omegaThumb}" alt="極 72・オメガ" />
                <span class="rarity-pill rarity-ssr">SSR</span>
              </div>
            </div>
            <div class="gacha-banner-title">X-FORGE SERIES</div>
            <div class="gacha-banner-rates">
              <span class="rate-chip rate-ssr">SSR 6%</span>
              <span class="rate-chip rate-sr">SR 20%</span>
              <span class="rate-chip rate-r">R 38%</span>
              <span class="rate-chip rate-n">N 36%</span>
            </div>
            <div class="gacha-banner-sub">重複パーツは自動でダイヤ還元</div>
          </div>

          <div class="gacha-single-result hidden" data-role="gacha-result">
            <div class="gacha-reveal-card" data-role="result-card">
              <div class="gacha-reveal-top">
                <div class="gacha-reveal-left">
                  <span class="rarity-pill" data-role="result-rarity">N</span>
                  <span class="gacha-cat-pill" data-role="result-cat">TOP</span>
                </div>
                <span class="gacha-tag-new" data-role="result-status">NEW</span>
              </div>
              <div class="gacha-reveal-art">
                <div class="gacha-reveal-pedestal" aria-hidden="true"></div>
                <img class="gacha-reveal-img" data-role="result-img" alt="獲得パーツ" />
              </div>
              <div class="gacha-reveal-meta">
                <div class="gacha-reveal-name" data-role="result-name">DRAKE</div>
                <div class="gacha-reveal-sub" data-role="result-sub">3枚アッパー</div>
              </div>
              <button type="button" class="gacha-equip-btn" data-role="result-equip">
                カスタムで確認する
              </button>
            </div>
          </div>
        </main>

        <footer class="gacha-footer">
          <button type="button" class="gacha-pull-single" data-role="pull-1">
            <span class="pull-title">ガチャを引く</span>
            <span class="pull-cost">
              <svg viewBox="0 0 20 20" width="11" height="11" fill="none" aria-hidden="true">
                <polygon points="10,2 17.5,8.2 10,18 2.5,8.2" fill="#7dd3fc" stroke="#f0f9ff" stroke-width="1.3" />
              </svg>
              <span>${SINGLE_PULL_COST} ダイヤ</span>
            </span>
          </button>
        </footer>
      </div>
    `;

    this.videoLayer = document.createElement('div');
    this.videoLayer.className = 'gacha-video-layer hidden';
    this.videoLayer.innerHTML = `
      <video
        class="gacha-video-player"
        data-role="gacha-video"
        muted
        playsinline
        preload="auto"
      ></video>
      <div class="gacha-video-caption">FORGING CORE...</div>
      <button type="button" class="gacha-skip-btn" data-role="gacha-skip">SKIP</button>
    `;

    container.appendChild(this.root);
    container.appendChild(this.videoLayer);

    this.diamondEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-diamonds"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-collection"]');
    this.stageBanner = this.mustQuery<HTMLDivElement>('[data-role="gacha-banner"]');
    this.stageResult = this.mustQuery<HTMLDivElement>('[data-role="gacha-result"]');
    this.resultCard = this.mustQuery<HTMLDivElement>('[data-role="result-card"]');
    this.resultRarityEl = this.mustQuery<HTMLSpanElement>('[data-role="result-rarity"]');
    this.resultCatEl = this.mustQuery<HTMLSpanElement>('[data-role="result-cat"]');
    this.resultStatusEl = this.mustQuery<HTMLSpanElement>('[data-role="result-status"]');
    this.resultImg = this.mustQuery<HTMLImageElement>('[data-role="result-img"]');
    this.resultNameEl = this.mustQuery<HTMLDivElement>('[data-role="result-name"]');
    this.resultSubEl = this.mustQuery<HTMLDivElement>('[data-role="result-sub"]');
    this.equipBtn = this.mustQuery<HTMLButtonElement>('[data-role="result-equip"]');
    this.pullBtn = this.mustQuery<HTMLButtonElement>('[data-role="pull-1"]');

    const vEl = this.videoLayer.querySelector<HTMLVideoElement>('[data-role="gacha-video"]');
    const sBtn = this.videoLayer.querySelector<HTMLButtonElement>('[data-role="gacha-skip"]');
    if (!vEl || !sBtn) {
      throw new Error('Gacha video elements not found');
    }
    this.videoEl = vEl;
    this.skipBtn = sBtn;

    this.pullBtn.addEventListener('click', () => this.executeSinglePull());
    this.equipBtn.addEventListener('click', () => {
      if (!this.lastPulled) return;
      this.callbacks.onEquipPulledPart(this.lastPulled.part.category, this.lastPulled.part.id);
    });

    this.skipBtn.addEventListener('click', () => this.finishSummonVideo());
    this.videoEl.addEventListener('ended', () => this.finishSummonVideo());
    this.videoEl.addEventListener('error', () => this.finishSummonVideo());

    this.syncStatus();
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.syncStatus();
      if (!this.isSummoning) {
        this.stageBanner.classList.remove('hidden');
        this.stageResult.classList.add('hidden');
        this.videoLayer.classList.add('hidden');
      }
    }
  }

  public isBusy(): boolean {
    return this.isSummoning;
  }

  public syncStatus(): void {
    const snap = this.store.getSnapshot();
    this.diamondEl.textContent = snap.diamonds.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount} / ${snap.totalParts}`;
    this.pullBtn.disabled = this.isSummoning || !this.store.canAfford(SINGLE_PULL_COST);
  }

  private executeSinglePull(): void {
    if (this.isSummoning) return;
    const item = this.store.pullSingleGacha();
    if (!item) return;

    this.lastPulled = item;
    this.isSummoning = true;
    this.syncStatus();

    this.stageBanner.classList.add('hidden');
    this.stageResult.classList.add('hidden');

    // レアリティ帯別の3D演出動画（gacha_std / gacha_sr / gacha_ssr）を再生
    const videoSrc = getGachaVideoUrl(item.part.rarity);
    this.videoEl.pause();
    if (this.videoEl.getAttribute('src') !== videoSrc) {
      this.videoEl.src = videoSrc;
    }
    this.videoEl.currentTime = 0;
    this.videoLayer.classList.remove('hidden');

    if (this.fallbackTimerId !== null) {
      window.clearTimeout(this.fallbackTimerId);
    }
    this.fallbackTimerId = window.setTimeout(() => {
      this.finishSummonVideo();
    }, VIDEO_FALLBACK_TIMEOUT_MS);

    const playPromise = this.videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        // 自動再生制限などで動画再生できない環境でも即リビールへフォールバック
        this.finishSummonVideo();
      });
    }
  }

  private finishSummonVideo(): void {
    if (!this.isSummoning) return;
    if (this.fallbackTimerId !== null) {
      window.clearTimeout(this.fallbackTimerId);
      this.fallbackTimerId = null;
    }
    this.videoEl.pause();
    this.videoLayer.classList.add('hidden');
    this.isSummoning = false;

    if (this.lastPulled) {
      this.renderSingleResult(this.lastPulled);
    }
    this.syncStatus();
    this.callbacks.onPullCompleted();
  }

  private renderSingleResult(item: GachaPullItem): void {
    const rarityClass = item.part.rarity.toLowerCase();
    this.resultCard.className = `gacha-reveal-card rarity-${rarityClass}`;
    this.resultCard.dataset.partId = item.part.id;

    this.resultRarityEl.className = `rarity-pill rarity-${rarityClass}`;
    this.resultRarityEl.textContent = item.part.rarity;
    this.resultCatEl.textContent = CATEGORY_LABEL[item.part.category];

    if (item.isNew) {
      this.resultStatusEl.className = 'gacha-tag-new';
      this.resultStatusEl.textContent = 'NEW';
    } else {
      this.resultStatusEl.className = 'gacha-tag-dupe';
      this.resultStatusEl.textContent = `重複 +${item.refundDiamonds} ダイヤ`;
    }

    this.resultImg.src = item.part.thumbPath;
    this.resultImg.alt = item.part.title;
    this.resultNameEl.textContent = item.part.title;
    this.resultSubEl.textContent = item.part.sub;

    this.stageResult.classList.remove('hidden');
    this.resultCard.classList.remove('reveal-pop');
    void this.resultCard.offsetWidth;
    this.resultCard.classList.add('reveal-pop');
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Gacha element not found: ${selector}`);
    }
    return el;
  }
}
