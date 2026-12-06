import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { GameApiService, AppSettings } from '../services/game-api.service';
import { RandomizerService, RollSnapshot } from '../services/randomizer.service';
import { AudioService } from '../services/audio.service';
import { AssetsManifest, GamePlatform, StorageFormat } from './models';

// ---------- Electron bridge ----------
interface ElectronAppInfo {
  name: string;
  version: string;
  electron: string;
  author?: string;
}

interface RandomizerBridge {
  isDesktop: boolean;
  openRouletteFolder(): Promise<string>;
  openPlatformsFolder(): Promise<string>;
  getAppInfo?(): Promise<ElectronAppInfo>;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
}

declare global {
  interface Window { randomizer?: RandomizerBridge; }
}

// ---------- типы / константы ----------
type SectionId = 'assets' | 'editor' | 'history' | 'sound' | 'theme';
type Theme = 'default' | 'green' | 'purple' | 'black' | 'orange' | 'red' | 'gray';

const ACCORDION_KEY = 'randomizer:accordion';
const CAROUSEL_KEY = 'randomizer:carousel';
const THEME_KEY = 'randomizer:theme';
const SPIN_KEY = 'randomizer:spinDuration';
const EXCLUDE_KEY = 'randomizer:excludeLast';

const THEMES: Theme[] = ['default', 'green', 'purple', 'black', 'orange', 'red', 'gray'];

function readAccordionState(): Record<SectionId, boolean> {
  const defaults: Record<SectionId, boolean> = {
    assets: false, editor: true, history: false, sound: false, theme: false
  };
  try {
    const raw = localStorage.getItem(ACCORDION_KEY);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch { return defaults; }
}

function readCarouselPref(): boolean {
  try { return localStorage.getItem(CAROUSEL_KEY) !== '0'; } catch { return true; }
}

function readThemePref(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return THEMES.includes(t as Theme) ? (t as Theme) : 'default';
  } catch { return 'default'; }
}

function readSpinDuration(): number {
  try {
    const v = Number(localStorage.getItem(SPIN_KEY));
    if (Number.isFinite(v) && v >= 1000 && v <= 120000) return v;
  } catch { /* частный режим */ }
  return 5000;
}

