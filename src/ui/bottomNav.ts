export type MainTabId = 'custom' | 'home' | 'gacha';

export interface BottomNavCallbacks {
  onSelectTab: (tab: MainTabId) => void;
}

export class BottomNav {
  private readonly root: HTMLElement;
  private readonly tabButtons: Map<MainTabId, HTMLButtonElement> = new Map();
  private activeTab: MainTabId = 'home';

  constructor(container: HTMLElement, callbacks: BottomNavCallbacks) {
    this.root = document.createElement('nav');
    this.root.className = 'bottom-nav hidden';
    this.root.setAttribute('aria-label', 'メインメニュー');

    // 左: カスタム / 中央: ホーム / 右: ガチャ
    this.root.innerHTML = `
      <button type="button" class="bnav-btn" data-tab="custom">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="12,2.5 20,7 20,17 12,21.5 4,17 4,7" />
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 2.5v3.2M12 18.3v3.2M4 7l2.8 1.6M17.2 15.4L20 17M20 7l-2.8 1.6M6.8 15.4L4 17" />
        </svg>
        <span class="bnav-label">カスタム</span>
      </button>

      <button type="button" class="bnav-btn bnav-btn-home active" data-tab="home">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <span class="bnav-home-badge" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 10.5L12 3l9 7.5" />
            <path d="M5.5 9.8V20h13V9.8" />
            <path d="M9.5 20v-5.5h5V20" />
          </svg>
        </span>
        <span class="bnav-label">ホーム</span>
      </button>

      <button type="button" class="bnav-btn" data-tab="gacha">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="12,3 20,9.5 12,21 4,9.5" />
          <polyline points="4,9.5 12,12 20,9.5" />
          <line x1="12" y1="3" x2="12" y2="21" />
        </svg>
        <span class="bnav-label">ガチャ</span>
      </button>
    `;

    container.appendChild(this.root);

    for (const tab of ['custom', 'home', 'gacha'] as const) {
      const btn = this.root.querySelector<HTMLButtonElement>(`[data-tab="${tab}"]`);
      if (!btn) continue;
      this.tabButtons.set(tab, btn);
      btn.addEventListener('click', () => {
        if (this.activeTab === tab) return;
        this.setActiveTab(tab);
        callbacks.onSelectTab(tab);
      });
    }
  }

  public setActiveTab(tab: MainTabId): void {
    this.activeTab = tab;
    for (const [id, btn] of this.tabButtons) {
      btn.classList.toggle('active', id === tab);
    }
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }
}
