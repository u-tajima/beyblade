import {
  SINGLE_PULL_COST,
  TEN_PULL_COST,
  type GachaPullItem,
  type PlayerProgressStore,
} from '../data/playerProgress';
import type { PartCategory } from '../data/partsCatalog';
import type { PartRarity } from '../physics/types';

export interface GachaCallbacks {
  onClose: () => void;
  onPullCompleted: () => void;
  onEquipPulledPart: (category: PartCategory, partId: string) => void;
}

const RARITY_ORDER: Record<PartRarity, number> = {
  N: 1,
  R: 2,
  SR: 3,
  SSR: 4,
};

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
  private readonly stageResults: HTMLDivElement;
  private readonly resultsGrid: HTMLDivElement;
  private readonly resultsNote: HTMLDivElement;
  private readonly pull1Btn: HTMLButtonElement;
  private readonly pull10Btn: HTMLButtonElement;

  private readonly store: PlayerProgressStore;
  private readonly callbacks: GachaCallbacks;
  private summonTimerId: number | null = null;
  private isSummoning = false;

  constructor(
    container: HTMLElement,
    store: PlayerProgressStore,
    callbacks: GachaCallbacks,
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'gacha-root hidden';
    this.root.innerHTML = `
      <div class="gacha-shell">
        <header class="gacha-header">
          <div class="gacha-title-wrap">
            <span class="gacha-badge">PARTS GACHA</span>
            <span class="gacha-collection" data-role="gacha-collection">6 / 27</span>
          </div>
          <div class="gacha-header-right">
            <div class="coin-pill">
              <svg viewBox="0 0 20 20" width="14" height="14" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="8" fill="#fbbf24" stroke="#fef08a" stroke-width="1.5" />
                <polygon points="10,4.5 13.5,10 10,15.5 6.5,10" fill="#78350f" />
              </svg>
              <span data-role="gacha-coins">1500</span>
            </div>
            <button type="button" class="gacha-close-btn" data-role="gacha-close" aria-label="閉じる">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          </div>
        </header>

        <main class="gacha-stage">
          <div class="gacha-banner" data-role="gacha-banner">
            <div class="gacha-core-visual" aria-hidden="true">
              <svg viewBox="0 0 120 120" width="118" height="118" fill="none">
                <circle cx="60" cy="60" r="52" stroke="rgba(56,189,248,0.35)" stroke-width="2" stroke-dasharray="10 6" />
                <circle cx="60" cy="60" r="40" stroke="#fbbf24" stroke-width="2.5" stroke-dasharray="18 8" />
                <polygon points="60,16 96,38 96,82 60,104 24,82 24,38" fill="rgba(14,165,233,0.16)" stroke="#7dd3fc" stroke-width="2.2" />
                <polygon points="60,30 84,46 84,74 60,90 36,74 36,46" fill="rgba(251,191,36,0.22)" stroke="#fef08a" stroke-width="2" />
                <circle cx="60" cy="60" r="11" fill="#38bdf8" />
              </svg>
            </div>
            <div class="gacha-banner-eyebrow">LEGENDARY X-CORE PICKUP</div>
            <div class="gacha-banner-title">CHRONOS-X / BAHAMUT-Z</div>
            <div class="gacha-banner-rates">
              <span class="rate-chip rate-ssr">SSR 6%</span>
              <span class="rate-chip rate-sr">SR 20%</span>
              <span class="rate-chip rate-r">R 38%</span>
              <span class="rate-chip rate-n">N 36%</span>
            </div>
            <div class="gacha-banner-sub">10連で SR 以上 1枠確定・重複はコイン還元</div>
          </div>

          <div class="gacha-summon hidden" data-role="gacha-summon" data-rarity="R">
            <div class="summon-ring summon-ring-outer"></div>
            <div class="summon-ring summon-ring-inner"></div>
            <div class="summon-flash"></div>
            <div class="summon-label">LAUNCHING CORE...</div>
          </div>

          <div class="gacha-results hidden" data-role="gacha-results">
            <div class="gacha-results-note" data-role="gacha-results-note">タップで即装備できます</div>
            <div class="gacha-results-grid" data-role="gacha-results-grid"></div>
          </div>
        </main>

        <footer class="gacha-footer">
          <button type="button" class="gacha-pull-btn gacha-pull-1" data-role="pull-1">
            <span class="pull-title">1回ガチャ</span>
            <span class="pull-cost">${SINGLE_PULL_COST} COIN</span>
          </button>
          <button type="button" class="gacha-pull-btn gacha-pull-10" data-role="pull-10">
            <span class="pull-tag">SR以上確定</span>
            <span class="pull-title">10連ガチャ</span>
            <span class="pull-cost">${TEN_PULL_COST} COIN</span>
          </button>
        </footer>
      </div>
    `;

    container.appendChild(this.root);

    this.coinEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-coins"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="gacha-collection"]');
    this.stageBanner = this.mustQuery<HTMLDivElement>('[data-role="gacha-banner"]');
    this.stageSummon = this.mustQuery<HTMLDivElement>('[data-role="gacha-summon"]');
    this.stageResults = this.mustQuery<HTMLDivElement>('[data-role="gacha-results"]');
    this.resultsGrid = this.mustQuery<HTMLDivElement>('[data-role="gacha-results-grid"]');
    this.resultsNote = this.mustQuery<HTMLDivElement>('[data-role="gacha-results-note"]');
    this.pull1Btn = this.mustQuery<HTMLButtonElement>('[data-role="pull-1"]');
    this.pull10Btn = this.mustQuery<HTMLButtonElement>('[data-role="pull-10"]');

    this.mustQuery<HTMLButtonElement>('[data-role="gacha-close"]').addEventListener(
      'click',
      () => {
        if (this.isSummoning) return;
        this.setVisible(false);
        this.callbacks.onClose();
      },
    );

    this.pull1Btn.addEventListener('click', () => this.executePull(1));
    this.pull10Btn.addEventListener('click', () => this.executePull(10));

    this.syncStatus();
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.syncStatus();
      if (!this.isSummoning) {
        this.stageBanner.classList.remove('hidden');
        this.stageSummon.classList.add('hidden');
        this.stageResults.classList.add('hidden');
      }
    }
  }

  public syncStatus(): void {
    const snap = this.store.getSnapshot();
    this.coinEl.textContent = snap.coins.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount} / ${snap.totalParts}`;
    this.pull1Btn.disabled = this.isSummoning || !this.store.canAfford(SINGLE_PULL_COST);
    this.pull10Btn.disabled = this.isSummoning || !this.store.canAfford(TEN_PULL_COST);
  }

  private executePull(count: 1 | 10): void {
    if (this.isSummoning) return;
    const results = this.store.pullGacha(count);
    if (!results) return;

    this.isSummoning = true;
    this.syncStatus();

    // 最高レアリティに応じて召喚リングの色を演出（N銀 / R青 / SR紫 / SSR虹金）
    let bestRarity: PartRarity = 'N';
    for (const item of results) {
      if (RARITY_ORDER[item.part.rarity] > RARITY_ORDER[bestRarity]) {
        bestRarity = item.part.rarity;
      }
    }

    this.stageBanner.classList.add('hidden');
    this.stageResults.classList.add('hidden');
    this.stageSummon.dataset.rarity = bestRarity;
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
      this.renderResults(results);
      this.syncStatus();
      this.callbacks.onPullCompleted();
    }, 680);
  }

  private renderResults(results: GachaPullItem[]): void {
    this.resultsGrid.innerHTML = '';
    this.resultsGrid.dataset.count = String(results.length);

    let newCount = 0;
    let totalRefund = 0;
    for (const item of results) {
      if (item.isNew) newCount += 1;
      totalRefund += item.refundCoins;
    }

    this.resultsNote.textContent =
      totalRefund > 0
        ? `NEW ${newCount}件 / 重複還元 +${totalRefund} COIN（タップで即装備）`
        : `NEW ${newCount}件 獲得！（タップで即装備）`;

    results.forEach((item, index) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `gacha-card rarity-${item.part.rarity.toLowerCase()}`;
      card.style.setProperty('--part-accent', item.part.accent);
      card.style.animationDelay = `${index * 42}ms`;
      card.dataset.partId = item.part.id;
      const statusHtml = item.isNew
        ? `<span class="gacha-tag-new">NEW</span>`
        : `<span class="gacha-tag-dupe">+${item.refundCoins}</span>`;
      card.innerHTML = `
        <div class="gacha-card-top">
          <span class="rarity-pill rarity-${item.part.rarity.toLowerCase()}">${item.part.rarity}</span>
          <span class="gacha-cat-pill">${CATEGORY_LABEL[item.part.category]}</span>
          ${statusHtml}
        </div>
        <div class="gacha-card-name">${item.part.title}</div>
        <div class="gacha-card-sub">${item.part.sub}</div>
      `;
      card.addEventListener('click', () => {
        this.setVisible(false);
        this.callbacks.onEquipPulledPart(item.part.category, item.part.id);
      });
      this.resultsGrid.appendChild(card);
    });

    this.stageResults.classList.remove('hidden');
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Gacha element not found: ${selector}`);
    }
    return el;
  }
}
