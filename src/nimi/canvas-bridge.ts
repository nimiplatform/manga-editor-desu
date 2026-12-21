/**
 * Typed bridge between TypeScript Nimi modules and Manga Editor Desu!'s classic
 * Fabric.js / LZ4 / localforage globals.
 */

export interface FabricObjectLike {
  type?: string;
  customType?: string;
  isPanel?: boolean;
  isInitMessage?: boolean;
  text?: string;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  scaleX?: number;
  scaleY?: number;
  baseScaleX?: number;
  baseScaleY?: number;
  editable?: boolean;
  set: (keyOrProps: string | Record<string, unknown>, value?: unknown) => void;
  setCoords?: () => void;
  scaleToWidth?: (value: number) => void;
  getScaledWidth?: () => number;
  getScaledHeight?: () => number;
  enterEditing?: () => void;
  selectAll?: () => void;
}

export interface FabricCanvasLike {
  width: number;
  height: number;
  getWidth?: () => number;
  getHeight?: () => number;
  getObjects: () => FabricObjectLike[];
  getActiveObject: () => FabricObjectLike | null;
  setActiveObject: (obj: FabricObjectLike) => void;
  add: (obj: FabricObjectLike) => void;
  renderAll: () => void;
  requestRenderAll: () => void;
  toJSON?: (propertiesToInclude?: string[]) => Record<string, unknown>;
  loadFromJSON?: (json: unknown, callback?: () => void) => void;
}

export interface MangaEditorGlobals {
  canvas?: FabricCanvasLike;
  fabric?: {
    Textbox: new (text: string, options?: Record<string, unknown>) => FabricObjectLike;
    Image: {
      fromURL: (url: string, callback: (img: FabricObjectLike) => void, options?: Record<string, unknown>) => void;
    };
    loadSVGFromString: (
      svg: string,
      callback: (objects: unknown[], options: Record<string, unknown>) => void
    ) => void;
    util: {
      groupSVGElements: (objects: unknown[], options?: Record<string, unknown>) => FabricObjectLike;
    };
  };
  VerticalTextbox?: new (text: string, options?: Record<string, unknown>) => FabricObjectLike;
  SpeechBubble?: Array<{ name: string; svg: string }>;
  loadSvgScript?: (src: string) => Promise<void>;
  parseSvg?: (svgString: string) => unknown;
  createSpeechBubbleMetrics?: (svgObj: FabricObjectLike, svgData: unknown) => void;
  getSpeechBubbleTextBySVG?: (svgObj: FabricObjectLike) => FabricObjectLike | null;
  speechBubbleTextChaged?: (textObj: FabricObjectLike) => void;
  changeSpeechBubble?: () => void;
  placeNewObject?: (obj: FabricObjectLike) => void;
  placePastedImageOnCanvas?: (img: FabricObjectLike) => void;
  putImageInFrame?: (
    img: FabricObjectLike,
    x: number,
    y: number,
    isNotActive?: boolean,
    notReplace?: boolean,
    isFit?: boolean,
    targetLayer?: FabricObjectLike | null
  ) => unknown;
  isPanel?: (obj: FabricObjectLike | null | undefined) => boolean;
  withoutHistory?: (fn: () => void) => void;
  updateLayerPanel?: () => void;
  saveStateByManual?: () => void;
  commitHistory?: () => void;
  fontManager?: { getSelectedFont: (selectorId: string) => string };
  btmProjectsMap?: Map<string, { imageLink?: { href?: string }; blob?: Blob }>;
  btmSaveProjectFile?: (guid?: string | null, openDrawer?: boolean) => Promise<void>;
  btmShouldSaveCurrentPage?: () => boolean;
  btmUpdateHandleText?: () => void;
  btmGetGuidsSize?: () => number;
  isProjectBusy?: () => boolean;
  clearAllProjectPages?: () => void;
  multiLoadLz4?: (files: unknown[]) => Promise<string | null>;
  chengeCanvasByGuid?: (guid: string) => Promise<void>;
  askProjectLoadMode?: () => Promise<"replace" | "append" | false>;
  getContentObjectCount?: () => number;
  lz4Compressor?: {
    mergeLz4Blobs: (blobs: Blob[]) => Promise<Blob>;
    unLz4FilesByBuffer: (buffer: ArrayBuffer) => Promise<unknown[]>;
  };
  UnsavedGuard?: { markSaved: () => void; isDirty: () => boolean };
  commonProperties?: string[];
  stateStack?: unknown[];
  localforage?: {
    createInstance: (opts: { name: string; storeName: string }) => {
      getItem: <T = unknown>(key: string) => Promise<T | null>;
    };
  };
  i18next?: { language?: string };
  createToast?: (title: string, body?: string | string[], duration?: number) => void;
  createToastError?: (title: string, body?: string | string[], duration?: number) => void;
}

