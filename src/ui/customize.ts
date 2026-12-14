import {
  BOTTOM_PARTS,
  MID_PARTS,
  PART_DISPLAY_META,
  TOP_PARTS,
  resolveLoadout,
  type LoadoutSelection,
} from '../data/partsCatalog';
import type { PlayerProgressStore } from '../data/playerProgress';
import { GIMMICK_META } from '../physics/gimmickSystem';
import type { HighlightLayer } from '../render/beyRenderer';

export interface CustomizeCallbacks {
  onSelectionChange: (
    selection: LoadoutSelection,
    activeLayer: HighlightLayer,
  ) => void;
  onConfirmAssemble: (selection: LoadoutSelection) => void;
  onOpenGacha: () => void;
}

const TIP_WIDTH_JA = {
  wide: '太軸',
  medium: '中軸',
  thin: '細軸',
} as const;

const TIP_MATERIAL_JA = {
  rubber: 'ラバー',
  pom: 'POM',
  metal: 'メタル',
} as const;

function computeStatsPercent(selection: LoadoutSelection): {
  atk: number;
  def: number;
  sta: number;
  bst: number;
} {
  const { top, mid, bottom } = resolveLoadout(selection);
  const maxR = Math.max(...top.profile.radius);
  const minR = Math.min(...top.profile.radius);
  const jagged = maxR - minR;
  const totalMass = top.mass + mid.massBonus;
  const totalInertia = top.inertia + mid.inertiaBonus;

  const atk = Math.round(
    Math.min(100, Math.max(28, 34 + jagged * 210 + bottom.friction * 44)),
  );
  const def = Math.round(
    Math.min(
      100,
      Math.max(28, 20 + totalMass * 21 + bottom.grip * 28 + bottom.recovery * 18),
    ),
  );
  const sta = Math.round(
    Math.min(
      100,
      Math.max(28, 20 + totalInertia * 34 + (1.36 - bottom.staminaDrain) * 68),
    ),
  );
  const bst = Math.round(
    Math.min(100, Math.max(30, ((mid.burstResistance - 78) / 60) * 100)),
  );

  return { atk, def, sta, bst };
}

export class CustomizeOverlay {
  private readonly root: HTMLDivElement;
  private readonly assembleBanner: HTMLDivElement;
  private readonly statBars: Record<'atk' | 'def' | 'sta' | 'bst', HTMLDivElement>;
  private readonly gimmickLine: HTMLDivElement;
  private readonly coinEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly gachaBtn: HTMLButtonElement;
  private readonly lockToast: HTMLDivElement;
  private readonly tabButtons: Map<HighlightLayer, HTMLButtonElement> = new Map();
  private readonly cardsHost: HTMLDivElement;

  private activeLayer: HighlightLayer = 'top';
  private selection: LoadoutSelection;
  private readonly store: PlayerProgressStore;
  private readonly callbacks: CustomizeCallbacks;
  private toastTimerId: number | null = null;

