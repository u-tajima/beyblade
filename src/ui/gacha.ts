import { getPartThumbUrl, type PartCategory } from '../data/partsCatalog';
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

export class GachaOverlay {
  private readonly root: HTMLDivElement;
  private readonly coinEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly stageBanner: HTMLDivElement;
  private readonly stageSummon: HTMLDivElement;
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

  private readonly store: PlayerProgressStore;
  private readonly callbacks: GachaCallbacks;
  private summonTimerId: number | null = null;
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
          <div class="coin-pill">
            <svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true">
              <circle cx="10" cy="10" r="8" fill="#d4af37" stroke="#f5e6a3" stroke-width="1.4" />
              <polygon points="10,4.8 13.2,10 10,15.2 6.8,10" fill="#5c4310" />
            </svg>
            <span data-role="gacha-coins">1,500</span>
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
            <div class="gacha-banner-sub">重複パーツは自動でコイン還元</div>
          </div>

          <div class="gacha-summon hidden" data-role="gacha-summon" data-rarity="R">
            <div class="summon-ring summon-ring-outer"></div>
            <div class="summon-ring summon-ring-inner"></div>
            <div class="summon-flash"></div>
            <div class="summon-label">FORGING...</div>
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
                今すぐ装備する
              </button>
            </div>
          </div>
        </main>

        <footer class="gacha-footer">
          <button type="button" class="gacha-pull-single" data-role="pull-1">
            <span class="pull-title">ガチャを引く</span>
            <span class="pull-cost">${SINGLE_PULL_COST} COIN</span>
          </button>
        </footer>
      </div>
    `;

    container.appendChild(this.root);

    this.coinEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-coins"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-collection"]');
    this.stageBanner = this.mustQuery<HTMLDivElement>('[data-role="gacha-banner"]');
    this.stageSummon = this.mustQuery<HTMLDivElement>('[data-role="gacha-summon"]');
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

    this.pullBtn.addEventListener('click', () => this.executeSinglePull());
    this.equipBtn.addEventListener('click', () => {
      if (!this.lastPulled) return;
      this.callbacks.onEquipPulledPart(this.lastPulled.part.category, this.lastPulled.part.id);
    });

    this.syncStatus();
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.syncStatus();
      if (!this.isSummoning) {
        this.stageBanner.classList.remove('hidden');
        this.stageSummon.classList.add('hidden');
        this.stageResult.classList.add('hidden');
      }
    }
  }

  public isBusy(): boolean {
    return this.isSummoning;
  }

  public syncStatus(): void {
    const snap = this.store.getSnapshot();
    this.coinEl.textContent = snap.coins.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount} / ${snap.totalParts}`;
    this.pullBtn.disabled = this.isSummoning || !this.store.canAfford(SINGLE_PULL_COST);
  }

  private executeSinglePull(): void {
    if (this.isSummoning) return;
    const results = this.store.pullGacha(1);
    if (!results || results.length === 0) return;

    const item = results[0];
    this.lastPulled = item;
    this.isSummoning = true;
    this.syncStatus();

    this.stageBanner.classList.add('hidden');
    this.stageResult.classList.add('hidden');
    this.stageSummon.dataset.rarity = item.part.rarity;
    this.stageSummon.classList.remove('hidden', 'anim');
    void this.stageSummon.offsetWidth;
    this.stageSummon.classList.add('anim');

    if (this.summonTimerId !== null) {
      window.clearTimeout(this.summonTimerId);
    }

    this.summonTimerId = window.setTimeout(() => {
      this.summonTimerId = null;
      this.isSummoning = false;
      this.stageSummon.classList.add('hidden');
      this.renderSingleResult(item);
      this.syncStatus();
      this.callbacks.onPullCompleted();
    }, 640);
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
      this.resultStatusEl.textContent = `重複 +${item.refundCoins} COIN`;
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
