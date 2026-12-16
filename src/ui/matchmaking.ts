import {
  PART_DISPLAY_META,
  getPartThumbUrl,
  pickRandomRivalProfile,
  resolveLoadout,
  type CpuRivalProfile,
  type LoadoutSelection,
} from '../data/partsCatalog';
import type { PlayerProgressStore } from '../data/playerProgress';

export interface MatchmakingCallbacks {
  onCancel: () => void;
  onMatchReady: (rival: CpuRivalProfile) => void;
}

const SEARCH_DURATION_MS = 1450;
const VS_DISPLAY_MS = 2200;

export class MatchmakingOverlay {
  private readonly root: HTMLDivElement;
  private readonly statusTextEl: HTMLDivElement;
  private readonly statusSubEl: HTMLDivElement;
  private readonly radarEl: HTMLDivElement;
  private readonly vsBadgeEl: HTMLDivElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly proceedHintEl: HTMLDivElement;

  private readonly playerRankEl: HTMLSpanElement;
  private readonly playerRateEl: HTMLSpanElement;
  private readonly playerBuildEl: HTMLDivElement;
  private readonly playerSlotsEl: HTMLDivElement;

  private readonly rivalCardEl: HTMLDivElement;
  private readonly rivalSearchingEl: HTMLDivElement;
  private readonly rivalInfoEl: HTMLDivElement;
  private readonly rivalNameEl: HTMLDivElement;
  private readonly rivalRankEl: HTMLSpanElement;
  private readonly rivalRateEl: HTMLSpanElement;
  private readonly rivalStyleEl: HTMLDivElement;
  private readonly rivalSlotsEl: HTMLDivElement;

  private readonly store: PlayerProgressStore;
  private readonly callbacks: MatchmakingCallbacks;

  private searchTimerId: number | null = null;
  private vsTimerId: number | null = null;
  private currentRival: CpuRivalProfile | null = null;
  private stage: 'hidden' | 'searching' | 'matched' = 'hidden';

