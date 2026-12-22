import {
  generatePanelArtwork,
  type MangaArtAspectRatio,
  type MangaArtStyle
} from "./artist-client";
import {
  detectUiLanguage,
  getMangaGlobals,
  insertArtworkOnCanvas,
  insertTextBubbleOnCanvas,
  readCanvasContext
} from "./canvas-bridge";
import {
  connectAndListSavedMangaProjects,
  listSavedMangaProjectsPassive,
  openMangaProjectFromNimiPc,
  removeMangaProjectFromNimiPc,
  saveActiveCanvasProjectToNimiPc,
  type SavedMangaProjectEntry
} from "./project-archive";
import {
  getNimiSessionState,
  onNimiSessionCleared,
  subscribeNimiSession,
  type NimiSessionState
} from "./runtime";
import {
  extractInsertableLines,
  streamMangaWriterTurn,
  type MangaWriterMode,
  type TargetLanguage
} from "./writer-client";

export type StudioTabId = "writer" | "artist" | "projects";

interface StudioCopy {
  title: string;
  tabWriter: string;
  tabArtist: string;
  tabProjects: string;
  writerSlot: string;
  artistSlot: string;
  modeScript: string;
  modeDialogue: string;
  modeSfx: string;
  modeTranslate: string;
  targetLang: string;
  includeContext: string;
  writerPlaceholder: string;
  generate: string;
  stop: string;
  insertBubble: string;
  insertText: string;
  copy: string;
  bubbleSuggestions: string;
  artStyle: string;
  artAspect: string;
  matchPanel: string;
  artPromptPlaceholder: string;
  artNegativePlaceholder: string;
  generateArt: string;
  insertArtPanel: string;
  insertArtCanvas: string;
  downloadPng: string;
  projectNamePlaceholder: string;
  saveToNimiPc: string;
  refreshProjects: string;
  openProject: string;
  deleteProject: string;
  noProjects: string;
}

const COPY: Record<"en" | "ja" | "zh", StudioCopy> = {
  en: {
    title: "Nimi AI Manga Studio",
    tabWriter: "Script & Text",
    tabArtist: "Panel Art",
    tabProjects: "Nimi PC",
    writerSlot: "Writer Model",
    artistSlot: "Artist Model (Optional)",
    modeScript: "Panel Script",
    modeDialogue: "Dialogue",
    modeSfx: "SFX / Sound",
    modeTranslate: "Translate",
    targetLang: "Output Language",
    includeContext: "Include active page panels & text",
    writerPlaceholder: "Describe a manga scene, enter dialogue to polish, or paste lines to translate (JP / EN / ZH)...",
    generate: "Generate",
    stop: "Stop",
    insertBubble: "Insert Text Bubble",
    insertText: "Insert Text / SFX",
    copy: "Copy",
    bubbleSuggestions: "Quick-insert lines",
    artStyle: "Manga Style",
    artAspect: "Aspect Ratio",
    matchPanel: "Match Selected Panel",
    artPromptPlaceholder: "Describe the manga panel scene, character action, framing, and mood...",
    artNegativePlaceholder: "Optional negative prompt (e.g. cluttered background, extra limbs)...",
    generateArt: "Generate Panel Art",
    insertArtPanel: "Insert into Selected Panel",
    insertArtCanvas: "Add to Canvas",
    downloadPng: "Download PNG",
    projectNamePlaceholder: "Project title (e.g. Chapter 1 - Page 1)...",
    saveToNimiPc: "Save to Nimi PC",
    refreshProjects: "Refresh",
    openProject: "Open",
    deleteProject: "Delete",
    noProjects: "No manga projects saved on your Nimi PC yet."
  },
  ja: {
    title: "Nimi AI 漫画スタジオ",
    tabWriter: "脚本・セリフ",
    tabArtist: "コマ挿画",
    tabProjects: "Nimi PC",
    writerSlot: "脚本・翻訳モデル",
    artistSlot: "画像モデル（任意）",
    modeScript: "コマ割り脚本",
    modeDialogue: "セリフ推敲",
    modeSfx: "擬音・SFX",
    modeTranslate: "漫画翻訳",
    targetLang: "出力言語",
    includeContext: "現在のページのコマ・セリフを含める",
    writerPlaceholder: "シーン案・セリフの推敲・日英中の翻訳したい台詞を入力...",
    generate: "生成",
    stop: "停止",
    insertBubble: "吹き出し挿入",
    insertText: "文字/SFX挿入",
    copy: "コピー",
    bubbleSuggestions: "ワンクリック吹き出し挿入",
    artStyle: "画風",
    artAspect: "比率",
    matchPanel: "選択コマに合わせる",
    artPromptPlaceholder: "コマの構図、キャラクターの動作、表情、背景を入力...",
    artNegativePlaceholder: "ネガティブプロンプト（任意）...",
    generateArt: "コマ画像を生成",
    insertArtPanel: "選択コマに挿入",
    insertArtCanvas: "キャンバスに追加",
    downloadPng: "PNG保存",
    projectNamePlaceholder: "プロジェクト名（例: 第1話 ネーム）...",
    saveToNimiPc: "Nimi PCに保存",
    refreshProjects: "更新",
    openProject: "開く",
    deleteProject: "削除",
    noProjects: "Nimi PCに保存された漫画プロジェクトはまだありません。"
  },
  zh: {
    title: "Nimi AI 漫画工坊",
    tabWriter: "剧本对白",
    tabArtist: "分镜插画",
    tabProjects: "Nimi PC 存档",
    writerSlot: "剧本对白模型",
    artistSlot: "插画模型（可选）",
    modeScript: "分镜脚本",
    modeDialogue: "气泡对白",
    modeSfx: "拟声词 SFX",
    modeTranslate: "漫画翻译",
    targetLang: "输出语言",
    includeContext: "附带当前画布分镜与台词上下文",
    writerPlaceholder: "输入剧情分镜想法、待润色的台词，或需要中日英互译的漫画对白...",
    generate: "开始生成",
    stop: "停止",
    insertBubble: "插入气泡文字",
    insertText: "插入纯文字/SFX",
    copy: "复制",
    bubbleSuggestions: "一键插入单句台词",
    artStyle: "漫画风格",
    artAspect: "画面比例",
    matchPanel: "匹配选中分镜框",
    artPromptPlaceholder: "描述分镜画面、角色动作、镜头角度与氛围...",
    artNegativePlaceholder: "可选反向提示词（如多余元素、模糊）...",
    generateArt: "生成分镜插画",
    insertArtPanel: "插入选中分镜框",
    insertArtCanvas: "添加到画布",
    downloadPng: "下载 PNG",
    projectNamePlaceholder: "项目名称（如：第一话 分镜稿）...",
    saveToNimiPc: "保存到 Nimi PC",
    refreshProjects: "刷新",
    openProject: "打开",
    deleteProject: "删除",
    noProjects: "你的 Nimi PC 中尚未保存漫画项目。"
  }
};

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatIsoTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString();
}

