import {
  PART_DISPLAY_META,
  getPartThumbUrl,
  resolveLoadout,
  type LoadoutSelection,
} from '../data/partsCatalog';
import type { PlayerProgressStore } from '../data/playerProgress';
import type { HighlightLayer } from '../render/beyRenderer';

export interface HomeOverlayCallbacks {
  onStartBattle: () => void;
  onInspectLayer: (layer: HighlightLayer) => void;
  onReturnToTitle: () => void;
}

export class HomeOverlay {
  private readonly root: HTMLDivElement;
  private readonly coinEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly loadoutNameEl: HTMLDivElement;
  private readonly slotImgs: Record<HighlightLayer, HTMLImageElement>;
  private readonly slotRarities: Record<HighlightLayer, HTMLSpanElement>;

  private readonly store: PlayerProgressStore;
  private selection: LoadoutSelection;

  constructor(
    container: HTMLElement,
    initialSelection: LoadoutSelection,
    store: PlayerProgressStore,
    callbacks: HomeOverlayCallbacks,
  ) {
    this.selection = { ...initialSelection };
    this.store = store;

    this.root = document.createElement('div');
    this.root.className = 'home-root hidden';
    this.root.innerHTML = `
      <header class="home-topbar">
        <div class="home-brand">
          <button type="button" class="home-title-btn" data-role="home-title-btn" aria-label="タイトルへ戻る">
            <span class="home-brand-name">X-BLADE</span>
          </button>
          <span class="collection-chip" data-role="home-collection">6 / 27</span>
        </div>
        <div class="coin-pill">
          <svg viewBox="0 0 20 20" width="13" height="13" fill="none" aria-hidden="true">
            <circle cx="10" cy="10" r="8" fill="#d4af37" stroke="#f5e6a3" stroke-width="1.4" />
            <polygon points="10,4.8 13.2,10 10,15.2 6.8,10" fill="#5c4310" />
          </svg>
          <span data-role="home-coins">1,500</span>
        </div>
      </header>

      <section class="home-bottom">
        <div class="home-loadout-head">
          <span class="home-loadout-eyebrow">EQUIPPED</span>
          <div class="home-loadout-name" data-role="home-loadout-name">DRAKE</div>
        </div>

        <div class="home-slots">
          <button type="button" class="home-slot-card" data-home-layer="top">
            <span class="home-slot-cat">TOP</span>
            <span class="rarity-pill" data-slot-rarity="top">N</span>
            <img class="home-slot-img" data-slot-img="top" alt="TOPパーツ" />
          </button>
          <button type="button" class="home-slot-card" data-home-layer="mid">
            <span class="home-slot-cat">MID</span>
            <span class="rarity-pill" data-slot-rarity="mid">N</span>
            <img class="home-slot-img" data-slot-img="mid" alt="MIDパーツ" />
          </button>
          <button type="button" class="home-slot-card" data-home-layer="bottom">
            <span class="home-slot-cat">BOT</span>
            <span class="rarity-pill" data-slot-rarity="bottom">N</span>
            <img class="home-slot-img" data-slot-img="bottom" alt="BOTパーツ" />
          </button>
        </div>

        <button type="button" class="home-battle-btn" data-role="home-battle-btn">
          <span class="home-battle-main">バトル出撃</span>
          <span class="home-battle-sub">BATTLE START</span>
        </button>
      </section>
    `;

    container.appendChild(this.root);

    this.coinEl = this.mustQuery<HTMLSpanElement>('[data-role="home-coins"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="home-collection"]');
    this.loadoutNameEl = this.mustQuery<HTMLDivElement>('[data-role="home-loadout-name"]');
    this.slotImgs = {
      top: this.mustQuery<HTMLImageElement>('[data-slot-img="top"]'),
      mid: this.mustQuery<HTMLImageElement>('[data-slot-img="mid"]'),
      bottom: this.mustQuery<HTMLImageElement>('[data-slot-img="bottom"]'),
    };
    this.slotRarities = {
      top: this.mustQuery<HTMLSpanElement>('[data-slot-rarity="top"]'),
      mid: this.mustQuery<HTMLSpanElement>('[data-slot-rarity="mid"]'),
      bottom: this.mustQuery<HTMLSpanElement>('[data-slot-rarity="bottom"]'),
    };

    this.mustQuery<HTMLButtonElement>('[data-role="home-battle-btn"]').addEventListener(
      'click',
      () => callbacks.onStartBattle(),
    );

    this.mustQuery<HTMLButtonElement>('[data-role="home-title-btn"]').addEventListener(
      'click',
      () => callbacks.onReturnToTitle(),
    );

    for (const layer of ['top', 'mid', 'bottom'] as const) {
      this.mustQuery<HTMLButtonElement>(`[data-home-layer="${layer}"]`).addEventListener(
        'click',
        () => callbacks.onInspectLayer(layer),
      );
    }

    this.refresh(this.selection);
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.refresh(this.selection);
    }
  }

  public refresh(selection: LoadoutSelection): void {
    this.selection = { ...selection };
    const snap = this.store.getSnapshot();
    this.coinEl.textContent = snap.coins.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount} / ${snap.totalParts}`;

    const loadout = resolveLoadout(this.selection);
    const topMeta = PART_DISPLAY_META[loadout.top.id];
    const midMeta = PART_DISPLAY_META[loadout.mid.id];
    const botMeta = PART_DISPLAY_META[loadout.bottom.id];
    this.loadoutNameEl.textContent = `${topMeta?.title ?? loadout.top.name} / ${midMeta?.title ?? loadout.mid.name} / ${botMeta?.title ?? loadout.bottom.name}`;

    const slots: Array<{ layer: HighlightLayer; id: string; rarity: string; alt: string }> = [
      { layer: 'top', id: loadout.top.id, rarity: loadout.top.rarity, alt: topMeta?.title ?? loadout.top.name },
      { layer: 'mid', id: loadout.mid.id, rarity: loadout.mid.rarity, alt: midMeta?.title ?? loadout.mid.name },
      { layer: 'bottom', id: loadout.bottom.id, rarity: loadout.bottom.rarity, alt: botMeta?.title ?? loadout.bottom.name },
    ];

    for (const s of slots) {
      const img = this.slotImgs[s.layer];
      const nextSrc = getPartThumbUrl(s.id);
      if (img.getAttribute('src') !== nextSrc) {
        img.src = nextSrc;
      }
      img.alt = s.alt;

      const pill = this.slotRarities[s.layer];
      pill.textContent = s.rarity;
      pill.className = `rarity-pill rarity-${s.rarity.toLowerCase()}`;
    }
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`HomeOverlay element not found: ${selector}`);
    }
    return el;
  }
}
