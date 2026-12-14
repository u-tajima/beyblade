import { GIMMICK_META } from '../physics/gimmickSystem';
import type {
  BeyState,
  GimmickSlot,
  MacroWorldState,
  MicroContactKind,
} from '../physics/types';

export type ShootCutInRank = 'S' | 'A' | 'B' | 'C';

export interface ShootHudState {
  stage: 'idle' | 'countdown' | 'go' | 'shoot';
  /** カウントダウンテキスト ('3' | '2' | '1' | 'GO....' | 'SHOOOOT!!!' | '') */
  cueText: string;
  /** ホールド中の指スクリーン座標（本家風ランチャー＆紐ガイド表示用） */
  holdPoint: { x: number; y: number } | null;
  /** ドラッグ描画用スクリーン座標（GO....〜SHOOOOT!!! の紐引き抜き可視化） */
  dragLine: { x1: number; y1: number; x2: number; y2: number; power: number } | null;
}

export interface HudCallbacks {
  onFieldPointerDown: (clientX: number, clientY: number, pointerId: number) => void;
  onFieldPointerMove: (clientX: number, clientY: number, pointerId: number) => void;
  onFieldPointerUp: (clientX: number, clientY: number, pointerId: number) => void;
  onGimmickTrigger: (slot: GimmickSlot) => void;
  onReset: () => void;
  onOpenCustomize: () => void;
  onOpenGacha: () => void;
}

const IMPACT_LABELS: Record<MicroContactKind, string> = {
  clash: 'CLASH',
  upper: 'UPPER',
  smash: 'SMASH',
};