export class NimiMangaStudioController {
  private drawer: HTMLElement | null = null;
  private isOpen = false;
  private activeTab: StudioTabId = "writer";
  private writerMode: MangaWriterMode = "script";
  private writerAbort: AbortController | null = null;
  private writerOutputText = "";
  private artistAbort: AbortController | null = null;
  private latestArtwork: { bytes: Uint8Array; mimeType: string; objectUrl: string } | null = null;
  private projects: SavedMangaProjectEntry[] = [];
  private projectsRequestId = 0;
  private mounted = false;
  private domAbort: AbortController | null = null;
  private unsubSession: (() => void) | null = null;
  private unsubCleared: (() => void) | null = null;

  mount(): void {
    if (this.mounted || typeof document === "undefined") return;
    this.mounted = true;
    this.domAbort = new AbortController();

    const drawer = document.createElement("aside");
    drawer.id = "nimi-manga-studio-drawer";
    drawer.setAttribute("data-nimi-ui", "true");
    drawer.setAttribute("aria-label", "Nimi AI Manga Studio");
    drawer.setAttribute("aria-hidden", "true");
    drawer.innerHTML = this.buildMarkup();
    document.body.appendChild(drawer);
    this.drawer = drawer;

    // Stop keyboard/paste bubbling from the drawer so typing never deletes/nudges Fabric.js objects.
    const stopBubble = (event: Event) => {
      event.stopPropagation();
    };
    drawer.addEventListener("keydown", stopBubble);
    drawer.addEventListener("keyup", stopBubble);
    drawer.addEventListener("keypress", stopBubble);
    drawer.addEventListener("paste", stopBubble);

    this.bindEvents();
    this.bindExternalTriggers();

    this.unsubSession = subscribeNimiSession(state => this.handleSessionUpdate(state));
    this.unsubCleared = onNimiSessionCleared(() => this.handleSessionCleared());
    this.handleSessionUpdate(getNimiSessionState());
  }

  unmount(): void {
    this.projectsRequestId += 1;
    this.writerAbort?.abort();
    this.artistAbort?.abort();
    this.domAbort?.abort();
    this.domAbort = null;
    this.clearArtworkPreview();
    this.unsubSession?.();
    this.unsubSession = null;
    this.unsubCleared?.();
    this.unsubCleared = null;
    this.drawer?.remove();
    this.drawer = null;
    this.isOpen = false;
    this.mounted = false;
  }