  constructor(
    container: HTMLElement,
    store: PlayerProgressStore,
    callbacks: MatchmakingCallbacks,
  ) {
    this.store = store;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'match-root hidden';
    this.root.innerHTML = `
      <div class="match-shell">
        <header class="match-header">
          <div class="match-status-dot" aria-hidden="true"></div>
          <div class="match-header-copy">
            <div class="match-status-title" data-role="match-title">対戦相手を検索中...</div>
            <div class="match-status-sub" data-role="match-sub">ARENA MATCHMAKING</div>
          </div>
        </header>

        <section class="match-stage">
          <div class="match-card match-card-rival searching" data-role="rival-card">
            <div class="match-searching-body" data-role="rival-searching">
              <div class="match-radar" data-role="match-radar" aria-hidden="true">
                <div class="radar-ring radar-r1"></div>
                <div class="radar-ring radar-r2"></div>
                <div class="radar-sweep"></div>
                <div class="radar-core"></div>
              </div>
              <div class="match-searching-label">SEARCHING OPPONENT...</div>
            </div>

            <div class="match-card-body hidden" data-role="rival-info">
              <div class="match-card-head">
                <span class="match-side-tag side-rival">OPPONENT</span>
                <div class="match-rank-wrap">
                  <span class="match-rank-pill" data-role="rival-rank">RANK A</span>
                  <span class="match-rate-text" data-role="rival-rate">RATE 1380</span>
                </div>
              </div>
              <div class="match-blader-name" data-role="rival-name">KAI_STRIKER</div>
              <div class="match-style-sub" data-role="rival-style">バランス・標準</div>
              <div class="match-parts-row" data-role="rival-slots"></div>
            </div>
          </div>

          <div class="match-vs-divider" data-role="match-vs">
            <span class="match-vs-line"></span>
            <span class="match-vs-text">VS</span>
            <span class="match-vs-line"></span>
          </div>

          <div class="match-card match-card-player">
            <div class="match-card-body">
              <div class="match-card-head">
                <span class="match-side-tag side-player">YOU</span>
                <div class="match-rank-wrap">
                  <span class="match-rank-pill" data-role="player-rank">RANK B</span>
                  <span class="match-rate-text" data-role="player-rate">RATE 1200</span>
                </div>
              </div>
              <div class="match-blader-name">PLAYER</div>
              <div class="match-style-sub" data-role="player-build">DRAKE / 低 60 / WIDE FLAT</div>
              <div class="match-parts-row" data-role="player-slots"></div>
            </div>
          </div>
        </section>

        <footer class="match-footer">
          <button type="button" class="match-cancel-btn" data-role="match-cancel">キャンセル</button>
          <div class="match-proceed-hint hidden" data-role="match-proceed">バトル開始準備完了 — タップで即開始</div>
        </footer>
      </div>
    `;

    container.appendChild(this.root);

    this.statusTextEl = this.mustQuery('[data-role="match-title"]');
    this.statusSubEl = this.mustQuery('[data-role="match-sub"]');
    this.radarEl = this.mustQuery('[data-role="match-radar"]');
    this.vsBadgeEl = this.mustQuery('[data-role="match-vs"]');
    this.cancelBtn = this.mustQuery('[data-role="match-cancel"]');
    this.proceedHintEl = this.mustQuery('[data-role="match-proceed"]');

    this.playerRankEl = this.mustQuery('[data-role="player-rank"]');
    this.playerRateEl = this.mustQuery('[data-role="player-rate"]');
    this.playerBuildEl = this.mustQuery('[data-role="player-build"]');
    this.playerSlotsEl = this.mustQuery('[data-role="player-slots"]');

    this.rivalCardEl = this.mustQuery('[data-role="rival-card"]');
    this.rivalSearchingEl = this.mustQuery('[data-role="rival-searching"]');
    this.rivalInfoEl = this.mustQuery('[data-role="rival-info"]');
    this.rivalNameEl = this.mustQuery('[data-role="rival-name"]');
    this.rivalRankEl = this.mustQuery('[data-role="rival-rank"]');
    this.rivalRateEl = this.mustQuery('[data-role="rival-rate"]');
    this.rivalStyleEl = this.mustQuery('[data-role="rival-style"]');
    this.rivalSlotsEl = this.mustQuery('[data-role="rival-slots"]');

    this.cancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.stopAndHide();
      this.callbacks.onCancel();
    });

    this.root.addEventListener('click', () => {
      if (this.stage === 'matched' && this.currentRival) {
        const rival = this.currentRival;
        this.stopAndHide();
        this.callbacks.onMatchReady(rival);
      }
    });
  }

  public start(playerSelection: LoadoutSelection): void {
    this.clearTimers();
    this.stage = 'searching';

    const snap = this.store.getSnapshot();
    this.playerRankEl.textContent = snap.rankLabel;
    this.playerRateEl.textContent = `RATE ${snap.rating}`;
    const pLoadout = resolveLoadout(playerSelection);
    const pTop = PART_DISPLAY_META[pLoadout.top.id]?.title ?? pLoadout.top.name;
    const pMid = PART_DISPLAY_META[pLoadout.mid.id]?.title ?? pLoadout.mid.name;
    const pBot = PART_DISPLAY_META[pLoadout.bottom.id]?.title ?? pLoadout.bottom.name;
    this.playerBuildEl.textContent = `${pTop} / ${pMid} / ${pBot}`;
    this.renderPartSlots(this.playerSlotsEl, playerSelection);

    this.statusTextEl.textContent = '対戦相手を検索中...';
    this.statusSubEl.textContent = 'ARENA MATCHMAKING';
    this.rivalCardEl.classList.add('searching');
    this.rivalCardEl.classList.remove('matched-pop');
    this.rivalSearchingEl.classList.remove('hidden');
    this.rivalInfoEl.classList.add('hidden');
    this.radarEl.classList.remove('hidden');
    this.vsBadgeEl.classList.remove('active');
    this.cancelBtn.classList.remove('hidden');
    this.proceedHintEl.classList.add('hidden');

    this.root.classList.remove('hidden');

    // 対戦相手を選定
    const nextRival = pickRandomRivalProfile(this.currentRival?.id);
    this.currentRival = nextRival;

    this.searchTimerId = window.setTimeout(() => {
      this.searchTimerId = null;
      this.revealMatchedRival(nextRival);
    }, SEARCH_DURATION_MS);
  }

  public stopAndHide(): void {
    this.clearTimers();
    this.stage = 'hidden';
    this.root.classList.add('hidden');
  }

  private revealMatchedRival(rival: CpuRivalProfile): void {
    if (this.stage !== 'searching') return;
    this.stage = 'matched';

    this.statusTextEl.textContent = '対戦相手が決定しました';
    this.statusSubEl.textContent = 'MATCH FOUND';

    this.rivalNameEl.textContent = rival.handle;
    this.rivalRankEl.textContent = rival.rank;
    this.rivalRateEl.textContent = `RATE ${rival.rating}`;
    this.rivalStyleEl.textContent = rival.styleLabel;
    this.renderPartSlots(this.rivalSlotsEl, rival.loadout);

    this.rivalSearchingEl.classList.add('hidden');
    this.rivalInfoEl.classList.remove('hidden');
    this.rivalCardEl.classList.remove('searching');
    this.rivalCardEl.classList.add('matched-pop');
    this.vsBadgeEl.classList.add('active');
    this.cancelBtn.classList.add('hidden');
    this.proceedHintEl.classList.remove('hidden');

    this.vsTimerId = window.setTimeout(() => {
      this.vsTimerId = null;
      if (this.stage !== 'matched') return;
      this.stopAndHide();
      this.callbacks.onMatchReady(rival);
    }, VS_DISPLAY_MS);
  }

  private renderPartSlots(host: HTMLDivElement, selection: LoadoutSelection): void {
    const loadout = resolveLoadout(selection);
    const items = [
      { cat: 'TOP', id: loadout.top.id, rarity: loadout.top.rarity, name: PART_DISPLAY_META[loadout.top.id]?.title ?? loadout.top.name },
      { cat: 'MID', id: loadout.mid.id, rarity: loadout.mid.rarity, name: PART_DISPLAY_META[loadout.mid.id]?.title ?? loadout.mid.name },
      { cat: 'BOT', id: loadout.bottom.id, rarity: loadout.bottom.rarity, name: PART_DISPLAY_META[loadout.bottom.id]?.title ?? loadout.bottom.name },
    ];
    host.innerHTML = items
      .map(
        (it) => `
          <div class="match-part-slot rarity-${it.rarity.toLowerCase()}">
            <span class="match-part-cat">${it.cat}</span>
            <span class="rarity-pill rarity-${it.rarity.toLowerCase()}">${it.rarity}</span>
            <img src="${getPartThumbUrl(it.id)}" alt="${it.name}" />
            <span class="match-part-name">${it.name}</span>
          </div>
        `,
      )
      .join('');
  }

  private clearTimers(): void {
    if (this.searchTimerId !== null) {
      window.clearTimeout(this.searchTimerId);
      this.searchTimerId = null;
    }
    if (this.vsTimerId !== null) {
      window.clearTimeout(this.vsTimerId);
      this.vsTimerId = null;
    }
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`MatchmakingOverlay element not found: ${selector}`);
    }
    return el;
  }
}