  constructor(
    container: HTMLElement,
    initialSelection: LoadoutSelection,
    store: PlayerProgressStore,
    callbacks: CustomizeCallbacks,
  ) {
    this.selection = { ...initialSelection };
    this.store = store;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'customize-root';

    this.root.innerHTML = `
      <div class="cyber-corners" aria-hidden="true"></div>

      <section class="custom-top">
        <div class="custom-topbar">
          <div class="custom-header-left">
            <span class="custom-badge">CUSTOMIZE</span>
            <span class="custom-collection" data-role="custom-collection">6/27</span>
          </div>
          <div class="custom-header-right">
            <div class="coin-pill coin-pill-sm">
              <svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="8" fill="#fbbf24" stroke="#fef08a" stroke-width="1.5" />
                <polygon points="10,4.5 13.5,10 10,15.5 6.5,10" fill="#78350f" />
              </svg>
              <span data-role="custom-coins">1500</span>
            </div>
            <button type="button" class="open-gacha-btn" data-role="open-gacha-btn">
              <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <polygon points="10,2 17,6 17,14 10,18 3,14 3,6" />
                <circle cx="10" cy="10" r="2.6" fill="currentColor" />
              </svg>
              <span>GACHA</span>
            </button>
          </div>
        </div>
        <div class="custom-gimmicks" data-role="gimmick-line"></div>
        <div class="stat-grid">
          <div class="stat-row">
            <span class="stat-name">アタック</span>
            <div class="stat-track"><div class="stat-fill" data-stat="atk"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">ディフェンス</span>
            <div class="stat-track"><div class="stat-fill" data-stat="def"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">スタミナ</span>
            <div class="stat-track"><div class="stat-fill" data-stat="sta"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">バースト耐性</span>
            <div class="stat-track"><div class="stat-fill stat-fill-gold" data-stat="bst"></div></div>
          </div>
        </div>
      </section>

      <div class="lock-toast hidden" data-role="lock-toast">ガチャでパーツを解放しよう</div>

      <section class="custom-bottom">
        <div class="layer-tabs" data-role="layer-tabs">
          <button type="button" class="layer-tab active" data-layer="top">TOP</button>
          <button type="button" class="layer-tab" data-layer="mid">MID</button>
          <button type="button" class="layer-tab" data-layer="bottom">BOT</button>
        </div>
        <div class="part-cards" data-role="part-cards"></div>
        <div class="custom-actions">
          <button type="button" class="confirm-btn" data-role="confirm-btn">
            <span>バトルへ決定</span>
          </button>
        </div>
      </section>
    `;

    this.assembleBanner = document.createElement('div');
    this.assembleBanner.className = 'assemble-banner hidden';
    this.assembleBanner.innerHTML = `
      <div class="assemble-banner-inner">アセンブリ完了</div>
    `;

    container.appendChild(this.root);
    container.appendChild(this.assembleBanner);

    this.statBars = {
      atk: this.mustQuery<HTMLDivElement>('[data-stat="atk"]'),
      def: this.mustQuery<HTMLDivElement>('[data-stat="def"]'),
      sta: this.mustQuery<HTMLDivElement>('[data-stat="sta"]'),
      bst: this.mustQuery<HTMLDivElement>('[data-stat="bst"]'),
    };
    this.gimmickLine = this.mustQuery<HTMLDivElement>('[data-role="gimmick-line"]');
    this.coinEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-coins"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-collection"]');
    this.gachaBtn = this.mustQuery<HTMLButtonElement>('[data-role="open-gacha-btn"]');
    this.lockToast = this.mustQuery<HTMLDivElement>('[data-role="lock-toast"]');
    this.cardsHost = this.mustQuery<HTMLDivElement>('[data-role="part-cards"]');

    for (const layer of ['top', 'mid', 'bottom'] as const) {
      const btn = this.mustQuery<HTMLButtonElement>(`[data-layer="${layer}"]`);
      this.tabButtons.set(layer, btn);
      btn.addEventListener('click', () => {
        this.activeLayer = layer;
        this.renderTabsAndCards();
        this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
      });
    }

    this.gachaBtn.addEventListener('click', () => {
      this.callbacks.onOpenGacha();
    });

    this.mustQuery<HTMLButtonElement>('[data-role="confirm-btn"]').addEventListener(
      'click',
      () => {
        this.callbacks.onConfirmAssemble(this.getSelection());
      },
    );