  open(tab?: StudioTabId): void {
    if (!this.drawer) return;
    if (tab) this.selectTab(tab);
    this.isOpen = true;
    this.drawer.classList.add("is-open");
    this.drawer.setAttribute("aria-hidden", "false");
    document.getElementById("nimi-studio-toggle-btn")?.setAttribute("aria-expanded", "true");
    this.refreshInsertArtLabel();
    if (this.activeTab === "projects") {
      void this.refreshProjectsPassive();
    }
  }

  close(): void {
    if (!this.drawer) return;
    this.isOpen = false;
    this.drawer.classList.remove("is-open");
    this.drawer.setAttribute("aria-hidden", "true");
    document.getElementById("nimi-studio-toggle-btn")?.setAttribute("aria-expanded", "false");
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  selectTab(tab: StudioTabId): void {
    this.activeTab = tab;
    if (!this.drawer) return;
    this.drawer.querySelectorAll<HTMLButtonElement>(".nimi-tab-btn").forEach(btn => {
      const selected = btn.dataset.tab === tab;
      btn.classList.toggle("is-active", selected);
      btn.setAttribute("aria-selected", String(selected));
    });
    this.drawer.querySelectorAll<HTMLElement>(".nimi-panel-section").forEach(section => {
      section.classList.toggle("is-active", section.dataset.section === tab);
    });
    if (tab === "artist") this.refreshInsertArtLabel();
    if (tab === "projects") void this.refreshProjectsPassive();
  }

  private copy(): StudioCopy {
    return COPY[detectUiLanguage()];
  }

  private buildMarkup(): string {
    const t = this.copy();
    return `
      <div class="nimi-drawer-header">
        <h2 class="nimi-drawer-title">
          <span class="material-icons" aria-hidden="true">auto_awesome</span>
          <span id="nimi-studio-title">${t.title}</span>
        </h2>
        <button type="button" class="nimi-drawer-close" id="nimi-drawer-close-btn" aria-label="Close">
          <span class="material-icons" style="font-size:16px;">close</span>
        </button>
      </div>

      <div class="nimi-drawer-tabs" role="tablist">
        <button type="button" role="tab" class="nimi-tab-btn is-active" data-tab="writer" aria-selected="true">${t.tabWriter}</button>
        <button type="button" role="tab" class="nimi-tab-btn" data-tab="artist" aria-selected="false">${t.tabArtist}</button>
        <button type="button" role="tab" class="nimi-tab-btn" data-tab="projects" aria-selected="false">${t.tabProjects}</button>
      </div>

      <div class="nimi-drawer-body">
        <!-- Writer Section -->
        <section class="nimi-panel-section is-active" data-section="writer">
          <div class="nimi-slot-row">
            <span class="nimi-slot-label">${t.writerSlot}</span>
            <nimi-model-pill slot-id="writer"></nimi-model-pill>
          </div>

          <div class="nimi-mode-grid" id="nimi-writer-modes">
            <button type="button" class="nimi-mode-btn is-selected" data-mode="script">${t.modeScript}</button>
            <button type="button" class="nimi-mode-btn" data-mode="dialogue">${t.modeDialogue}</button>
            <button type="button" class="nimi-mode-btn" data-mode="sfx">${t.modeSfx}</button>
            <button type="button" class="nimi-mode-btn" data-mode="translate">${t.modeTranslate}</button>
          </div>

          <div class="nimi-field-inline">
            <label class="nimi-field-label" for="nimi-writer-lang">${t.targetLang}</label>
            <select id="nimi-writer-lang" class="nimi-select" style="width:auto;min-width:128px;">
              <option value="auto">Auto</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
              <option value="zh">中文</option>
            </select>
          </div>

          <label class="nimi-check-label">
            <input type="checkbox" id="nimi-writer-context" checked />
            <span>${t.includeContext}</span>
          </label>

          <div class="nimi-field-row">
            <textarea id="nimi-writer-prompt" class="nimi-textarea" rows="3" placeholder="${t.writerPlaceholder}"></textarea>
          </div>

          <div class="nimi-actions-row">
            <button type="button" id="nimi-writer-run-btn" class="nimi-btn nimi-btn-primary">${t.generate}</button>
            <button type="button" id="nimi-writer-stop-btn" class="nimi-btn nimi-btn-danger" disabled>${t.stop}</button>
          </div>

          <div id="nimi-writer-status" class="nimi-status-line" aria-live="polite"></div>

          <div id="nimi-writer-output" class="nimi-output-box" aria-live="polite"></div>

          <div class="nimi-actions-row">
            <button type="button" id="nimi-writer-insert-bubble-btn" class="nimi-btn nimi-btn-success" disabled>${t.insertBubble}</button>
            <button type="button" id="nimi-writer-insert-text-btn" class="nimi-btn" disabled>${t.insertText}</button>
            <button type="button" id="nimi-writer-copy-btn" class="nimi-btn" disabled>${t.copy}</button>
          </div>

          <div id="nimi-writer-chips-wrap" style="display:none;">
            <div class="nimi-field-label" style="margin-bottom:4px;">${t.bubbleSuggestions}</div>
            <div id="nimi-writer-chips" class="nimi-bubble-chips"></div>
          </div>
        </section>

        <!-- Artist Section -->
        <section class="nimi-panel-section" data-section="artist">
          <div class="nimi-slot-row">
            <span class="nimi-slot-label">${t.artistSlot}</span>
            <nimi-model-pill slot-id="artist"></nimi-model-pill>
          </div>

          <div class="nimi-field-inline">
            <label class="nimi-field-label" for="nimi-art-style">${t.artStyle}</label>
            <select id="nimi-art-style" class="nimi-select" style="width:auto;min-width:150px;">
              <option value="manga-bw">B&amp;W Manga Ink &amp; Tone</option>
              <option value="anime-color">Full-Color Anime</option>
              <option value="storyboard">Rough Storyboard</option>
              <option value="custom">Custom (Raw Prompt)</option>
            </select>
          </div>

          <div class="nimi-field-inline">
            <label class="nimi-field-label" for="nimi-art-aspect">${t.artAspect}</label>
            <div class="nimi-actions-row">
              <select id="nimi-art-aspect" class="nimi-select" style="width:auto;min-width:86px;">
                <option value="3:4">3:4</option>
                <option value="1:1">1:1</option>
                <option value="4:3">4:3</option>
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
              </select>
              <button type="button" id="nimi-art-match-panel-btn" class="nimi-btn">${t.matchPanel}</button>
            </div>
          </div>

          <div class="nimi-field-row">
            <textarea id="nimi-art-prompt" class="nimi-textarea" rows="3" placeholder="${t.artPromptPlaceholder}"></textarea>
            <input type="text" id="nimi-art-negative" class="nimi-input" placeholder="${t.artNegativePlaceholder}" />
          </div>

          <div class="nimi-actions-row">
            <button type="button" id="nimi-art-run-btn" class="nimi-btn nimi-btn-primary">${t.generateArt}</button>
            <button type="button" id="nimi-art-cancel-btn" class="nimi-btn nimi-btn-danger" disabled>${t.stop}</button>
          </div>

          <div class="nimi-progress-bar" id="nimi-art-progress-wrap" style="display:none;">
            <div class="nimi-progress-fill" id="nimi-art-progress-fill"></div>
          </div>
          <div id="nimi-art-status" class="nimi-status-line" aria-live="polite"></div>

          <div id="nimi-art-preview-wrap" class="nimi-art-preview-wrap" style="display:none;">
            <img id="nimi-art-preview-img" class="nimi-art-preview-img" alt="Generated panel artwork preview" />
            <div class="nimi-actions-row">
              <button type="button" id="nimi-art-insert-btn" class="nimi-btn nimi-btn-success">${t.insertArtCanvas}</button>
              <button type="button" id="nimi-art-download-btn" class="nimi-btn">${t.downloadPng}</button>
            </div>
          </div>
        </section>

        <!-- Nimi PC Saved Projects Section -->
        <section class="nimi-panel-section" data-section="projects">
          <div class="nimi-field-row">
            <input type="text" id="nimi-project-name" class="nimi-input" placeholder="${t.projectNamePlaceholder}" />
            <div class="nimi-actions-row">
              <button type="button" id="nimi-project-save-btn" class="nimi-btn nimi-btn-primary">${t.saveToNimiPc}</button>
              <button type="button" id="nimi-project-refresh-btn" class="nimi-btn">${t.refreshProjects}</button>
            </div>
          </div>

          <div id="nimi-projects-status" class="nimi-status-line" aria-live="polite"></div>
          <div id="nimi-project-list" class="nimi-project-list"></div>
        </section>
      </div>
    `;
  }

  private q<T extends HTMLElement>(selector: string): T | null {
    return this.drawer?.querySelector<T>(selector) ?? null;
  }

  private bindExternalTriggers(): void {
    const signal = this.domAbort?.signal;
    const listenerOpts = signal ? { signal } : undefined;
    document.getElementById("nimi-studio-toggle-btn")?.addEventListener(
      "click",
      event => {
        event.preventDefault();
        this.toggle();
      },
      listenerOpts
    );
    document.getElementById("nimiProjectsMenuAction")?.addEventListener(
      "click",
      event => {
        event.preventDefault();
        this.open("projects");
      },
      listenerOpts
    );
  }

  private bindEvents(): void {
    this.q("#nimi-drawer-close-btn")?.addEventListener("click", () => this.close());

    this.drawer?.querySelectorAll<HTMLButtonElement>(".nimi-tab-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab as StudioTabId | undefined;
        if (tab) this.selectTab(tab);
      });
    });

    // Writer mode buttons
    this.drawer?.querySelectorAll<HTMLButtonElement>("#nimi-writer-modes .nimi-mode-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.mode as MangaWriterMode | undefined;
        if (!mode) return;
        this.writerMode = mode;
        this.drawer?.querySelectorAll("#nimi-writer-modes .nimi-mode-btn").forEach(el => {
          el.classList.toggle("is-selected", el === btn);
        });
      });
    });

    this.q("#nimi-writer-run-btn")?.addEventListener("click", () => void this.runWriter());
    this.q("#nimi-writer-stop-btn")?.addEventListener("click", () => this.writerAbort?.abort());
    this.q("#nimi-writer-insert-bubble-btn")?.addEventListener("click", () => void this.insertWriterOutput("bubble"));
    this.q("#nimi-writer-insert-text-btn")?.addEventListener("click", () => void this.insertWriterOutput("text"));
    this.q("#nimi-writer-copy-btn")?.addEventListener("click", () => void this.copyWriterOutput());

    // Artist events
    this.q("#nimi-art-match-panel-btn")?.addEventListener("click", () => this.matchSelectedPanelAspect());
    this.q("#nimi-art-run-btn")?.addEventListener("click", () => void this.runArtist());
    this.q("#nimi-art-cancel-btn")?.addEventListener("click", () => this.artistAbort?.abort());
    this.q("#nimi-art-insert-btn")?.addEventListener("click", () => void this.insertLatestArtwork());
    this.q("#nimi-art-download-btn")?.addEventListener("click", () => this.downloadLatestArtwork());

    // Projects events
    this.q("#nimi-project-save-btn")?.addEventListener("click", () => void this.saveCurrentProject());
    this.q("#nimi-project-refresh-btn")?.addEventListener("click", () => void this.connectAndRefreshProjects());
  }

  private setStatus(elementId: string, message: string, isError = false): void {
    const el = this.q<HTMLElement>(`#${elementId}`);
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("is-error", isError);
  }

  private async runWriter(): Promise<void> {
    const promptEl = this.q<HTMLTextAreaElement>("#nimi-writer-prompt");
    const langEl = this.q<HTMLSelectElement>("#nimi-writer-lang");
    const ctxEl = this.q<HTMLInputElement>("#nimi-writer-context");
    const runBtn = this.q<HTMLButtonElement>("#nimi-writer-run-btn");
    const stopBtn = this.q<HTMLButtonElement>("#nimi-writer-stop-btn");
    const outputEl = this.q<HTMLElement>("#nimi-writer-output");

    const prompt = promptEl?.value.trim() ?? "";
    if (!prompt) {
      this.setStatus("nimi-writer-status", "Enter a scene idea, dialogue, or lines to translate first.", true);
      return;
    }

    this.writerAbort?.abort();
    const controller = new AbortController();
    this.writerAbort = controller;
    let clearedPreviousOutput = false;
    const clearPreviousOutputOnce = () => {
      if (clearedPreviousOutput) return;
      clearedPreviousOutput = true;
      this.writerOutputText = "";
      if (outputEl) outputEl.textContent = "";
      this.renderWriterChips([]);
      this.setWriterActionButtonsEnabled(false);
    };

    if (runBtn) runBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;
    this.setStatus("nimi-writer-status", "Streaming from Nimi Runtime...");

    try {
      const result = await streamMangaWriterTurn({
        mode: this.writerMode,
        prompt,
        targetLanguage: (langEl?.value as TargetLanguage | undefined) ?? "auto",
        includeCanvasContext: ctxEl?.checked ?? true,
        signal: controller.signal,
        onDelta: delta => {
          clearPreviousOutputOnce();
          this.writerOutputText += delta;
          if (outputEl) {
            outputEl.textContent = this.writerOutputText;
            outputEl.scrollTop = outputEl.scrollHeight;
          }
        }
      });

      if (!result.ok) {
        if ("blocked" in result) {
          // Nimi Center drawer opened contextually by requireNimiRuntime; return silently without redundant notices.
          this.setStatus("nimi-writer-status", "");
          return;
        }
        this.setStatus("nimi-writer-status", "Generation stopped.");
        if (this.writerOutputText.trim()) {
          this.setWriterActionButtonsEnabled(true);
          this.renderWriterChips(extractInsertableLines(this.writerOutputText));
        }
        return;
      }

      this.writerOutputText = result.text;
      if (outputEl) outputEl.textContent = result.text;
      this.setWriterActionButtonsEnabled(Boolean(result.text.trim()));
      this.renderWriterChips(extractInsertableLines(result.text));
      this.setStatus("nimi-writer-status", "Done. Click Insert Text Bubble or choose a line below.");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-writer-status", msg, true);
    } finally {
      if (this.writerAbort === controller) this.writerAbort = null;
      if (runBtn) runBtn.disabled = false;
      if (stopBtn) stopBtn.disabled = true;
    }
  }

  private setWriterActionButtonsEnabled(enabled: boolean): void {
    const bubbleBtn = this.q<HTMLButtonElement>("#nimi-writer-insert-bubble-btn");
    const textBtn = this.q<HTMLButtonElement>("#nimi-writer-insert-text-btn");
    const copyBtn = this.q<HTMLButtonElement>("#nimi-writer-copy-btn");
    if (bubbleBtn) bubbleBtn.disabled = !enabled;
    if (textBtn) textBtn.disabled = !enabled;
    if (copyBtn) copyBtn.disabled = !enabled;
  }

  private renderWriterChips(lines: string[]): void {
    const wrap = this.q<HTMLElement>("#nimi-writer-chips-wrap");
    const container = this.q<HTMLElement>("#nimi-writer-chips");
    if (!wrap || !container) return;
    container.innerHTML = "";
    if (lines.length === 0) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "block";
    for (const line of lines) {
      const row = document.createElement("div");
      row.className = "nimi-bubble-chip-row";

      const span = document.createElement("span");
      span.className = "nimi-bubble-chip-text";
      span.textContent = line;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "nimi-btn nimi-btn-success";
      btn.textContent = "+ Bubble";
      btn.addEventListener("click", () => {
        void this.insertSpecificText(line, "bubble");
      });

      row.append(span, btn);
      container.appendChild(row);
    }
  }

  private async insertWriterOutput(mode: "bubble" | "text"): Promise<void> {
    const candidates = extractInsertableLines(this.writerOutputText);
    const chosen = mode === "bubble" && candidates.length > 0 ? candidates[0]! : this.writerOutputText.trim();
    await this.insertSpecificText(chosen, mode);
  }

  private async insertSpecificText(text: string, mode: "bubble" | "text"): Promise<void> {
    try {
      await insertTextBubbleOnCanvas(text, { mode });
      this.setStatus(
        "nimi-writer-status",
        mode === "bubble" ? "Inserted speech bubble onto active canvas." : "Inserted text onto active canvas."
      );
      getMangaGlobals().createToast?.("Nimi AI Studio", [
        mode === "bubble" ? "Speech bubble inserted." : "Text inserted."
      ]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-writer-status", msg, true);
    }
  }

  private async copyWriterOutput(): Promise<void> {
    if (!this.writerOutputText.trim()) return;
    try {
      await navigator.clipboard.writeText(this.writerOutputText);
      this.setStatus("nimi-writer-status", "Copied to clipboard.");
    } catch {
      this.setStatus("nimi-writer-status", "Clipboard write not available.", true);
    }
  }

  private matchSelectedPanelAspect(): void {
    const ctx = readCanvasContext();
    const select = this.q<HTMLSelectElement>("#nimi-art-aspect");
    if (!ctx.hasSelectedPanel || !ctx.selectedPanelAspectRatio) {
      this.setStatus("nimi-art-status", "Select a manga panel on the canvas first to match its aspect ratio.");
      return;
    }
    if (select) select.value = ctx.selectedPanelAspectRatio;
    this.setStatus("nimi-art-status", `Matched selected panel aspect ratio (${ctx.selectedPanelAspectRatio}).`);
    this.refreshInsertArtLabel();
  }

  private refreshInsertArtLabel(): void {
    const btn = this.q<HTMLButtonElement>("#nimi-art-insert-btn");
    if (!btn) return;
    const t = this.copy();
    const ctx = readCanvasContext();
    btn.textContent = ctx.hasSelectedPanel ? t.insertArtPanel : t.insertArtCanvas;
  }

  private clearArtworkPreview(): void {
    if (this.latestArtwork?.objectUrl) {
      URL.revokeObjectURL(this.latestArtwork.objectUrl);
    }
    this.latestArtwork = null;
    const wrap = this.q<HTMLElement>("#nimi-art-preview-wrap");
    const img = this.q<HTMLImageElement>("#nimi-art-preview-img");
    if (wrap) wrap.style.display = "none";
    if (img) img.removeAttribute("src");
  }

  private async runArtist(): Promise<void> {
    const promptEl = this.q<HTMLTextAreaElement>("#nimi-art-prompt");
    const negEl = this.q<HTMLInputElement>("#nimi-art-negative");
    const styleEl = this.q<HTMLSelectElement>("#nimi-art-style");
    const aspectEl = this.q<HTMLSelectElement>("#nimi-art-aspect");
    const runBtn = this.q<HTMLButtonElement>("#nimi-art-run-btn");
    const cancelBtn = this.q<HTMLButtonElement>("#nimi-art-cancel-btn");
    const progressWrap = this.q<HTMLElement>("#nimi-art-progress-wrap");
    const progressFill = this.q<HTMLElement>("#nimi-art-progress-fill");

    const prompt = promptEl?.value.trim() ?? "";
    if (!prompt) {
      this.setStatus("nimi-art-status", "Enter a panel scene prompt first.", true);
      return;
    }

    this.artistAbort?.abort();
    const controller = new AbortController();
    this.artistAbort = controller;

    if (runBtn) runBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = false;
    if (progressWrap) progressWrap.style.display = "block";
    if (progressFill) progressFill.style.width = "8%";
    this.setStatus("nimi-art-status", "Submitting panel artwork job to Nimi Runtime...");

    try {
      const result = await generatePanelArtwork({
        prompt,
        negativePrompt: negEl?.value ?? "",
        stylePreset: (styleEl?.value as MangaArtStyle | undefined) ?? "manga-bw",
        aspectRatio: (aspectEl?.value as MangaArtAspectRatio | undefined) ?? "3:4",
        signal: controller.signal,
        onProgress: progress => {
          const pct = Math.max(8, Math.min(100, Math.round(progress.progressPercent || 0)));
          if (progressFill) progressFill.style.width = `${pct}%`;
          const stepSuffix =
            progress.totalSteps > 0 ? ` (${progress.currentStep}/${progress.totalSteps})` : "";
          this.setStatus("nimi-art-status", `Status: ${progress.status} ${pct}%${stepSuffix}`);
        }
      });

      if (!result.ok) {
        if ("blocked" in result) {
          // Nimi Center drawer opened contextually by requireNimiRuntime; return silently without redundant notices.
          this.setStatus("nimi-art-status", "");
          return;
        }
        this.setStatus("nimi-art-status", "Panel artwork generation canceled.");
        return;
      }

      if (this.artistAbort !== controller || !this.mounted) {
        return;
      }

      this.clearArtworkPreview();
      const copy = new Uint8Array(result.bytes.byteLength);
      copy.set(result.bytes);
      const blob = new Blob([copy.buffer], { type: result.mimeType });
      const objectUrl = URL.createObjectURL(blob);
      this.latestArtwork = { bytes: result.bytes, mimeType: result.mimeType, objectUrl };

      const img = this.q<HTMLImageElement>("#nimi-art-preview-img");
      const wrap = this.q<HTMLElement>("#nimi-art-preview-wrap");
      if (img) img.src = objectUrl;
      if (wrap) wrap.style.display = "flex";
      if (progressFill) progressFill.style.width = "100%";
      this.refreshInsertArtLabel();
      this.setStatus("nimi-art-status", "Artwork ready. Insert into the selected panel or canvas.");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-art-status", msg, true);
    } finally {
      if (this.artistAbort === controller) this.artistAbort = null;
      if (runBtn) runBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = true;
      if (progressWrap) progressWrap.style.display = "none";
    }
  }

  private async insertLatestArtwork(): Promise<void> {
    if (!this.latestArtwork) return;
    try {
      const res = await insertArtworkOnCanvas(this.latestArtwork.bytes, this.latestArtwork.mimeType, {
        preferSelectedPanel: true
      });
      const msg = res.placedInPanel
        ? "Inserted artwork into the selected manga panel."
        : "Added artwork onto the active manga canvas.";
      this.setStatus("nimi-art-status", msg);
      getMangaGlobals().createToast?.("Nimi AI Panel Art", [msg]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-art-status", msg, true);
    }
  }

  private downloadLatestArtwork(): void {
    if (!this.latestArtwork) return;
    const mime = this.latestArtwork.mimeType.toLowerCase();
    const ext = mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
    const a = document.createElement("a");
    a.href = this.latestArtwork.objectUrl;
    a.download = `manga-panel-${Date.now()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  private handleSessionUpdate(state: NimiSessionState): void {
    if (state.connected && this.isOpen && this.activeTab === "projects") {
      void this.refreshProjectsPassive();
    }
  }

  private handleSessionCleared(): void {
    this.projectsRequestId += 1;
    this.writerAbort?.abort();
    this.artistAbort?.abort();
    this.clearArtworkPreview();
    this.projects = [];
    this.renderProjectList();
    this.setStatus("nimi-projects-status", "");
  }

  private async refreshProjectsPassive(): Promise<void> {
    const requestId = ++this.projectsRequestId;
    try {
      const res = await listSavedMangaProjectsPassive();
      if (requestId !== this.projectsRequestId || !this.mounted) return;
      if (!res.connected && res.viewKey === null && getNimiSessionState().viewKey !== null) {
        return;
      }
      this.projects = res.entries;
      this.renderProjectList();
    } catch (error) {
      if (requestId !== this.projectsRequestId || !this.mounted) return;
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-projects-status", msg, true);
    }
  }

  private async connectAndRefreshProjects(): Promise<void> {
    const requestId = ++this.projectsRequestId;
    this.setStatus("nimi-projects-status", "Loading projects from Nimi PC...");
    try {
      const res = await connectAndListSavedMangaProjects();
      if (requestId !== this.projectsRequestId || !this.mounted) return;
      if (res.status === "connection-required") {
        this.setStatus("nimi-projects-status", "");
        return;
      }
      const currentViewKey = getNimiSessionState().viewKey;
      if (currentViewKey !== null && res.viewKey !== currentViewKey) {
        return;
      }
      this.projects = res.entries;
      this.renderProjectList();
      this.setStatus("nimi-projects-status", `Loaded ${res.entries.length} saved project(s) from Nimi PC.`);
    } catch (error) {
      if (requestId !== this.projectsRequestId || !this.mounted) return;
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-projects-status", msg, true);
    }
  }

  private async saveCurrentProject(): Promise<void> {
    const nameInput = this.q<HTMLInputElement>("#nimi-project-name");
    const saveBtn = this.q<HTMLButtonElement>("#nimi-project-save-btn");
    const name = nameInput?.value.trim() || `Manga Project ${new Date().toISOString().slice(0, 10)}`;

    if (saveBtn) saveBtn.disabled = true;
    this.setStatus("nimi-projects-status", "Archiving manga project to Nimi PC...");
    try {
      const res = await saveActiveCanvasProjectToNimiPc(name);
      if (res.status === "connection-required") {
        this.setStatus("nimi-projects-status", "");
        return;
      }
      if (nameInput) nameInput.value = res.entry.name;
      getMangaGlobals().UnsavedGuard?.markSaved();
      await this.refreshProjectsPassive();
      this.setStatus(
        "nimi-projects-status",
        `Saved "${res.entry.name}" (${res.entry.pageCount}p, ${formatBytes(res.entry.sizeBytes)}) to Nimi PC.`
      );
      getMangaGlobals().createToast?.("Nimi PC Projects", [`Saved "${res.entry.name}" to Nimi PC.`]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-projects-status", `Save failed (not stored on Nimi PC): ${msg}`, true);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  private renderProjectList(): void {
    const list = this.q<HTMLElement>("#nimi-project-list");
    if (!list) return;
    list.innerHTML = "";
    const t = this.copy();

    if (this.projects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "nimi-empty-hint";
      empty.textContent = t.noProjects;
      list.appendChild(empty);
      return;
    }

    for (const entry of this.projects) {
      const card = document.createElement("div");
      card.className = "nimi-project-card";

      const title = document.createElement("strong");
      title.textContent = entry.name;

      const meta = document.createElement("div");
      meta.className = "nimi-project-meta";
      meta.textContent = `${entry.pageCount}p · ${formatBytes(entry.sizeBytes)} · ${formatIsoTime(entry.savedAt)}`;

      const actions = document.createElement("div");
      actions.className = "nimi-actions-row";

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "nimi-btn nimi-btn-success";
      openBtn.textContent = t.openProject;
      openBtn.addEventListener("click", () => void this.openProjectEntry(entry));

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "nimi-btn nimi-btn-danger";
      delBtn.textContent = t.deleteProject;
      delBtn.addEventListener("click", () => void this.deleteProjectEntry(entry));

      actions.append(openBtn, delBtn);
      card.append(title, meta, actions);
      list.appendChild(card);
    }
  }

  private async openProjectEntry(entry: SavedMangaProjectEntry): Promise<void> {
    this.setStatus("nimi-projects-status", `Opening "${entry.name}" from Nimi PC...`);
    try {
      const g = getMangaGlobals();
      const loadMode = typeof g.askProjectLoadMode === "function" ? await g.askProjectLoadMode() : "replace";
      if (!loadMode) {
        this.setStatus("nimi-projects-status", "Open canceled.");
        return;
      }
      const res = await openMangaProjectFromNimiPc(entry.id, loadMode);
      if (res.status === "connection-required") {
        this.setStatus("nimi-projects-status", "");
        return;
      }
      if (res.status === "not-found") {
        this.setStatus("nimi-projects-status", `"${entry.name}" was not found on Nimi PC.`, true);
        return;
      }
      this.setStatus("nimi-projects-status", `Opened "${entry.name}" (${entry.pageCount}p).`);
      g.createToast?.("Nimi PC Projects", [`Loaded "${entry.name}".`]);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-projects-status", msg, true);
    }
  }

  private async deleteProjectEntry(entry: SavedMangaProjectEntry): Promise<void> {
    this.setStatus("nimi-projects-status", `Deleting "${entry.name}" from Nimi PC...`);
    try {
      const res = await removeMangaProjectFromNimiPc(entry.id);
      if (res.status === "connection-required") {
        this.setStatus("nimi-projects-status", "");
        return;
      }
      await this.refreshProjectsPassive();
      this.setStatus("nimi-projects-status", `Deleted "${entry.name}" from Nimi PC.`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setStatus("nimi-projects-status", msg, true);
    }
  }
}

export const nimiMangaStudio = new NimiMangaStudioController();