export interface CanvasContextSummary {
  readonly available: boolean;
  readonly width: number;
  readonly height: number;
  readonly pageCount: number;
  readonly panelCount: number;
  readonly hasSelectedPanel: boolean;
  readonly selectedPanelAspectRatio: "1:1" | "3:4" | "4:3" | "16:9" | "9:16" | null;
  readonly existingDialogues: readonly string[];
}

export interface InsertTextBubbleOptions {
  readonly mode?: "bubble" | "text";
  readonly vertical?: boolean;
}

export interface InsertArtworkOptions {
  readonly preferSelectedPanel?: boolean;
}

export interface CapturedMangaProject {
  readonly bytes: Uint8Array;
  readonly format: "lz4" | "json";
  readonly pageCount: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

export interface LocalGuestAutoSaveSummary {
  readonly exists: boolean;
  readonly timestamp: number;
  readonly pageCount: number;
  readonly totalBytes: number;
  readonly pages: ReadonlyArray<{ guid: string; blob: Blob }>;
}

const FALLBACK_SPEECH_BUBBLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 260"><path d="M200 18 C306 18 382 68 382 128 C382 188 306 236 200 236 C168 236 138 231 112 222 L56 248 L82 204 C40 185 18 158 18 128 C18 68 94 18 200 18 Z" fill="#ffffff" stroke="#000000" stroke-width="6"/></svg>`;

declare const btmProjectsMap: MangaEditorGlobals["btmProjectsMap"] | undefined;
declare const lz4Compressor: MangaEditorGlobals["lz4Compressor"] | undefined;
declare const commonProperties: MangaEditorGlobals["commonProperties"] | undefined;
declare const fontManager: MangaEditorGlobals["fontManager"] | undefined;
declare const VerticalTextbox: MangaEditorGlobals["VerticalTextbox"] | undefined;
declare const SpeechBubble: MangaEditorGlobals["SpeechBubble"] | undefined;

const LEXICAL_GLOBAL_READERS: Readonly<Record<string, () => unknown>> = {
  btmProjectsMap: () => (typeof btmProjectsMap !== "undefined" ? btmProjectsMap : undefined),
  lz4Compressor: () => (typeof lz4Compressor !== "undefined" ? lz4Compressor : undefined),
  commonProperties: () => (typeof commonProperties !== "undefined" ? commonProperties : undefined),
  fontManager: () => (typeof fontManager !== "undefined" ? fontManager : undefined),
  VerticalTextbox: () => (typeof VerticalTextbox !== "undefined" ? VerticalTextbox : undefined),
  SpeechBubble: () => (typeof SpeechBubble !== "undefined" ? SpeechBubble : undefined)
};

function readLexicalGlobal(key: string): unknown {
  const reader = LEXICAL_GLOBAL_READERS[key];
  if (!reader) return undefined;
  try {
    return reader();
  } catch {
    return undefined;
  }
}

let cachedGlobalsProxy: MangaEditorGlobals | null = null;
let cachedGlobalsWindow: Window | null = null;

/**
 * Resolves Manga Editor Desu!'s classic-script globals. Top-level `var` and `function`
 * bindings live on `window`, while top-level `const` / `class` bindings (`btmProjectsMap`,
 * `lz4Compressor`, `commonProperties`, `fontManager`, `VerticalTextbox`, `SpeechBubble`)
 * live in the browser's global lexical environment and are not properties of `window`.
 */
export function getMangaGlobals(): MangaEditorGlobals {
  if (typeof window === "undefined") {
    return {} as MangaEditorGlobals;
  }
  if (cachedGlobalsProxy && cachedGlobalsWindow === window) {
    return cachedGlobalsProxy;
  }
  cachedGlobalsWindow = window;
  cachedGlobalsProxy = new Proxy({} as Record<string, unknown>, {
    get(_target, prop) {
      const winRecord = window as unknown as Record<PropertyKey, unknown>;
      const winVal = Reflect.get(winRecord, prop, winRecord);
      if (winVal !== undefined) return winVal;
      if (typeof prop === "string" && Object.prototype.hasOwnProperty.call(LEXICAL_GLOBAL_READERS, prop)) {
        return readLexicalGlobal(prop);
      }
      return undefined;
    }
  }) as unknown as MangaEditorGlobals;
  return cachedGlobalsProxy;
}

export function detectUiLanguage(): "en" | "ja" | "zh" {
  const g = getMangaGlobals();
  const lang = (g.i18next?.language ?? (typeof document !== "undefined" ? document.documentElement.lang : "en") ?? "en")
    .toLowerCase();
  if (lang.startsWith("ja")) return "ja";
  if (lang.startsWith("zh")) return "zh";
  return "en";
}

function classifyAspectRatio(width: number, height: number): "1:1" | "3:4" | "4:3" | "16:9" | "9:16" {
  if (!width || !height) return "3:4";
  const ratio = width / height;
  if (ratio >= 1.55) return "16:9";
  if (ratio >= 1.18) return "4:3";
  if (ratio <= 0.65) return "9:16";
  if (ratio <= 0.86) return "3:4";
  return "1:1";
}

export function readCanvasContext(): CanvasContextSummary {
  const g = getMangaGlobals();
  const canvas = g.canvas;
  if (!canvas || typeof canvas.getObjects !== "function") {
    return {
      available: false,
      width: 0,
      height: 0,
      pageCount: 0,
      panelCount: 0,
      hasSelectedPanel: false,
      selectedPanelAspectRatio: null,
      existingDialogues: []
    };
  }

  const objects = canvas.getObjects() ?? [];
  const checkPanel = (obj: FabricObjectLike) =>
    typeof g.isPanel === "function" ? Boolean(g.isPanel(obj)) : Boolean(obj.isPanel);

  let panelCount = 0;
  const existingDialogues: string[] = [];

  for (const obj of objects) {
    if (checkPanel(obj)) panelCount++;
    if (
      !obj.isInitMessage &&
      typeof obj.text === "string" &&
      obj.text.trim().length > 0 &&
      existingDialogues.length < 20
    ) {
      existingDialogues.push(obj.text.trim().slice(0, 140));
    }
  }

  const active = canvas.getActiveObject?.() ?? null;
  const hasSelectedPanel = Boolean(active && checkPanel(active));
  let selectedPanelAspectRatio: CanvasContextSummary["selectedPanelAspectRatio"] = null;
  if (hasSelectedPanel && active) {
    const w = active.getScaledWidth ? active.getScaledWidth() : (active.width ?? 0) * (active.scaleX ?? 1);
    const h = active.getScaledHeight ? active.getScaledHeight() : (active.height ?? 0) * (active.scaleY ?? 1);
    selectedPanelAspectRatio = classifyAspectRatio(w, h);
  }

  const width = canvas.getWidth ? canvas.getWidth() : canvas.width;
  const height = canvas.getHeight ? canvas.getHeight() : canvas.height;
  const pageCount = Math.max(1, g.btmProjectsMap?.size ?? 1);

  return {
    available: true,
    width: Math.round(width || 0),
    height: Math.round(height || 0),
    pageCount,
    panelCount,
    hasSelectedPanel,
    selectedPanelAspectRatio,
    existingDialogues
  };
}

function readDomInputValue(id: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const el = document.getElementById(id) as HTMLInputElement | null;
  return el?.value?.trim() || fallback;
}

async function resolveDefaultSpeechBubbleSvg(g: MangaEditorGlobals): Promise<{ name: string; svg: string }> {
  if (Array.isArray(g.SpeechBubble) && g.SpeechBubble.length > 0) {
    const preferred =
      g.SpeechBubble.find(item => item.svg && !item.name.startsWith("90_focus_")) ?? g.SpeechBubble[0];
    if (preferred?.svg) return preferred;
  }
  if (typeof g.loadSvgScript === "function") {
    try {
      await g.loadSvgScript("js/svg/speechbubble.js?v=7.2");
      const refreshed = getMangaGlobals().SpeechBubble;
      if (Array.isArray(refreshed) && refreshed.length > 0) {
        const preferred =
          refreshed.find(item => item.svg && !item.name.startsWith("90_focus_")) ?? refreshed[0];
        if (preferred?.svg) return preferred;
      }
    } catch {
      // Fallback to built-in crisp oval bubble SVG if lazy script fails.
    }
  }
  return { name: "nimi-oval-bubble", svg: FALLBACK_SPEECH_BUBBLE_SVG };
}

/**
 * Inserts AI-generated dialogue onto the active Fabric.js manga canvas, either inside a
 * native linked Speech Bubble or as a standalone manga Textbox / SFX object.
 */
export async function insertTextBubbleOnCanvas(
  rawText: string,
  options: InsertTextBubbleOptions = {}
): Promise<{ inserted: boolean; mode: "bubble" | "text" }> {
  const text = rawText.trim();
  if (!text) throw new Error("No dialogue text to insert.");

  const g = getMangaGlobals();
  const canvas = g.canvas;
  const fabric = g.fabric;
  if (!canvas || !fabric) {
    throw new Error("Manga canvas is not ready yet.");
  }

  const mode = options.mode ?? "bubble";
  const fontFamily = g.fontManager?.getSelectedFont?.("fontSelector") || "Noto Sans JP, sans-serif";
  const fontSize = Math.max(12, parseInt(readDomInputValue("fontSizeSlider", "24"), 10) || 24);
  const fill = readDomInputValue("textColorPicker", "#111111");
  const stroke = readDomInputValue("textOutlineColorPicker", "#ffffff");
  const strokeWidth = parseInt(readDomInputValue("fontStrokeWidthSlider", "0"), 10) || 0;

  if (mode === "bubble" && typeof fabric.loadSVGFromString === "function" && typeof g.createSpeechBubbleMetrics === "function") {
    const bubbleItem = await resolveDefaultSpeechBubbleSvg(g);
    return await new Promise<{ inserted: boolean; mode: "bubble" | "text" }>((resolve, reject) => {
      try {
        fabric.loadSVGFromString(bubbleItem.svg, (objects, svgOptions) => {
          try {
            const svgObj = fabric.util.groupSVGElements(objects, svgOptions);
            const svgData = typeof g.parseSvg === "function" ? g.parseSvg(bubbleItem.svg) : null;
            const targetWidth = Math.max(180, (canvas.width || 750) * 0.36);
            svgObj.scaleToWidth?.(targetWidth);
            svgObj.baseScaleX = svgObj.scaleX;
            svgObj.baseScaleY = svgObj.scaleY;
            svgObj.set({
              selectable: true,
              hasControls: true,
              hasBorders: true
            });

            if (typeof g.placeNewObject === "function") {
              g.placeNewObject(svgObj);
            } else {
              svgObj.set({
                left: Math.max(24, (canvas.width || 750) * 0.3),
                top: Math.max(24, (canvas.height || 850) * 0.2)
              });
            }

            if (typeof g.withoutHistory === "function") {
              g.withoutHistory(() => canvas.add(svgObj));
            } else {
              canvas.add(svgObj);
            }

            if (svgData && typeof g.createSpeechBubbleMetrics === "function") {
              g.createSpeechBubbleMetrics(svgObj, svgData);
              const textbox = g.getSpeechBubbleTextBySVG?.(svgObj);
              if (textbox) {
                textbox.set({ text });
                g.speechBubbleTextChaged?.(textbox);
                canvas.setActiveObject(textbox);
              } else {
                canvas.setActiveObject(svgObj);
              }
            } else {
              canvas.setActiveObject(svgObj);
            }

            g.changeSpeechBubble?.();
            canvas.renderAll();
            g.updateLayerPanel?.();
            g.commitHistory?.();
            resolve({ inserted: true, mode: "bubble" });
          } catch (innerErr) {
            reject(innerErr);
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  // Standalone text / SFX insertion (or fallback if SVG speech bubble API isn't loaded)
  const useVertical = Boolean(options.vertical && typeof g.VerticalTextbox === "function");
  const textbox = useVertical
    ? new g.VerticalTextbox!(text, {
        fontFamily,
        fontSize,
        fill,
        stroke,
        strokeWidth,
        textAlign: "center",
        left: Math.max(40, (canvas.width || 750) / 2),
        top: Math.max(40, (canvas.height || 850) / 3)
      })
    : new fabric.Textbox(text, {
        fontFamily,
        fontSize,
        fill,
        stroke,
        strokeWidth,
        width: Math.min(280, Math.max(140, (canvas.width || 750) * 0.4)),
        textAlign: "center",
        cornerSize: 8,
        transparentCorners: false,
        cornerStyle: "circle",
        borderScaleFactor: 2,
        padding: 10
      });

  if (typeof g.placeNewObject === "function") {
    g.placeNewObject(textbox);
  } else {
    textbox.set({
      left: Math.max(40, ((canvas.width || 750) - (textbox.width ?? 220)) / 2),
      top: Math.max(40, (canvas.height || 850) * 0.25)
    });
  }

  canvas.add(textbox);
  canvas.setActiveObject(textbox);
  canvas.requestRenderAll();
  g.updateLayerPanel?.();
  if (typeof g.commitHistory === "function") g.commitHistory();
  else g.saveStateByManual?.();

  return { inserted: true, mode: "text" };
}

export function uint8ArrayToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const safeMime = mimeType || "image/png";
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + CHUNK));
    parts.push(String.fromCharCode(...slice));
  }
  return `data:${safeMime};base64,${btoa(parts.join(""))}`;
}

/**
 * Inserts AI-generated PNG/image artwork onto the active Fabric.js canvas.
 * Stores a `data:` URL (not a transient `blob:` URL) so project saves and undo
 * history preserve the embedded artwork losslessly.
 */
export async function insertArtworkOnCanvas(
  bytes: Uint8Array,
  mimeType: string,
  options: InsertArtworkOptions = {}
): Promise<{ placedInPanel: boolean }> {
  const g = getMangaGlobals();
  const canvas = g.canvas;
  const fabric = g.fabric;
  if (!canvas || !fabric) {
    throw new Error("Manga canvas is not ready yet.");
  }

  const dataUrl = uint8ArrayToDataUrl(bytes, mimeType);
  const preferPanel = options.preferSelectedPanel !== false;

  return await new Promise<{ placedInPanel: boolean }>((resolve, reject) => {
    try {
      fabric.Image.fromURL(dataUrl, img => {
        try {
          if (!img) {
            reject(new Error("Failed to decode generated artwork image."));
            return;
          }
          const activeObject = canvas.getActiveObject?.() ?? null;
          const isActivePanel =
            preferPanel &&
            activeObject !== null &&
            (typeof g.isPanel === "function" ? Boolean(g.isPanel(activeObject)) : Boolean(activeObject.isPanel));

          if (isActivePanel && activeObject && typeof g.putImageInFrame === "function") {
            const x = (activeObject.left ?? 0) + ((activeObject.width ?? 0) * (activeObject.scaleX ?? 1)) / 2;
            const y = (activeObject.top ?? 0) + ((activeObject.height ?? 0) * (activeObject.scaleY ?? 1)) / 2;
            g.putImageInFrame(img, x, y, false, false, true, activeObject);
            resolve({ placedInPanel: true });
            return;
          }

          if (typeof g.placePastedImageOnCanvas === "function") {
            g.placePastedImageOnCanvas(img);
          } else {
            const cw = canvas.width || 750;
            const ch = canvas.height || 850;
            const iw = img.width || 512;
            const ih = img.height || 512;
            const scale = Math.min((cw * 0.65) / iw, (ch * 0.65) / ih, 1);
            img.set({
              scaleX: scale,
              scaleY: scale,
              left: Math.max(16, (cw - iw * scale) / 2),
              top: Math.max(16, (ch - ih * scale) / 2)
            });
            canvas.add(img);
            canvas.setActiveObject(img);
            canvas.renderAll();
            g.updateLayerPanel?.();
            g.saveStateByManual?.();
          }

          resolve({ placedInPanel: false });
        } catch (err) {
          reject(err);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Captures the full active multi-page Manga Editor Desu! project using its native
 * LZ4 archive pipeline (preserving all pages, images, panels, speech bubbles, and
 * undo history), with a JSON snapshot fallback when LZ4 globals are unavailable.
 */
export async function captureCurrentProjectArchive(): Promise<CapturedMangaProject> {
  const g = getMangaGlobals();
  if (g.isProjectBusy?.()) {
    throw new Error("A page switch or project load is still in progress. Try saving again in a moment.");
  }
  const width = Math.round(g.canvas?.width || 750);
  const height = Math.round(g.canvas?.height || 850);

  if (
    typeof g.btmSaveProjectFile === "function" &&
    g.btmProjectsMap &&
    g.lz4Compressor &&
    typeof g.lz4Compressor.mergeLz4Blobs === "function"
  ) {
    await g.btmSaveProjectFile(null, false);
    const blobs = Array.from(g.btmProjectsMap.values())
      .map(entry => entry.blob)
      .filter((b): b is Blob => Boolean(b));
    if (blobs.length > 0) {
      const merged = await g.lz4Compressor.mergeLz4Blobs(blobs);
      const buf = await merged.arrayBuffer();
      return {
        bytes: new Uint8Array(buf),
        format: "lz4",
        pageCount: blobs.length,
        canvasWidth: width,
        canvasHeight: height
      };
    }
  }

  if (g.canvas && typeof g.canvas.toJSON === "function") {
    const json = g.canvas.toJSON(g.commonProperties);
    const payload = JSON.stringify({
      format: "manga-editor-desu.canvas-snapshot/v1",
      width,
      height,
      canvas: json
    });
    return {
      bytes: new TextEncoder().encode(payload),
      format: "json",
      pageCount: 1,
      canvasWidth: width,
      canvasHeight: height
    };
  }

  throw new Error("Active manga project is not ready to archive yet.");
}

/**
 * Restores a previously archived `.lz4` or `.json` project back into the active editor.
 */
export async function loadProjectArchiveToCanvas(
  bytes: Uint8Array,
  format: "lz4" | "json",
  mode: "replace" | "append" = "replace"
): Promise<{ pageCount: number }> {
  const g = getMangaGlobals();
  if (g.isProjectBusy?.()) {
    throw new Error("A page switch or project load is still in progress. Try opening again in a moment.");
  }

  if (format === "lz4") {
    if (
      !g.lz4Compressor ||
      typeof g.lz4Compressor.unLz4FilesByBuffer !== "function" ||
      typeof g.multiLoadLz4 !== "function" ||
      typeof g.chengeCanvasByGuid !== "function"
    ) {
      throw new Error("LZ4 project loader is not ready yet.");
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const files = await g.lz4Compressor.unLz4FilesByBuffer(copy.buffer);
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error("Saved project archive contains no pages.");
    }
    if (mode === "replace") {
      g.clearAllProjectPages?.();
    } else if (g.btmShouldSaveCurrentPage?.()) {
      await g.btmSaveProjectFile?.(null, false);
    }
    const firstGuid = await g.multiLoadLz4(files);
    if (firstGuid) {
      await g.chengeCanvasByGuid(firstGuid);
      g.btmUpdateHandleText?.();
      g.UnsavedGuard?.markSaved();
    }
    return { pageCount: Math.max(1, g.btmProjectsMap?.size ?? 1) };
  }

  // JSON canvas snapshot fallback
  if (!g.canvas || typeof g.canvas.loadFromJSON !== "function") {
    throw new Error("Canvas JSON loader is not ready yet.");
  }
  const decoded = JSON.parse(new TextDecoder().decode(bytes)) as { canvas?: unknown };
  await new Promise<void>(resolve => {
    g.canvas!.loadFromJSON!(decoded.canvas ?? decoded, () => {
      g.canvas!.renderAll();
      g.updateLayerPanel?.();
      g.commitHistory?.();
      g.UnsavedGuard?.markSaved();
      resolve();
    });
  });
  return { pageCount: 1 };
}

/**
 * Passively inspects Manga Editor Desu!'s local browser AutoSave IndexedDB store
 * (`autoSaveStorage / projectAutoSave`) without mutating or auto-uploading anything.
 */
export async function readLocalAutoSaveDraft(): Promise<LocalGuestAutoSaveSummary | null> {
  const g = getMangaGlobals();
  if (!g.localforage || typeof g.localforage.createInstance !== "function") {
    return null;
  }
  try {
    const store = g.localforage.createInstance({ name: "autoSaveStorage", storeName: "projectAutoSave" });
    const [pages, metadata] = await Promise.all([
      store.getItem<Array<{ guid: string; blob: Blob }>>("pages"),
      store.getItem<{ timestamp?: number }>("metadata")
    ]);
    if (!Array.isArray(pages) || pages.length === 0) return null;
    const validPages = pages.filter(p => p && p.blob instanceof Blob);
    if (validPages.length === 0) return null;
    const totalBytes = validPages.reduce((sum, p) => sum + p.blob.size, 0);
    return {
      exists: true,
      timestamp: typeof metadata?.timestamp === "number" ? metadata.timestamp : Date.now(),
      pageCount: validPages.length,
      totalBytes,
      pages: validPages
    };
  } catch {
    return null;
  }
}

export async function mergeAutoSaveDraftToLz4Bytes(
  draft: LocalGuestAutoSaveSummary
): Promise<Uint8Array> {
  const g = getMangaGlobals();
  if (!g.lz4Compressor || typeof g.lz4Compressor.mergeLz4Blobs !== "function") {
    throw new Error("LZ4 compressor is not available to package the local browser draft.");
  }
  const merged = await g.lz4Compressor.mergeLz4Blobs(draft.pages.map(p => p.blob));
  return new Uint8Array(await merged.arrayBuffer());
}
