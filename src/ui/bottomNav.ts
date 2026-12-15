export type MainTabId = 'home' | 'custom' | 'gacha';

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

    this.root.innerHTML = `
      <button type="button" class="bnav-btn active" data-tab="home">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 10.5L12 3l9 7.5" />
          <path d="M5.5 9.8V20h13V9.8" />
          <path d="M9.5 20v-5.5h5V20" />
        </svg>
        <span class="bnav-label">ホーム</span>
      </button>

      <button type="button" class="bnav-btn" data-tab="custom">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polygon points="12,2.5 20,7 20,17 12,21.5 4,17 4,7" />
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 2.5v3.2M12 18.3v3.2M4 7l2.8 1.6M17.2 15.4L20 17M20 7l-2.8 1.6M6.8 15.4L4 17" />
        </svg>
        <span class="bnav-label">カスタム</span>
      </button>

      <button type="button" class="bnav-btn" data-tab="gacha">
        <span class="bnav-indicator" aria-hidden="true"></span>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="3.5" />
          <polygon points="12,7.2 15.8,12 12,16.8 8.2,12" />
        </svg>
        <span class="bnav-label">ガチャ</span>
      </button>
    `;

    container.appendChild(this.root);

    for (const tab of ['home', 'custom', 'gacha'] as const) {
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