function readExcludePref(): boolean {
  try { return localStorage.getItem(EXCLUDE_KEY) === '1'; } catch { return false; }
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit, OnDestroy {
  // ---------- зависимости ----------
  private readonly api = inject(GameApiService);
  private readonly randomizer = inject(RandomizerService);
  readonly audio = inject(AudioService);

  // ---------- таймеры / защита от гонок ----------
  private spinTimeout: ReturnType<typeof setTimeout> | null = null;
  private loadSeq = 0;
  private unsubEvents: (() => void) | null = null;
  private rollsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingRolls: { id: string; snap: RollSnapshot } | null = null;
  private settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSettings: AppSettings = {};
  private readonly flushRollsOnUnload = () => this.flushRollsSave();
  private readonly flushSettingsOnUnload = () => this.flushSettingsSave();

  // ---------- состояние бэкенда ----------
  readonly platforms = signal<GamePlatform[]>([]);
  readonly selectedPlatform = signal<string | null>(null);
  readonly storageFormat = signal<StorageFormat>('json');

  // ---------- ресурсы рулетки ----------
  readonly assets = signal<AssetsManifest | null>(null);
  readonly bgFile = signal<string | null>(null);

  // ---------- ui ----------
  readonly newItem = signal('');
  readonly result = signal<string | null>(null);
  readonly isSpinning = signal(false);
  readonly excludeLast = signal(readExcludePref());
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly dirty = signal(false);
  readonly savedAt = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly serverUpdated = signal(false);

  // ---------- настройки прокрутки: 1 с … 2 мин (восстанавливается) ----------
  readonly spinMinMs = 1000;
  readonly spinMaxMs = 120000;
  readonly spinDurationMs = signal(readSpinDuration());

  // ---------- карусель: случайные «прошлые/следующие» ----------
  readonly carouselEnabled = signal(readCarouselPref());
  readonly sidePrev = signal<string[]>([]);
  readonly sideNext = signal<string[]>([]);
  private lastSideValues: string[] = [];

  // ---------- палитра ----------
  readonly themes = THEMES;
  readonly theme = signal<Theme>(readThemePref());
  readonly themeLabels: Record<Theme, string> = {
    default: 'Стандарт', green: 'Зелёная', purple: 'Фиолетовая',
    black: 'Чёрная', orange: 'Оранжевая', red: 'Красная', gray: 'Серая'
  };

  // ---------- аккордеоны ----------
  readonly expanded = signal<Record<SectionId, boolean>>(readAccordionState());

  // ---------- информация о приложении (необязательно) ----------
  readonly appInfo = signal<ElectronAppInfo | null>(null);

  // ---------- из сервисов ----------
  readonly items = this.randomizer.items;
  readonly history = this.randomizer.history;
  readonly volume = this.audio.volume;

  readonly isDesktop = typeof window !== 'undefined' && !!window.randomizer?.isDesktop;

  // ---------- computed ----------
  readonly currentPlatform = computed(
    () => this.platforms().find(p => p.id === this.selectedPlatform()) ?? null
  );
  readonly selectedPlatformIndex = computed(() =>
    this.platforms().findIndex(p => p.id === this.selectedPlatform())
  );
  readonly selectedIcon = computed(() => this.iconFor(this.selectedPlatformIndex()));
  readonly canPick = computed(
    () => this.items().length > 0 && !this.isSpinning() && !this.loading()
  );

  // слоты карусели — случайные значения (не реальная очередь/история)
  readonly prevSlots = computed<string[]>(() => this.carouselEnabled() ? this.sidePrev() : []);
  readonly nextSlots = computed<string[]>(() => this.carouselEnabled() ? this.sideNext() : []);

  readonly assetsSummary = computed(() => {
    const a = this.assets();
    if (!a) return 'не просканировано';
    const plat = a.platformCount ?? this.platforms().length;
    return `${a.music.length} муз. · ${a.stopSounds.length} стоп-зв. · ${a.icons.length} икон. · ${a.backgrounds.length} фонов · ${plat} платформ`;
  });
  readonly musicCount = computed(() => this.assets()?.music.length ?? 0);
  readonly stopSoundsCount = computed(() => this.assets()?.stopSounds.length ?? 0);
  readonly iconCount = computed(() => this.assets()?.icons.length ?? 0);
  readonly bgCount = computed(() => this.assets()?.backgrounds.length ?? 0);
  readonly hasStopSound = computed(() => (this.assets()?.stopSounds.length ?? 0) > 0);
  readonly musicMeta = computed(() => {
    const n = this.musicCount();
    return n ? ` · ${n} трек(ов)` : '';
  });
  readonly stopMeta = computed(() => {
    const n = this.stopSoundsCount();
    return n ? ` · ${n} стоп-зв.` : '';
  });

  readonly resultBackground = computed(() => {
    const file = this.bgFile();
    return file
      ? `linear-gradient(var(--overlay), var(--overlay)), url('/roulette/${encodeURIComponent(file)}')`
      : null;
  });

  // ================= lifecycle =================
  ngOnInit(): void {
    this.applyTheme(this.theme());

    this.api.getPlatforms().subscribe({
      next: platforms => {
        this.platforms.set(platforms);
        if (platforms.length) this.selectPlatform(platforms[0].id);
      },
      error: () => this.error.set('Бэкенд недоступен. Сначала запустите «npm run server».')
    });

    this.loadAssets();

    this.unsubEvents = this.api.onServerEvents({
      platforms: () => this.refreshPlatforms(),
      list: id => this.onServerListChanged(id)
    });

    // значения с сервера имеют приоритет над локальным кэшем
    this.api.getSettings().subscribe({
      next: s => {
        const t = s?.theme;
        if (THEMES.includes(t as Theme) && t !== this.theme()) {
          this.setTheme(t as Theme, { persist: false });
        }
        const v = s?.volume;
        if (typeof v === 'number' && v >= 0 && v <= 100 && v !== this.audio.volume()) {
          this.audio.setVolume(v);
        }
        const d = s?.spinDuration;
        if (typeof d === 'number' && d >= this.spinMinMs && d <= this.spinMaxMs && d !== this.spinDurationMs()) {
          this.spinDurationMs.set(d);
          try { localStorage.setItem(SPIN_KEY, String(d)); } catch { /* частный режим */ }
        }
        if (typeof s?.carousel === 'boolean' && s.carousel !== this.carouselEnabled()) {
          this.carouselEnabled.set(s.carousel);
          try { localStorage.setItem(CAROUSEL_KEY, s.carousel ? '1' : '0'); } catch { /* частный режим */ }
          if (s.carousel) this.refreshSideSlots(this.result());
        }
        if (typeof s?.excludeLast === 'boolean' && s.excludeLast !== this.excludeLast()) {
          this.excludeLast.set(s.excludeLast);
          try { localStorage.setItem(EXCLUDE_KEY, s.excludeLast ? '1' : '0'); } catch { /* частный режим */ }
          this.randomizer.refreshQueue(this.excludeLast());
        }
      },
      error: () => { /* бэкенд недоступен — работают значения из localStorage */ }
    });

    // сохранение состояния прокруток: сервис -> PUT /api/rolls (с задержкой)
    this.randomizer.setPersistSink((id, snap) => this.queueRollsSave(id, snap));
    window.addEventListener('beforeunload', this.flushRollsOnUnload);
    window.addEventListener('beforeunload', this.flushSettingsOnUnload);

    window.randomizer?.getAppInfo?.()
      .then(info => this.appInfo.set(info))
      .catch(() => { /* обработчик не добавлен — не критично */ });
  }

  ngOnDestroy(): void {
    window.removeEventListener('beforeunload', this.flushRollsOnUnload);
    window.removeEventListener('beforeunload', this.flushSettingsOnUnload);
    this.flushSettingsSave();
    this.flushRollsSave();
    this.stopSpin();
    this.unsubEvents?.();
  }

  // ================= окно (Electron) =================
  minimizeWindow(): void { window.randomizer?.minimize(); }
  toggleMaximizeWindow(): void { window.randomizer?.toggleMaximize(); }
  closeWindow(): void { window.randomizer?.close(); }

  // ================= аккордеоны =================
  isExpanded(section: SectionId): boolean {
    return !!this.expanded()[section];
  }

  toggleSection(section: SectionId): void {
    this.expanded.update(map => {
      const next = { ...map, [section]: !map[section] };
      try { localStorage.setItem(ACCORDION_KEY, JSON.stringify(next)); } catch { /* частный режим */ }
      return next;
    });
  }

  // ================= палитра =================
  setTheme(t: Theme, opts: { persist?: boolean } = {}): void {
    const persist = opts.persist ?? true;
    this.theme.set(t);
    try { localStorage.setItem(THEME_KEY, t); } catch { /* частный режим */ }
    this.applyTheme(t);
    if (persist) this.queueSettingsSave({ theme: t });
  }

  themeLabel(t: Theme): string {
    return this.themeLabels[t] ?? t;
  }

  private applyTheme(t: Theme): void {
    document.documentElement.setAttribute('data-theme', t);
  }

  // ================= ресурсы рулетки =================
  loadAssets(): void {
    this.api.getAssets().subscribe({
      next: manifest => {
        this.assets.set(manifest);
        this.rotateBackground();
      },
      error: () => { /* баннер ошибки уже показан запросом платформ */ }
    });
  }

  /** RuletIco1 → первая платформа, RuletIco2 → вторая, … */
  iconFor(index: number): string | null {
    const icons = this.assets()?.icons ?? [];
    return icons[index] ? `/roulette/${encodeURIComponent(icons[index])}` : null;
  }

  private rotateBackground(): void {
    const backgrounds = this.assets()?.backgrounds ?? [];
    this.bgFile.set(backgrounds.length
      ? backgrounds[Math.floor(Math.random() * backgrounds.length)]
      : null);
  }

  openRouletteFolder(): void {
    void window.randomizer?.openRouletteFolder();
  }

  openPlatformsFolder(): void {
    void window.randomizer?.openPlatformsFolder();
  }

  // ================= платформа / список =================
  selectPlatform(id: string): void {
    if (this.selectedPlatform() === id) return;
    this.flushRollsSave();          // сначала выгрузить состояние СТАРОЙ платформы
    this.stopSpin();                // прервать прокрутку (незавершённый тик уже сохранён)
    this.selectedPlatform.set(id);
    this.result.set(null);
    this.rotateBackground();
    this.loadList();
  }

  reload(): void {
    this.serverUpdated.set(false);
    this.loadList();
  }

  private loadList(): void {
    const id = this.selectedPlatform();
    if (!id) return;

    const seq = ++this.loadSeq;
    this.loading.set(true);
    this.error.set(null);
    this.dirty.set(false);
    this.savedAt.set(null);

    this.api.getList(id, this.storageFormat()).subscribe({
      next: list => {
        if (seq !== this.loadSeq) return; // устаревший ответ
        // persist=false: снимок ниже сам займётся сохранением
        this.randomizer.setItems(list.items, this.excludeLast(), false);
        this.api.getRolls(id).subscribe({
          next: serverSnap => {
            if (seq !== this.loadSeq) return;
            const snap = this.randomizer.loadSnapshot(id, serverSnap, this.excludeLast());
            this.result.set(snap?.lastShown ?? null);
            this.refreshSideSlots(this.result());
            this.loading.set(false);
          },
          error: () => {
            if (seq !== this.loadSeq) return;
            const snap = this.randomizer.restore(id, this.excludeLast());
            this.result.set(snap?.lastShown ?? null);
            this.refreshSideSlots(this.result());
            this.loading.set(false);
          }
        });
      },
      error: () => {
        if (seq !== this.loadSeq) return;
        this.error.set('Не удалось загрузить список игр с бэкенда.');
        this.loading.set(false);
      }
    });
  }

  setFormat(format: StorageFormat): void {
    this.storageFormat.set(format);
  }

  save(): void {
    const id = this.selectedPlatform();
    if (!id || this.saving()) return;

    this.saving.set(true);
    this.error.set(null);

    this.api.saveList(id, this.items(), this.storageFormat()).subscribe({
      next: () => {
        this.saving.set(false);
        this.dirty.set(false);
        this.savedAt.set(new Date().toLocaleTimeString());
      },
      error: () => {
        this.saving.set(false);
        this.error.set('Не удалось сохранить список.');
      }
    });
  }

  // ================= SSE =================
  private refreshPlatforms(): void {
    this.api.getPlatforms().subscribe(platforms => {
      this.platforms.set(platforms);
      if (!platforms.length) { this.selectedPlatform.set(null); return; }
      const stillThere = platforms.some(p => p.id === this.selectedPlatform());
      if (!stillThere) this.selectPlatform(platforms[0].id);
    });
  }

  private onServerListChanged(id: string): void {
    if (id !== this.selectedPlatform()) return;
    if (this.dirty() || this.isSpinning()) {
      this.serverUpdated.set(true);   // не затираем несохранённые правки / идущую прокрутку
    } else {
      this.loadList();
    }
  }

  // ================= сохранение состояния прокруток =================
  private queueRollsSave(id: string, snap: RollSnapshot): void {
    this.pendingRolls = { id, snap };
    if (this.rollsSaveTimer) return;            // один таймер, побеждает последний снимок
    this.rollsSaveTimer = setTimeout(() => {
      this.rollsSaveTimer = null;
      const p = this.pendingRolls;
      this.pendingRolls = null;
      if (p) this.api.saveRolls(p.id, p.snap).subscribe({ error: () => { /* офлайн — есть кэш */ } });
    }, 500);
  }

  private flushRollsSave(): void {
    if (this.rollsSaveTimer) { clearTimeout(this.rollsSaveTimer); this.rollsSaveTimer = null; }
    const p = this.pendingRolls;
    this.pendingRolls = null;
    if (p) this.api.saveRolls(p.id, p.snap).subscribe({ error: () => { /* игнорируем */ } });
  }

  // ================= сохранение настроек =================
  private queueSettingsSave(patch: AppSettings): void {
    this.pendingSettings = { ...this.pendingSettings, ...patch };
    if (this.settingsSaveTimer) return;
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null;
      const body = this.pendingSettings;
      this.pendingSettings = {};
      if (Object.keys(body).length) {
        this.api.saveSettings(body).subscribe({ error: () => { /* офлайн — есть кэш */ } });
      }
    }, 400);
  }

  private flushSettingsSave(): void {
    if (this.settingsSaveTimer) { clearTimeout(this.settingsSaveTimer); this.settingsSaveTimer = null; }
    const body = this.pendingSettings;
    this.pendingSettings = {};
    if (Object.keys(body).length) {
      this.api.saveSettings(body).subscribe({ error: () => { /* игнорируем */ } });
    }
  }

  // ================= настройки прокрутки / звук =================
  onDurationInput(event: Event): void {
    const ms = Number((event.target as HTMLInputElement).value);
    this.spinDurationMs.set(ms);
    try { localStorage.setItem(SPIN_KEY, String(ms)); } catch { /* частный режим */ }
    this.queueSettingsSave({ spinDuration: ms });
  }

  onVolumeInput(event: Event): void {
    const v = Number((event.target as HTMLInputElement).value);
    this.audio.setVolume(v);
    this.queueSettingsSave({ volume: v });
  }

  testStopSound(): void {
    this.audio.playEndSound(this.assets()?.stopSounds ?? []);
  }

  formatDuration(ms: number): string {
    const totalSec = Math.round(ms / 1000);
    if (totalSec >= 60) {
      return `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')} мин`;
    }
    return `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
  }

  // ================= карусель / опции =================
  toggleCarousel(event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    this.carouselEnabled.set(on);
    try { localStorage.setItem(CAROUSEL_KEY, on ? '1' : '0'); } catch { /* частный режим */ }
    if (on) this.refreshSideSlots(this.result());
    this.queueSettingsSave({ carousel: on });
  }

  toggleExclude(event: Event): void {
    const on = (event.target as HTMLInputElement).checked;
    this.excludeLast.set(on);
    try { localStorage.setItem(EXCLUDE_KEY, on ? '1' : '0'); } catch { /* частный режим */ }
    this.randomizer.refreshQueue(on);   // реальная очередь победителей пересобирается
    this.queueSettingsSave({ excludeLast: on });
  }

  // ================= редактор =================
  onNewItemInput(event: Event): void {
    this.newItem.set((event.target as HTMLInputElement).value);
  }

  addItem(): void {
    const value = this.newItem().trim();
    if (!value) return;
    this.randomizer.setItems([...this.items(), value], this.excludeLast());
    this.newItem.set('');
    this.dirty.set(true);
    this.refreshSideSlots(this.result());
  }

  removeItem(index: number): void {
    this.randomizer.setItems(this.items().filter((_, i) => i !== index), this.excludeLast());
    this.dirty.set(true);
    this.refreshSideSlots(this.result());
  }

  clearList(): void {
    this.randomizer.setItems([], this.excludeLast());
    this.dirty.set(true);
    this.refreshSideSlots(null);
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.txt')) {
      this.error.set('Пожалуйста, выберите .txt-файл.');
      return;
    }
    file.text().then(text => {
      const items = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (items.length === 0) { this.error.set('Файл пуст.'); return; }
      this.randomizer.setItems(items, this.excludeLast());
      this.dirty.set(true);
      this.error.set(null);
      this.refreshSideSlots(this.result());
    });
  }

  // ================= рулетка =================
  /**
   * Случайные значения боковых слотов: 2 «прошлых» и 2 «следующих».
   * НЕ связаны с реальной очередью/историей. Каждый запуск исключает
   * текущий центр, значения друг друга и значения, показанные в слотах
   * предыдущий раз («без повторения предыдущих значений»).
   */
  private refreshSideSlots(center: string | null): void {
    const items = this.items();
    if (!items.length) {
      this.sidePrev.set([]);
      this.sideNext.set([]);
      this.lastSideValues = [];
      return;
    }

    const exclude = new Set<string>(this.lastSideValues);
    if (center) exclude.add(center);

    let source = items.filter(i => !exclude.has(i));
    if (source.length < 2) source = items;   // короткий список — допускаем повторы

    const picked: string[] = [];
    const used = new Set<string>();
    while (picked.length < 4 && source.length) {
      const cand = source[Math.floor(Math.random() * source.length)];
      if (used.has(cand) && source.length > 4) continue;   // уникальность, когда список позволяет
      used.add(cand);
      picked.push(cand);
    }

    const prev = picked.slice(0, 2);
    const next = picked.slice(2, 4);
    this.sidePrev.set(prev);
    this.sideNext.set(next);
    this.lastSideValues = [...prev, ...next];
  }

  pick(): void {
    if (!this.canPick()) return;

    const items = this.items();
    const winner = this.randomizer.beginSpin(this.excludeLast());
    if (!winner) return;

    this.isSpinning.set(true);
    this.result.set(null);
    this.refreshSideSlots(null);
    this.audio.playSpinMusic(this.assets()?.music ?? []);

    // Абсолютное расписание тиков: t(k) = k*base + growth*k*(k-1)/2,
    // t(steps) === duration => колесо останавливается РОВНО через duration мс
    // от нажатия кнопки (дрейф setTimeout скомпенсирован).
    const duration = this.spinDurationMs();
    const steps = Math.min(Math.max(Math.round(duration / 80), 12), 400);
    const base = 40;
    const growth = duration > steps * base
      ? (2 * (duration - steps * base)) / (steps * (steps - 1))
      : 0;

    const startTime = Date.now();
    const tickTime = (k: number) => k * base + growth * k * (k - 1) / 2;

    const runTick = (k: number): void => {
      this.spinTimeout = null;
      if (k >= steps) { this.finishSpin(winner); return; }
      const value = items[Math.floor(Math.random() * items.length)];
      this.result.set(value);
      this.randomizer.recordTick(value);       // каждый тик сохраняется
      this.refreshSideSlots(value);            // слоты мерцают случайными значениями
      const delay = Math.max(0, tickTime(k + 1) - (Date.now() - startTime));
      this.spinTimeout = setTimeout(() => runTick(k + 1), delay);
    };
    this.spinTimeout = setTimeout(() => runTick(1), Math.max(0, tickTime(1)));
  }

  private finishSpin(winner: string): void {
    this.spinTimeout = null;
    this.result.set(winner);
    this.randomizer.recordTick(winner);   // финальный тик задвигает предыдущий в ленту
    this.randomizer.commit();              // финализация: история + очередь + сохранение
    this.isSpinning.set(false);
    this.refreshSideSlots(winner);
    this.audio.stopSpinMusic();
    this.audio.playEndSound(this.assets()?.stopSounds ?? []);   // случайный звук остановки
  }

  resetHistory(): void {
    this.randomizer.resetHistory(this.excludeLast());
    this.result.set(null);
    this.refreshSideSlots(null);
  }

  private stopSpin(): void {
    if (this.spinTimeout !== null) {
      clearTimeout(this.spinTimeout);
      this.spinTimeout = null;
    }
    this.audio.stopSpinMusic();
    this.randomizer.cancelSpin();          // тики уже сохранены — просто сброс правила
    this.isSpinning.set(false);
  }
}