    this.refresh();
  }

  public getSelection(): LoadoutSelection {
    return { ...this.selection };
  }

  public getActiveLayer(): HighlightLayer {
    return this.activeLayer;
  }

  public equipPart(layer: HighlightLayer, partId: string): void {
    if (!this.store.isOwned(partId)) return;
    this.activeLayer = layer;
    if (layer === 'top') {
      this.selection = { ...this.selection, topId: partId };
    } else if (layer === 'mid') {
      this.selection = { ...this.selection, midId: partId };
    } else {
      this.selection = { ...this.selection, bottomId: partId };
    }
    this.refresh();
    this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
  }

  public refresh(): void {
    const snap = this.store.getSnapshot();
    this.coinEl.textContent = snap.coins.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount}/${snap.totalParts}`;
    this.renderStats();
    this.renderTabsAndCards();
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.refresh();
    }
  }

  public setAssembleBannerVisible(visible: boolean): void {
    this.assembleBanner.classList.toggle('hidden', !visible);
  }

  private showLockToast(partTitle: string): void {
    this.lockToast.textContent = `「${partTitle}」は未所持 — GACHA で解放！`;
    this.lockToast.classList.remove('hidden');
    this.gachaBtn.classList.remove('pulse-hint');
    void this.gachaBtn.offsetWidth;
    this.gachaBtn.classList.add('pulse-hint');
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
    }
    this.toastTimerId = window.setTimeout(() => {
      this.toastTimerId = null;
      this.lockToast.classList.add('hidden');
    }, 1800);
  }

  private renderTabsAndCards(): void {
    for (const [layer, btn] of this.tabButtons.entries()) {
      btn.classList.toggle('active', layer === this.activeLayer);
    }

    const list =
      this.activeLayer === 'top'
        ? TOP_PARTS
        : this.activeLayer === 'mid'
          ? MID_PARTS
          : BOTTOM_PARTS;
    const selectedId =
      this.activeLayer === 'top'
        ? this.selection.topId
        : this.activeLayer === 'mid'
          ? this.selection.midId
          : this.selection.bottomId;

    // 所持パーツを先に並べて見つけやすくする
    const sorted = [...list].sort((a, b) => {
      const ao = this.store.isOwned(a.id) ? 0 : 1;
      const bo = this.store.isOwned(b.id) ? 0 : 1;
      return ao - bo;
    });

    this.cardsHost.innerHTML = '';
    for (const part of sorted) {
      const owned = this.store.isOwned(part.id);
      const card = document.createElement('button');
      card.type = 'button';
      const rarityCls = `rarity-${part.rarity.toLowerCase()}`;
      card.className = `part-card ${rarityCls}${part.id === selectedId ? ' selected' : ''}${owned ? '' : ' locked'}`;
      card.dataset.partId = part.id;
      const meta = PART_DISPLAY_META[part.id] ?? {
        title: part.name,
        sub: '',
        accent: '#38bdf8',
      };
      card.style.setProperty('--part-accent', meta.accent);
      const lockIcon = owned
        ? ''
        : `<span class="part-lock-icon" aria-hidden="true"><svg viewBox="0 0 20 20" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="9" width="12" height="8" rx="2"/><path d="M7 9V6.5a3 3 0 0 1 6 0V9"/></svg></span>`;
      card.innerHTML = `
        <span class="part-card-bar" aria-hidden="true"></span>
        <span class="part-card-head">
          <span class="rarity-pill ${rarityCls}">${part.rarity}</span>
          ${lockIcon}
        </span>
        <span class="part-card-title">${meta.title}</span>
        <span class="part-card-sub">${owned ? meta.sub : 'ガチャで解放'}</span>
      `;
      card.addEventListener('click', () => {
        if (!owned) {
          this.showLockToast(meta.title);
          return;
        }
        if (this.activeLayer === 'top') {
          this.selection = { ...this.selection, topId: part.id };
        } else if (this.activeLayer === 'mid') {
          this.selection = { ...this.selection, midId: part.id };
        } else {
          this.selection = { ...this.selection, bottomId: part.id };
        }
        this.renderStats();
        this.renderTabsAndCards();
        this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
      });
      this.cardsHost.appendChild(card);
    }
  }

  private renderStats(): void {
    const stats = computeStatsPercent(this.selection);
    this.statBars.atk.style.transform = `scaleX(${(stats.atk / 100).toFixed(2)})`;
    this.statBars.def.style.transform = `scaleX(${(stats.def / 100).toFixed(2)})`;
    this.statBars.sta.style.transform = `scaleX(${(stats.sta / 100).toFixed(2)})`;
    this.statBars.bst.style.transform = `scaleX(${(stats.bst / 100).toFixed(2)})`;

    const loadout = resolveLoadout(this.selection);
    const midSkill = GIMMICK_META[loadout.mid.gimmickId].nameJa;
    const widthJa = TIP_WIDTH_JA[loadout.bottom.tipWidth];
    const matJa = TIP_MATERIAL_JA[loadout.bottom.tipMaterial];
    this.gimmickLine.textContent = `高さ${loadout.mid.heightLabel}・${midSkill}・${widthJa}${matJa}`;
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Customize element not found: ${selector}`);
    }
    return el;
  }
}