const FINISH_BANNER_JA: Record<string, string> = {
  burst: 'バーストフィニッシュ',
  spin: 'スピンフィニッシュ',
  over: 'オーバーフィニッシュ',
  draw: 'ドロー',
};

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly shootPad: HTMLDivElement;
  private readonly dragSvg: SVGSVGElement;
  private readonly dragLineEl: SVGLineElement;
  private readonly dragLineGlowEl: SVGLineElement;
  private readonly dragAnchorGroup: SVGGElement;
  private readonly dragHandleGroup: SVGGElement;
  private readonly dragGuideChevrons: SVGGElement;
  private readonly shootCue: HTMLDivElement;
  private readonly shootCueMain: HTMLDivElement;
  private readonly shootCueSub: HTMLDivElement;
  private readonly shootCutIn: HTMLDivElement;
  private readonly shootCutInRankEl: HTMLDivElement;
  private readonly shootCutInTitleEl: HTMLDivElement;
  private readonly shootCutInSpinEl: HTMLDivElement;

  private readonly slowVignette: HTMLDivElement;
  private readonly calloutBanner: HTMLDivElement;
  private readonly hitCounterEl: HTMLDivElement;
  private readonly playerFill: HTMLDivElement;
  private readonly cpuFill: HTMLDivElement;
  private readonly playerBurstFill: HTMLDivElement;
  private readonly cpuBurstFill: HTMLDivElement;

  private readonly readyBar: HTMLDivElement;
  private readonly readyHint: HTMLSpanElement;

  private readonly battleControls: HTMLDivElement;
  private readonly rpmArc: SVGCircleElement;
  private readonly midSkillBtn: HTMLButtonElement;
  private readonly midSkillName: HTMLSpanElement;
  private readonly midSkillDots: HTMLSpanElement;

  private readonly resultOverlay: HTMLDivElement;
  private readonly resultFinishText: HTMLDivElement;
  private readonly resultWinnerText: HTMLDivElement;
  private readonly resultRewardEl: HTMLDivElement;

  private lastPhase: MacroWorldState['phase'] | null = null;
  private lastCueText = '';
  private gimmickCalloutTimer = 0;
  private gimmickCalloutText = '';
  private gimmickCalloutKind: 'skill' | 'just' | 'shoot' = 'skill';
  private shootCutInTimer = 0;
  private totalHits = 0;

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root hidden';

    this.root.innerHTML = `
      <div class="arena-frame" aria-hidden="true"></div>
      <div class="slow-vignette" data-role="slow-vignette"></div>

      <div class="shoot-pad" data-role="shoot-pad"></div>

      <svg class="drag-overlay hidden" data-role="drag-svg" aria-hidden="true">
        <defs>
          <linearGradient id="shootDragGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="#38bdf8" />
            <stop offset="55%" stop-color="#f59e0b" />
            <stop offset="100%" stop-color="#fef08a" />
          </linearGradient>
        </defs>
        <line class="drag-line-glow" data-role="drag-line-glow" x1="0" y1="0" x2="0" y2="0" stroke="url(#shootDragGrad)" stroke-width="11" stroke-linecap="round" opacity="0.32" />
        <line class="drag-line" data-role="drag-line" x1="0" y1="0" x2="0" y2="0" stroke="url(#shootDragGrad)" stroke-width="4.5" stroke-linecap="round" stroke-dasharray="9 5" />
        <g data-role="drag-guide-chevrons" class="drag-chevrons hidden">
          <path d="M-12 0 L0 10 L12 0" fill="none" stroke="#fef08a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M-9 13 L0 21 L9 13" fill="none" stroke="#38bdf8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />
        </g>
        <g data-role="drag-anchor-group">
          <polygon points="-22,-10 22,-10 28,0 22,10 -22,10 -28,0" fill="rgba(12,24,44,0.9)" stroke="#38bdf8" stroke-width="2" />
          <circle cx="0" cy="0" r="6" fill="none" stroke="#fbbf24" stroke-width="2" />
          <line x1="-18" y1="0" x2="-9" y2="0" stroke="#38bdf8" stroke-width="2" />
          <line x1="9" y1="0" x2="18" y2="0" stroke="#38bdf8" stroke-width="2" />
        </g>
        <g data-role="drag-handle-group">
          <rect x="-26" y="-6" width="52" height="12" rx="4" fill="#0f172a" stroke="#fbbf24" stroke-width="2.4" />
          <rect x="-14" y="-2.5" width="28" height="5" rx="2" fill="#38bdf8" />
          <circle cx="0" cy="13" r="7" fill="none" stroke="#fef08a" stroke-width="2.4" />
        </g>
      </svg>

      <div class="shoot-cutin hidden" data-role="shoot-cutin" data-rank="S" aria-hidden="true">
        <div class="shoot-cutin-speedlines"></div>
        <div class="shoot-cutin-bar">
          <div class="shoot-cutin-emblem">
            <svg viewBox="0 0 40 40" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.2">
              <polygon points="20,3 35,12 35,28 20,37 5,28 5,12" />
              <circle cx="20" cy="20" r="7" />
              <path d="M20 7 L20 13 M20 27 L20 33 M8 14 L14 17 M26 23 L32 26 M32 14 L26 17 M14 23 L8 26" />
            </svg>
          </div>
          <div class="shoot-cutin-copy">
            <div class="shoot-cutin-toprow">
              <span class="shoot-cutin-rank" data-role="shoot-cutin-rank">S-RANK</span>
              <span class="shoot-cutin-spin" data-role="shoot-cutin-spin">SPIN +3.0%</span>
            </div>
            <div class="shoot-cutin-title" data-role="shoot-cutin-title">X-PERFECT SHOOOOT!!</div>
          </div>
        </div>
      </div>

      <div class="shoot-cue hidden" data-role="shoot-cue">
        <div class="shoot-cue-main" data-role="shoot-cue-main">3</div>
        <div class="shoot-cue-sub" data-role="shoot-cue-sub">HOLD</div>
      </div>

      <header class="hud-top">
        <div class="gauge-group gauge-player">
          <div class="gauge-head">
            <span class="gauge-dot dot-player"></span>
            <span class="gauge-label">YOU</span>
          </div>
          <div class="gauge-track">
            <div class="gauge-fill fill-player" data-role="player-fill"></div>
          </div>
          <div class="burst-track">
            <div class="burst-fill burst-player" data-role="player-burst"></div>
          </div>
        </div>
        <div class="vs-stack">
          <div class="gauge-vs">VS</div>
          <div class="hit-counter hidden" data-role="hit-counter">HIT 0</div>
        </div>
        <div class="gauge-group gauge-cpu">
          <div class="gauge-head gauge-head-right">
            <span class="gauge-label">CPU</span>
            <span class="gauge-dot dot-cpu"></span>
          </div>
          <div class="gauge-track">
            <div class="gauge-fill fill-cpu" data-role="cpu-fill"></div>
          </div>
          <div class="burst-track">
            <div class="burst-fill burst-cpu" data-role="cpu-burst"></div>
          </div>
        </div>
      </header>

      <div class="callout-banner" data-role="callout-banner"></div>

      <div class="result-overlay hidden" data-role="result-overlay">
        <div class="result-stage">
          <div class="result-ribbon" data-role="result-finish">バーストフィニッシュ</div>
          <div class="result-winner" data-role="result-winner">WINNER</div>
          <div class="result-reward" data-role="result-reward">
            <svg viewBox="0 0 20 20" width="15" height="15" fill="none" aria-hidden="true">
              <circle cx="10" cy="10" r="8" fill="#fbbf24" stroke="#fef08a" stroke-width="1.5" />
              <polygon points="10,4.5 13.5,10 10,15.5 6.5,10" fill="#78350f" />
            </svg>
            <span data-role="result-reward-text">+180 COIN</span>
          </div>
          <div class="result-actions">
            <button type="button" class="cyber-btn-secondary" data-role="result-custom-btn">CUSTOM</button>
            <button type="button" class="cyber-btn-gacha" data-role="result-gacha-btn">GACHA</button>
            <button type="button" class="confirm-btn result-rematch-btn" data-role="rematch-btn">REMATCH</button>
          </div>
        </div>
      </div>

      <footer class="hud-bottom">
        <div class="ready-bar" data-role="ready-bar">
          <button type="button" class="mini-custom-btn" data-role="open-custom-btn">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>CUSTOM</span>
          </button>
          <div class="ready-prompt">
            <span class="prompt-pulse" aria-hidden="true"></span>
            <span class="ready-hint" data-role="ready-hint">スタジアム長押し → GOで下へ弾く</span>
          </div>
        </div>

        <div class="battle-controls hidden" data-role="battle-controls">
          <div class="rpm-dial" aria-hidden="true">
            <svg viewBox="0 0 56 56" width="52" height="52">
              <circle cx="28" cy="28" r="22" fill="rgba(10,18,34,0.78)" stroke="rgba(56,189,248,0.22)" stroke-width="4" />
              <circle
                cx="28"
                cy="28"
                r="22"
                fill="none"
                stroke="#38bdf8"
                stroke-width="4"
                stroke-linecap="round"
                stroke-dasharray="138.2"
                stroke-dashoffset="0"
                transform="rotate(-90 28 28)"
                data-role="rpm-arc"
              />
              <circle cx="28" cy="28" r="10" fill="none" stroke="rgba(255,140,66,0.55)" stroke-width="1.5" />
            </svg>
          </div>

          <button type="button" class="skill-btn skill-mid skill-single" data-role="mid-skill-btn">
            <span class="skill-icon-bolt" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
                <polygon points="13 2 3 14 11 14 10 22 21 10 13 10 13 2" />
              </svg>
            </span>
            <span class="skill-tag">MID SKILL</span>
            <span class="skill-name" data-role="mid-skill-name">反撃カウンター</span>
            <span class="skill-dots" data-role="mid-skill-dots"></span>
          </button>

          <button type="button" class="reset-fab" data-role="reset-btn" aria-label="Reset">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
          </button>
        </div>
      </footer>
    `;

    container.appendChild(this.root);

    this.shootPad = this.mustQuery<HTMLDivElement>('[data-role="shoot-pad"]');
    this.dragSvg = this.mustQuery<SVGSVGElement>('[data-role="drag-svg"]');
    this.dragLineEl = this.mustQuery<SVGLineElement>('[data-role="drag-line"]');
    this.dragLineGlowEl = this.mustQuery<SVGLineElement>('[data-role="drag-line-glow"]');
    this.dragAnchorGroup = this.mustQuery<SVGGElement>('[data-role="drag-anchor-group"]');
    this.dragHandleGroup = this.mustQuery<SVGGElement>('[data-role="drag-handle-group"]');
    this.dragGuideChevrons = this.mustQuery<SVGGElement>('[data-role="drag-guide-chevrons"]');
    this.shootCue = this.mustQuery<HTMLDivElement>('[data-role="shoot-cue"]');
    this.shootCueMain = this.mustQuery<HTMLDivElement>('[data-role="shoot-cue-main"]');
    this.shootCueSub = this.mustQuery<HTMLDivElement>('[data-role="shoot-cue-sub"]');
    this.shootCutIn = this.mustQuery<HTMLDivElement>('[data-role="shoot-cutin"]');
    this.shootCutInRankEl = this.mustQuery<HTMLDivElement>('[data-role="shoot-cutin-rank"]');
    this.shootCutInTitleEl = this.mustQuery<HTMLDivElement>('[data-role="shoot-cutin-title"]');
    this.shootCutInSpinEl = this.mustQuery<HTMLDivElement>('[data-role="shoot-cutin-spin"]');

    this.slowVignette = this.mustQuery<HTMLDivElement>('[data-role="slow-vignette"]');
    this.calloutBanner = this.mustQuery<HTMLDivElement>('[data-role="callout-banner"]');
    this.hitCounterEl = this.mustQuery<HTMLDivElement>('[data-role="hit-counter"]');
    this.playerFill = this.mustQuery<HTMLDivElement>('[data-role="player-fill"]');
    this.cpuFill = this.mustQuery<HTMLDivElement>('[data-role="cpu-fill"]');
    this.playerBurstFill = this.mustQuery<HTMLDivElement>('[data-role="player-burst"]');
    this.cpuBurstFill = this.mustQuery<HTMLDivElement>('[data-role="cpu-burst"]');

    this.readyBar = this.mustQuery<HTMLDivElement>('[data-role="ready-bar"]');
    this.readyHint = this.mustQuery<HTMLSpanElement>('[data-role="ready-hint"]');

    this.battleControls = this.mustQuery<HTMLDivElement>('[data-role="battle-controls"]');
    this.rpmArc = this.mustQuery<SVGCircleElement>('[data-role="rpm-arc"]');
    this.midSkillBtn = this.mustQuery<HTMLButtonElement>('[data-role="mid-skill-btn"]');
    this.midSkillName = this.mustQuery<HTMLSpanElement>('[data-role="mid-skill-name"]');
    this.midSkillDots = this.mustQuery<HTMLSpanElement>('[data-role="mid-skill-dots"]');

    this.resultOverlay = this.mustQuery<HTMLDivElement>('[data-role="result-overlay"]');
    this.resultFinishText = this.mustQuery<HTMLDivElement>('[data-role="result-finish"]');
    this.resultWinnerText = this.mustQuery<HTMLDivElement>('[data-role="result-winner"]');
    this.resultRewardEl = this.mustQuery<HTMLDivElement>('[data-role="result-reward-text"]');

    // スタジアム長押し＆下ドラッグ入力のポインターイベント
    this.shootPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try {
        this.shootPad.setPointerCapture(e.pointerId);
      } catch (err) {
        console.warn('setPointerCapture skipped:', err);
      }
      callbacks.onFieldPointerDown(e.clientX, e.clientY, e.pointerId);
    });
    this.shootPad.addEventListener('pointermove', (e) => {
      callbacks.onFieldPointerMove(e.clientX, e.clientY, e.pointerId);
    });
    const finishPointer = (e: PointerEvent): void => {
      try {
        if (this.shootPad.hasPointerCapture(e.pointerId)) {
          this.shootPad.releasePointerCapture(e.pointerId);
        }
      } catch (err) {
        console.warn('releasePointerCapture skipped:', err);
      }
      callbacks.onFieldPointerUp(e.clientX, e.clientY, e.pointerId);
    };
    this.shootPad.addEventListener('pointerup', finishPointer);
    this.shootPad.addEventListener('pointercancel', finishPointer);

    this.mustQuery<HTMLButtonElement>('[data-role="open-custom-btn"]').addEventListener(
      'click',
      () => callbacks.onOpenCustomize(),
    );

    this.midSkillBtn.addEventListener('click', () => {
      callbacks.onGimmickTrigger('mid');
    });

    this.mustQuery<HTMLButtonElement>('[data-role="reset-btn"]').addEventListener(
      'click',
      () => callbacks.onReset(),
    );

    this.mustQuery<HTMLButtonElement>('[data-role="rematch-btn"]').addEventListener(
      'click',
      () => callbacks.onReset(),
    );

    this.mustQuery<HTMLButtonElement>('[data-role="result-custom-btn"]').addEventListener(
      'click',
      () => callbacks.onOpenCustomize(),
    );

    this.mustQuery<HTMLButtonElement>('[data-role="result-gacha-btn"]').addEventListener(
      'click',
      () => callbacks.onOpenGacha(),
    );
  }

  public setBattleRewardCoins(rewardCoins: number, totalCoins: number): void {
    this.resultRewardEl.textContent = `+${rewardCoins} COIN（所持 ${totalCoins.toLocaleString()}）`;
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  public triggerShootCutIn(
    rank: ShootCutInRank,
    title: string,
    omegaBonusRatio: number,
  ): void {
    const pct = (omegaBonusRatio * 100).toFixed(1);
    if (rank === 'C') {
      this.gimmickCalloutText = `${title}  +${pct}%`;
      this.gimmickCalloutKind = 'shoot';
      this.gimmickCalloutTimer = 0.78;
      this.shootCutInTimer = 0;
      this.shootCutIn.classList.add('hidden');
      return;
    }

    const rankTag =
      rank === 'S' ? 'S-RANK' : rank === 'A' ? 'A-RANK' : 'B-RANK';
    this.shootCutIn.dataset.rank = rank;
    this.shootCutInRankEl.textContent = rankTag;
    this.shootCutInTitleEl.textContent = title;
    this.shootCutInSpinEl.textContent = `SPIN +${pct}%`;
    this.shootCutIn.classList.remove('hidden', 'active');
    void this.shootCutIn.offsetWidth;
    this.shootCutIn.classList.add('active');
    this.shootCutInTimer = rank === 'S' ? 1.05 : rank === 'A' ? 0.92 : 0.78;
  }

  public resetHitCounter(): void {
    this.totalHits = 0;
    this.hitCounterEl.classList.add('hidden');
  }

  public sync(
    state: Readonly<MacroWorldState>,
    rawDt: number,
    shootHud: Readonly<ShootHudState>,
  ): void {
    const [player, cpu] = state.beys;
    const pRatio =
      player.isOut || player.isBursted
        ? 0
        : Math.max(0, Math.min(1, player.omega / Math.max(1, player.maxOmega)));
    const cRatio =
      cpu.isOut || cpu.isBursted
        ? 0
        : Math.max(0, Math.min(1, cpu.omega / Math.max(1, cpu.maxOmega)));

    const pBurst = Math.max(
      0,
      Math.min(1, player.burstDamage / Math.max(1, player.burstResistance)),
    );
    const cBurst = Math.max(
      0,
      Math.min(1, cpu.burstDamage / Math.max(1, cpu.burstResistance)),
    );

    this.playerFill.style.transform = `scaleX(${pRatio.toFixed(3)})`;
    this.cpuFill.style.transform = `scaleX(${cRatio.toFixed(3)})`;
    this.playerBurstFill.style.transform = `scaleX(${pBurst.toFixed(3)})`;
    this.cpuBurstFill.style.transform = `scaleX(${cBurst.toFixed(3)})`;

    const circumference = 138.2;
    this.rpmArc.style.strokeDashoffset = (circumference * (1 - pRatio)).toFixed(1);

    // 衝突カウンター更新
    if (state.phase === 'running' && state.recentCollisions.length > 0) {
      this.totalHits += state.recentCollisions.length;
      this.hitCounterEl.textContent = `HIT ${this.totalHits}`;
      this.hitCounterEl.classList.remove('hidden');
    }

    // ギミック発動＆X-DASH コールアウト検出
    for (const ev of state.recentGimmicks) {
      this.gimmickCalloutText = ev.beyId === 'player' ? ev.label : `CPU ${ev.label}`;
      this.gimmickCalloutKind = ev.isJust ? 'just' : 'skill';
      this.gimmickCalloutTimer = 0.95;
    }
    for (const act of state.recentActions) {
      if (act.type === 'xdash_start') {
        this.gimmickCalloutText =
          act.beyId === 'player' ? 'X-DASH!!' : 'CPU X-DASH!!';
        this.gimmickCalloutKind = 'just';
        this.gimmickCalloutTimer = 0.85;
      }
    }
    if (this.gimmickCalloutTimer > 0) {
      this.gimmickCalloutTimer = Math.max(0, this.gimmickCalloutTimer - rawDt);
    }
    if (this.shootCutInTimer > 0) {
      this.shootCutInTimer = Math.max(0, this.shootCutInTimer - rawDt);
      if (this.shootCutInTimer === 0) {
        this.shootCutIn.classList.add('hidden');
        this.shootCutIn.classList.remove('active');
      }
    }

    // スローモーション中のビネット強度
    this.slowVignette.style.opacity = state.micro.active
      ? (state.micro.zoomWeight * 0.85).toFixed(2)
      : '0';

    // 3, 2, 1, GO...., SHOOOOT!!! カウントダウン＆ランチャー紐ガイド更新
    if (state.phase === 'ready' && shootHud.stage !== 'idle') {
      this.shootCue.classList.remove('hidden');
      this.shootCue.dataset.stage = shootHud.stage;
      if (shootHud.cueText !== this.lastCueText) {
        const isDotProgress =
          this.lastCueText.startsWith('GO') && shootHud.cueText.startsWith('GO');
        this.lastCueText = shootHud.cueText;
        this.shootCueMain.textContent = shootHud.cueText;
        if (!isDotProgress) {
          this.shootCueMain.classList.remove('pop');
          void this.shootCueMain.offsetWidth;
          this.shootCueMain.classList.add('pop');
        }
      }
      if (shootHud.stage === 'shoot') {
        this.shootCueSub.textContent = '今だ！紐を下へ一気に引き抜け!!';
        this.readyHint.textContent = 'SHOOOOT!!! 紐を下へ一気に引け!!';
      } else if (shootHud.stage === 'go') {
        this.shootCueSub.textContent = 'ためて… 次の SHOOOOT で紐を引く！';
        this.readyHint.textContent = 'GO.... 次の拍で紐を下へ一気に引く！';
      } else {
        this.shootCueSub.textContent = 'ランチャー装着中・長押しキープ';
        this.readyHint.textContent = '離さずに GO.... → SHOOOOT を待て';
      }
    } else {
      this.shootCue.classList.add('hidden');
      this.lastCueText = '';
      this.readyHint.textContent = '長押し 3・2・1・GO.... → 紐を下へ引く';
    }

    // 本家風ランチャーアンカー＆伸びる紐＋T字プルハンドル描画
    if (state.phase === 'ready' && (shootHud.dragLine || shootHud.holdPoint)) {
      this.dragSvg.classList.remove('hidden');
      const d = shootHud.dragLine;
      const h = shootHud.holdPoint;
      const x1 = d ? d.x1 : h ? h.x : 0;
      const y1 = d ? d.y1 : h ? h.y : 0;
      const inviteOffset =
        shootHud.stage === 'shoot' ? 78 : shootHud.stage === 'go' ? 62 : 38;
      const x2 = d ? d.x2 : x1;
      const y2 = d ? d.y2 : y1 + inviteOffset;

      this.dragLineEl.setAttribute('x1', x1.toFixed(1));
      this.dragLineEl.setAttribute('y1', y1.toFixed(1));
      this.dragLineEl.setAttribute('x2', x2.toFixed(1));
      this.dragLineEl.setAttribute('y2', y2.toFixed(1));
      this.dragLineGlowEl.setAttribute('x1', x1.toFixed(1));
      this.dragLineGlowEl.setAttribute('y1', y1.toFixed(1));
      this.dragLineGlowEl.setAttribute('x2', x2.toFixed(1));
      this.dragLineGlowEl.setAttribute('y2', y2.toFixed(1));
      this.dragAnchorGroup.setAttribute(
        'transform',
        `translate(${x1.toFixed(1)} ${y1.toFixed(1)})`,
      );
      const angleDeg = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI - 90;
      this.dragHandleGroup.setAttribute(
        'transform',
        `translate(${x2.toFixed(1)} ${y2.toFixed(1)}) rotate(${angleDeg.toFixed(1)})`,
      );

      const showChevrons =
        !d && (shootHud.stage === 'go' || shootHud.stage === 'shoot');
      this.dragGuideChevrons.classList.toggle('hidden', !showChevrons);
      if (showChevrons) {
        this.dragGuideChevrons.setAttribute(
          'transform',
          `translate(${x1.toFixed(1)} ${(y1 + inviteOffset + 26).toFixed(1)})`,
        );
      }
    } else {
      this.dragSvg.classList.add('hidden');
    }

    // コールアウトバナー（シュート／ギミック優先 → 衝突種別）
    if (this.gimmickCalloutTimer > 0) {
      this.calloutBanner.textContent = this.gimmickCalloutText;
      this.calloutBanner.dataset.kind = this.gimmickCalloutKind;
      this.calloutBanner.style.opacity = Math.min(1, this.gimmickCalloutTimer / 0.3).toFixed(2);
    } else if (
      state.phase === 'running' &&
      state.micro.lastKind &&
      state.micro.sinceImpactSec < 0.72
    ) {
      const fade = Math.max(0, 1 - state.micro.sinceImpactSec / 0.72);
      this.calloutBanner.textContent = IMPACT_LABELS[state.micro.lastKind];
      this.calloutBanner.dataset.kind = state.micro.lastKind;
      this.calloutBanner.style.opacity = fade.toFixed(2);
    } else {
      this.calloutBanner.style.opacity = '0';
    }

    // バトル中の中段切り札スキルボタン状態同期（下段は物理特性のみ・技なし）
    if (state.phase === 'running') {
      this.syncSkillButton(
        this.midSkillBtn,
        this.midSkillName,
        this.midSkillDots,
        player,
        'mid',
        state.micro.active,
      );
    }

    if (state.phase === this.lastPhase) return;
    this.lastPhase = state.phase;

    if (state.phase === 'ready') {
      this.shootPad.classList.remove('hidden');
      this.readyBar.classList.remove('hidden');
      this.battleControls.classList.add('hidden');
      this.resultOverlay.classList.add('hidden');
      this.resetHitCounter();
    } else if (state.phase === 'running') {
      this.shootPad.classList.add('hidden');
      this.readyBar.classList.add('hidden');
      this.battleControls.classList.remove('hidden');
      this.resultOverlay.classList.add('hidden');
    } else {
      this.shootPad.classList.add('hidden');
      this.readyBar.classList.add('hidden');
      this.battleControls.classList.add('hidden');
      this.resultOverlay.classList.remove('hidden');

      const { winner, finishType } = state.result;
      this.resultFinishText.textContent =
        FINISH_BANNER_JA[finishType] ?? 'フィニッシュ';
      this.resultFinishText.dataset.finish = finishType;

      if (winner === 'player') {
        this.resultWinnerText.textContent = 'WINNER';
        this.resultWinnerText.dataset.outcome = 'win';
      } else if (winner === 'cpu') {
        this.resultWinnerText.textContent = 'DEFEAT';
        this.resultWinnerText.dataset.outcome = 'lose';
      } else {
        this.resultWinnerText.textContent = 'DRAW';
        this.resultWinnerText.dataset.outcome = 'draw';
      }
    }
  }

  private syncSkillButton(
    btn: HTMLButtonElement,
    nameEl: HTMLSpanElement,
    dotsEl: HTMLSpanElement,
    player: Readonly<BeyState>,
    slot: GimmickSlot,
    isSlowWindow: boolean,
  ): void {
    const st = player.gimmicks[slot];
    const meta = GIMMICK_META[st.gimmickId];
    const isActive = st.activeTimer > 0;
    const onCooldown = st.cooldownTimer > 0;
    const depleted = st.usesLeft <= 0 || st.gimmickId === 'none';
    const disabled =
      depleted ||
      onCooldown ||
      isActive ||
      player.isOut ||
      player.isStopped ||
      player.isBursted ||
      player.isCollapsing;

    const isJustChance =
      !disabled &&
      ((st.gimmickId === 'counter_burst' && isSlowWindow) ||
        (st.gimmickId === 'iron_guard' &&
          (Math.hypot(player.pos.x, player.pos.z) > 3.8 ||
            player.knockbackTimer > 0)));

    btn.disabled = disabled;
    btn.classList.toggle('is-active', isActive);
    btn.classList.toggle('is-just', isJustChance);
    btn.classList.toggle('is-depleted', depleted);

    if (depleted) {
      nameEl.textContent = '使用済み';
    } else if (isActive) {
      nameEl.textContent = `${meta.nameJa} 発動中`;
    } else if (isJustChance) {
      nameEl.textContent = `今だ！${meta.nameJa}!!`;
    } else {
      nameEl.textContent = meta.nameJa;
    }

    let dotsHtml = '';
    for (let i = 0; i < st.maxUses; i += 1) {
      dotsHtml += `<span class="use-dot${i < st.usesLeft ? ' filled' : ''}"></span>`;
    }
    dotsEl.innerHTML = dotsHtml;
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`HUD element not found: ${selector}`);
    }
    return el;
  }
}
