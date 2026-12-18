import type { NimiAppScope, NimiShellElement } from "@nimiplatform/app-shell";
import type { NimiLocalAppAssetRecord, NimiLocalAppScenarioJob } from "@nimiplatform/sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePanelArtwork } from "./artist-client";
import {
  insertArtworkOnCanvas,
  insertTextBubbleOnCanvas,
  readCanvasContext,
  uint8ArrayToDataUrl
} from "./canvas-bridge";
import {
  clearMangaProjectArchiveCache,
  computePrefixedSha256,
  dismissGuestDraftImportPrompt,
  getCachedMangaProjects,
  importGuestAutoSaveDraftToNimiPc,
  isGuestDraftImportDismissed,
  listSavedMangaProjectsPassive,
  loadMangaProjectBytesFromNimiPc,
  MANGA_ARCHIVE_INDEX_PATH,
  removeMangaProjectFromNimiPc,
  saveMangaProjectBytesToNimiPc
} from "./project-archive";
import {
  attachNimiShell,
  getNimiSessionState,
  initNimiLifecycle,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  resetNimiLifecycleForTests,
  setRequireRuntimeOverride
} from "./runtime";
import { NimiMangaStudioController } from "./studio-ui";
import { extractInsertableLines, streamMangaWriterTurn } from "./writer-client";

interface FakeAssetEntry {
  bytes: Uint8Array;
  sha256: string;
  mediaType: string;
}

function createFakeShell(initialScope: NimiAppScope | null = null): {
  shell: NimiShellElement;
  setScope: (next: NimiAppScope | null) => void;
  dispatch: (type: string, detail?: unknown) => void;
} {
  const el = document.createElement("nimi-shell") as unknown as {
    scope: NimiAppScope | null;
    snapshot: unknown;
    getSlotState: (slotId: string) => null;
    dispatchEvent: (event: Event) => boolean;
    addEventListener: HTMLElement["addEventListener"];
  };
  el.scope = initialScope;
  el.snapshot = initialScope
    ? {
        identity: { status: "signed-in", user: { displayName: "Manga Artist", handle: "artist" } },
        pendingRevocation: false
      }
    : {
        identity: { status: "signed-out" },
        pendingRevocation: false
      };
  el.getSlotState = () => null;
  document.body.appendChild(el as unknown as HTMLElement);

  return {
    shell: el as unknown as NimiShellElement,
    setScope(next) {
      el.scope = next;
      el.snapshot = next
        ? {
            identity: { status: "signed-in", user: { displayName: "Manga Artist", handle: "artist" } },
            pendingRevocation: false
          }
        : {
            identity: { status: "signed-out" },
            pendingRevocation: false
          };
      el.dispatchEvent(new CustomEvent("nimi:scope-change", { detail: { scope: next } }));
    },
    dispatch(type, detail) {
      el.dispatchEvent(new CustomEvent(type, { detail }));
    }
  };
}

function createInMemoryAssetsClient() {
  const files = new Map<string, FakeAssetEntry>();
  const writeCalls: Array<{
    relativePath: string;
    expectedSha256?: string;
    overwrite?: boolean;
    wasAsyncIterable: boolean;
  }> = [];

  async function collectBody(body: Uint8Array | AsyncIterable<Uint8Array>): Promise<{
    bytes: Uint8Array;
    wasAsyncIterable: boolean;
  }> {
    if (ArrayBuffer.isView(body)) {
      return {
        bytes: new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)),
        wasAsyncIterable: false
      };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of body) {
      chunks.push(chunk);
      total += chunk.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes: merged, wasAsyncIterable: true };
  }

  const assets = {
    async stat(relativePath: string): Promise<NimiLocalAppAssetRecord | null> {
      const entry = files.get(relativePath);
      if (!entry) return null;
      return {
        relativePath,
        mediaType: entry.mediaType,
        sizeBytes: entry.bytes.byteLength,
        sha256: entry.sha256,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    },
    async list() {
      return {
        items: [...files.entries()].map(([relativePath, entry]) => ({
          relativePath,
          mediaType: entry.mediaType,
          sizeBytes: entry.bytes.byteLength,
          sha256: entry.sha256,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })),
        nextCursor: ""
      };
    },
    async write(input: {
      relativePath: string;
      body: Uint8Array | AsyncIterable<Uint8Array>;
      mediaType?: string;
      expectedSha256?: string;
      overwrite?: boolean;
    }): Promise<NimiLocalAppAssetRecord> {
      // Enforce SDK contract: expectedSha256 and overwrite must never both be passed.
      if (input.expectedSha256 !== undefined && input.overwrite !== undefined) {
        throw new Error("SDK contract violation: expectedSha256 and overwrite cannot be combined");
      }
      const existing = files.get(input.relativePath);
      if (input.expectedSha256 !== undefined) {
        if (!existing || existing.sha256 !== input.expectedSha256) {
          throw Object.assign(new Error("Precondition failed: sha256 mismatch"), { status: 412 });
        }
      } else if (input.overwrite === false && existing) {
        throw Object.assign(new Error("Asset already exists"), { status: 409 });
      }

      const { bytes, wasAsyncIterable } = await collectBody(input.body);
      const sha256 = await computePrefixedSha256(bytes);
      const mediaType = input.mediaType ?? "application/octet-stream";
      files.set(input.relativePath, { bytes, sha256, mediaType });
      writeCalls.push({
        relativePath: input.relativePath,
        expectedSha256: input.expectedSha256,
        overwrite: input.overwrite,
        wasAsyncIterable
      });
      return {
        relativePath: input.relativePath,
        mediaType,
        sizeBytes: bytes.byteLength,
        sha256,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
    },
    async read(input: { relativePath: string }) {
      const entry = files.get(input.relativePath);
      if (!entry) {
        throw Object.assign(new Error("Asset not found"), { status: 404, code: "NOT_FOUND" });
      }
      const record: NimiLocalAppAssetRecord = {
        relativePath: input.relativePath,
        mediaType: entry.mediaType,
        sizeBytes: entry.bytes.byteLength,
        sha256: entry.sha256,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      return {
        asset: record,
        body: {
          async *[Symbol.asyncIterator]() {
            yield new Uint8Array(entry.bytes);
          }
        }
      };
    },
    async remove(relativePath: string) {
      files.delete(relativePath);
      return { deleted: true };
    }
  };

  return { assets, files, writeCalls };
}

function createFakeScope(
  viewKey: string,
  overrides: {
    streamTurn?: ReturnType<typeof vi.fn>;
    scenarioJobs?: Record<string, unknown>;
    artifacts?: Record<string, unknown>;
    assets?: ReturnType<typeof createInMemoryAssetsClient>["assets"];
  } = {}
): { scope: NimiAppScope; abortController: AbortController } {
  const abortController = new AbortController();
  const inMemory = overrides.assets ?? createInMemoryAssetsClient().assets;
  const scope = {
    viewKey,
    signal: abortController.signal,
    client: {
      ai: {
        text: {
          streamTurn: overrides.streamTurn ?? vi.fn()
        },
        scenarioJobs: overrides.scenarioJobs ?? {
          submit: vi.fn(),
          subscribe: vi.fn(),
          get: vi.fn(),
          cancel: vi.fn().mockResolvedValue({ canceled: true })
        },
        artifacts: overrides.artifacts ?? {
          read: vi.fn()
        }
      },
      storage: {
        assets: inMemory
      }
    }
  } as unknown as NimiAppScope;

  return { scope, abortController };
}

beforeEach(() => {
  document.body.innerHTML = "";
  resetNimiLifecycleForTests();
  clearMangaProjectArchiveCache();
  const win = window as unknown as Record<string, unknown>;
  delete win.canvas;
  delete win.fabric;
  delete win.isPanel;
  delete win.putImageInFrame;
  delete win.placePastedImageOnCanvas;
  delete win.placeNewObject;
  delete win.createSpeechBubbleMetrics;
  delete win.getSpeechBubbleTextBySVG;
  delete win.speechBubbleTextChaged;
  delete win.parseSvg;
  delete win.SpeechBubble;
  delete win.lz4Compressor;
  win.__NIMI_MODE__ = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Manga Editor Desu! Nimi Integration", () => {
  describe("Guest-preview passive startup", () => {
    it("attaches passively to <nimi-shell> without invoking requireNimiRuntime or opening Nimi Center", async () => {
      const requireSpy = vi.fn();
      setRequireRuntimeOverride(requireSpy);
      createFakeShell(null);

      initNimiLifecycle();

      expect(getNimiSessionState().nimiMode).toBe(true);
      expect(getNimiSessionState().connected).toBe(false);
      expect(requireSpy).not.toHaveBeenCalled();

      const passiveList = await listSavedMangaProjectsPassive();
      expect(passiveList).toEqual({ connected: false, viewKey: null, entries: [] });
      expect(requireSpy).not.toHaveBeenCalled();
    });
  });

  describe("AI Manga Writer (writer slot, text.generate)", () => {
    it("cancels cleanly without throwing when disconnected or writer slot is unconfigured", async () => {
      setRequireRuntimeOverride(async () => ({
        ok: false,
        reason: "disconnected",
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: true
      }));

      const result = await streamMangaWriterTurn({
        mode: "dialogue",
        prompt: "Write a dramatic cliffhanger line.",
        onDelta: vi.fn()
      });

      expect(result).toEqual({ ok: false, blocked: true, reason: "disconnected" });
    });

    it("streams dialogue deltas via scope.client.ai.text.streamTurn with live canvas context", async () => {
      const streamTurn = vi.fn(async () => ({
        cancel: vi.fn().mockResolvedValue(undefined),
        async *[Symbol.asyncIterator]() {
          yield { type: "delta", text: 'Panel 1: Hero leaps | Dialogue: "Not on my watch!" | SFX: ドン！\n' };
          yield { type: "delta", text: 'Panel 2: Rival smirks | Dialogue: "Too slow."' };
          yield { type: "completed", finishReason: "stop" };
        }
      }));
      const { scope } = createFakeScope("acct-1", { streamTurn });
      setRequireRuntimeOverride(async opts => {
        expect(opts?.slotId).toBe("writer");
        expect(opts?.action).toBe("ai");
        return { ok: true, scope };
      });

      const deltas: string[] = [];
      const result = await streamMangaWriterTurn({
        mode: "script",
        prompt: "Rooftop confrontation in the rain",
        targetLanguage: "en",
        canvasContextOverride: {
          available: true,
          width: 750,
          height: 1050,
          pageCount: 2,
          panelCount: 4,
          hasSelectedPanel: false,
          selectedPanelAspectRatio: null,
          existingDialogues: ["Wait for me!"]
        },
        onDelta: d => deltas.push(d)
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.text).toContain("Not on my watch!");
        expect(result.finishReason).toBe("stop");
      }
      expect(deltas.length).toBe(2);
      expect(streamTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          selection: { slotId: "writer" },
          messages: expect.arrayContaining([
            expect.objectContaining({
              role: "user",
              text: expect.stringContaining("4 panel(s)")
            })
          ])
        })
      );

      const lines = extractInsertableLines(result.ok ? result.text : "");
      expect(lines).toContain("Not on my watch!");
      expect(lines).toContain("Too slow.");
    });

    it("cancels active text stream on user AbortSignal and on nimi:revoked", async () => {
      const cancelSpy = vi.fn().mockResolvedValue(undefined);
      let releaseSecondChunk!: () => void;
      const waitChunk = new Promise<void>(resolve => {
        releaseSecondChunk = resolve;
      });

      const streamTurn = vi.fn(async () => ({
        cancel: cancelSpy,
        async *[Symbol.asyncIterator]() {
          yield { type: "delta", text: "First chunk..." };
          await waitChunk;
          yield { type: "delta", text: "Should not finish" };
          yield { type: "completed", finishReason: "stop" };
        }
      }));

      const { scope } = createFakeScope("acct-1", { streamTurn });
      const { shell, dispatch } = createFakeShell(scope);
      attachNimiShell(shell);
      setRequireRuntimeOverride(async () => ({ ok: true, scope }));

      const turnPromise = streamMangaWriterTurn({
        mode: "translate",
        prompt: "待ってくれ！",
        targetLanguage: "en",
        includeCanvasContext: false,
        onDelta: vi.fn()
      });

      // Wait a microtask for stream iteration to start, then revoke session.
      await new Promise(resolve => setTimeout(resolve, 10));
      dispatch("nimi:revoked");
      releaseSecondChunk();

      const result = await turnPromise;
      expect(result.ok).toBe(false);
      if (!result.ok && "cancelled" in result) {
        expect(result.cancelled).toBe(true);
      } else {
        throw new Error("Expected cancelled result after nimi:revoked");
      }
      expect(cancelSpy).toHaveBeenCalled();
    });
  });

  describe("AI Panel Artwork (optional artist slot, image.generate)", () => {
    it("submits scenario job, streams progress, reads artifact bytes, and cancels cleanly", async () => {
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
      const runningJob: NimiLocalAppScenarioJob = {
        jobId: "job-art-1",
        status: "running",
        progressPercent: 45,
        progressCurrentStep: 9,
        progressTotalSteps: 20,
        reasonCode: "",
        reasonDetail: "",
        artifacts: []
      } as unknown as NimiLocalAppScenarioJob;
      const doneJob: NimiLocalAppScenarioJob = {
        jobId: "job-art-1",
        status: "completed",
        progressPercent: 100,
        progressCurrentStep: 20,
        progressTotalSteps: 20,
        reasonCode: "",
        reasonDetail: "",
        artifacts: [
          {
            artifactId: "art-primary-1",
            artifactRole: "primary",
            mimeType: "image/png",
            width: 768,
            height: 1024,
            bytes: new Uint8Array(0)
          }
        ]
      } as unknown as NimiLocalAppScenarioJob;

      const submit = vi.fn().mockResolvedValue({ job: runningJob });
      const subscribe = vi.fn().mockResolvedValue({
        cancel: vi.fn().mockResolvedValue(undefined),
        async *[Symbol.asyncIterator]() {
          yield { job: runningJob };
          yield { job: doneJob };
        }
      });
      const readArtifact = vi.fn().mockResolvedValue({ bytes: pngBytes, mimeType: "image/png" });

      const { scope } = createFakeScope("acct-1", {
        scenarioJobs: { submit, subscribe, get: vi.fn(), cancel: vi.fn().mockResolvedValue({}) },
        artifacts: { read: readArtifact }
      });
      setRequireRuntimeOverride(async opts => {
        expect(opts?.slotId).toBe("artist");
        return { ok: true, scope };
      });

      const progressEvents: number[] = [];
      const res = await generatePanelArtwork({
        prompt: "Samurai standing in heavy rain on a temple roof",
        stylePreset: "manga-bw",
        aspectRatio: "3:4",
        onProgress: p => progressEvents.push(p.progressPercent)
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.bytes).toEqual(pngBytes);
        expect(res.mimeType).toBe("image/png");
        expect(res.width).toBe(768);
        expect(res.height).toBe(1024);
      }
      expect(readArtifact).toHaveBeenCalledWith("art-primary-1");
      expect(progressEvents).toEqual([45, 45, 100]);
    });

    it("cancels an in-flight panel artwork job when caller aborts", async () => {
      const cancelJob = vi.fn().mockResolvedValue({ canceled: true });
      const cancelSub = vi.fn().mockResolvedValue(undefined);
      let releaseSub!: () => void;
      const waitSub = new Promise<void>(resolve => {
        releaseSub = resolve;
      });
      const runningJob = {
        jobId: "job-cancel-1",
        status: "running",
        progressPercent: 10,
        progressCurrentStep: 1,
        progressTotalSteps: 10,
        reasonCode: "",
        reasonDetail: "",
        artifacts: []
      } as unknown as NimiLocalAppScenarioJob;

      const { scope } = createFakeScope("acct-1", {
        scenarioJobs: {
          submit: vi.fn().mockResolvedValue({ job: runningJob }),
          subscribe: vi.fn().mockResolvedValue({
            cancel: cancelSub,
            async *[Symbol.asyncIterator]() {
              await waitSub;
              yield { job: runningJob };
            }
          }),
          get: vi.fn(),
          cancel: cancelJob
        }
      });
      setRequireRuntimeOverride(async () => ({ ok: true, scope }));

      const controller = new AbortController();
      const promise = generatePanelArtwork({
        prompt: "Action speedlines kick",
        signal: controller.signal
      });
      await new Promise(resolve => setTimeout(resolve, 10));
      controller.abort();
      releaseSub();

      const res = await promise;
      expect(res).toEqual({ ok: false, cancelled: true });
      expect(cancelJob).toHaveBeenCalledWith("job-cancel-1", "user_cancelled");
      expect(cancelSub).toHaveBeenCalled();
    });
  });

  describe("Canvas Bridge (speech bubbles & artwork insertion)", () => {
    it("inserts AI dialogue as a linked speech bubble and updates history", async () => {
      const added: unknown[] = [];
      let createdTextbox: { text?: string; set: (p: Record<string, unknown>) => void } | null = null;
      const commitHistory = vi.fn();

      const win = window as unknown as Record<string, unknown>;
      win.canvas = {
        width: 800,
        height: 1100,
        getObjects: () => added,
        getActiveObject: () => null,
        setActiveObject: vi.fn(),
        add: (obj: unknown) => added.push(obj),
        renderAll: vi.fn(),
        requestRenderAll: vi.fn()
      };
      win.fabric = {
        loadSVGFromString: (_svg: string, cb: (objs: unknown[], opts: Record<string, unknown>) => void) =>
          cb([{}], {}),
        util: {
          groupSVGElements: () => ({
            scaleX: 1,
            scaleY: 1,
            scaleToWidth: vi.fn(),
            set: vi.fn()
          })
        },
        Textbox: class {
          text: string;
          constructor(t: string) {
            this.text = t;
          }
          set(p: Record<string, unknown>) {
            if (typeof p.text === "string") this.text = p.text;
          }
        }
      };
      win.parseSvg = () => ({ viewBox: { width: 400, height: 260 } });
      win.createSpeechBubbleMetrics = () => {
        createdTextbox = {
          text: "default",
          set(p: Record<string, unknown>) {
            if (typeof p.text === "string") this.text = p.text;
          }
        };
      };
      win.getSpeechBubbleTextBySVG = () => createdTextbox;
      win.speechBubbleTextChaged = vi.fn();
      win.commitHistory = commitHistory;

      const res = await insertTextBubbleOnCanvas("You won't escape!", { mode: "bubble" });
      expect(res).toEqual({ inserted: true, mode: "bubble" });
      expect((createdTextbox as { text?: string } | null)?.text).toBe("You won't escape!");
      expect(commitHistory).toHaveBeenCalled();
    });

    it("inserts AI artwork as data: URL into selected manga panel when a panel is selected", async () => {
      const panelObj = { isPanel: true, left: 100, top: 80, width: 300, height: 400, scaleX: 1, scaleY: 1, set: vi.fn() };
      const putImageInFrame = vi.fn();
      let receivedUrl = "";

      const win = window as unknown as Record<string, unknown>;
      win.canvas = {
        width: 800,
        height: 1100,
        getObjects: () => [panelObj],
        getActiveObject: () => panelObj,
        setActiveObject: vi.fn(),
        add: vi.fn(),
        renderAll: vi.fn(),
        requestRenderAll: vi.fn()
      };
      win.isPanel = (obj: { isPanel?: boolean }) => Boolean(obj?.isPanel);
      win.putImageInFrame = putImageInFrame;
      win.fabric = {
        Image: {
          fromURL: (url: string, cb: (img: { width: number; height: number; set: ReturnType<typeof vi.fn> }) => void) => {
            receivedUrl = url;
            cb({ width: 512, height: 768, set: vi.fn() });
          }
        }
      };

      const ctx = readCanvasContext();
      expect(ctx.hasSelectedPanel).toBe(true);
      expect(ctx.selectedPanelAspectRatio).toBe("3:4");

      const bytes = new Uint8Array([1, 2, 3, 4]);
      const res = await insertArtworkOnCanvas(bytes, "image/png");
      expect(res).toEqual({ placedInPanel: true });
      expect(receivedUrl).toBe(uint8ArrayToDataUrl(bytes, "image/png"));
      expect(receivedUrl.startsWith("data:image/png;base64,")).toBe(true);
      expect(putImageInFrame).toHaveBeenCalledTimes(1);
    });
  });

  describe("Nimi PC Saved Manga Projects (storage.assets) & Guest Isolation", () => {
    it("saves large >512 KiB project via chunked assets, verifies SHA-256 on load, and uses atomic index CAS", async () => {
      const mem = createInMemoryAssetsClient();
      const { scope } = createFakeScope("acct-manga-1", { assets: mem.assets });
      setRequireRuntimeOverride(async opts => {
        expect(opts?.action).toBe("storage");
        return { ok: true, scope };
      });

      // Large binary payload exceeding 512 KiB chunk threshold (simulating multi-page manga with embedded artwork).
      const bigBytes = new Uint8Array(600 * 1024);
      for (let i = 0; i < bigBytes.byteLength; i += 1021) bigBytes[i] = i & 0xff;

      const saved1 = await saveMangaProjectBytesToNimiPc({
        name: "Chapter 1 Draft",
        bytes: bigBytes,
        payloadFormat: "lz4",
        pageCount: 4,
        canvasWidth: 750,
        canvasHeight: 1050
      });
      expect(saved1.status).toBe("saved");
      if (saved1.status !== "saved") throw new Error("Expected saved");
      expect(saved1.entry.pageCount).toBe(4);
      expect(saved1.entry.sizeBytes).toBe(bigBytes.byteLength);

      // Verify chunked streaming was used for >512 KiB payload and overwrite:false on initial index write.
      const payloadWrite = mem.writeCalls.find(c => c.relativePath === saved1.entry.assetPath);
      expect(payloadWrite?.wasAsyncIterable).toBe(true);
      const firstIndexWrite = mem.writeCalls.find(c => c.relativePath === MANGA_ARCHIVE_INDEX_PATH);
      expect(firstIndexWrite?.overwrite).toBe(false);
      expect(firstIndexWrite?.expectedSha256).toBeUndefined();

      // Second save uses expectedSha256 without overwrite (never combined).
      const saved2 = await saveMangaProjectBytesToNimiPc({
        name: "Chapter 2 Draft",
        bytes: new TextEncoder().encode('{"pages":2}'),
        payloadFormat: "json",
        pageCount: 2,
        canvasWidth: 750,
        canvasHeight: 1050
      });
      expect(saved2.status).toBe("saved");
      const indexWrites = mem.writeCalls.filter(c => c.relativePath === MANGA_ARCHIVE_INDEX_PATH);
      expect(indexWrites.length).toBe(2);
      expect(indexWrites[1]?.expectedSha256).toMatch(/^sha256:/);
      expect(indexWrites[1]?.overwrite).toBeUndefined();

      // Load verifies SHA-256 integrity.
      const loaded = await loadMangaProjectBytesFromNimiPc(saved1.entry.id);
      expect(loaded.status).toBe("loaded");
      if (loaded.status === "loaded") {
        expect(loaded.bytes.byteLength).toBe(bigBytes.byteLength);
        expect(loaded.bytes[1021]).toBe(bigBytes[1021]);
      }

      // Corrupting stored asset triggers integrity check failure.
      const storedEntry = mem.files.get(saved1.entry.assetPath)!;
      storedEntry.bytes[0] ^= 0xff;
      await expect(loadMangaProjectBytesFromNimiPc(saved1.entry.id)).rejects.toThrow(/integrity check failed/i);

      // Remove cleans up index and asset.
      const removed = await removeMangaProjectFromNimiPc(saved1.entry.id);
      expect(removed).toEqual({ status: "removed" });
      expect(mem.files.has(saved1.entry.assetPath)).toBe(false);
    });

    it("clears cached projects and dismissed guest prompts on nimi:scope-change (null) and account switch", async () => {
      const memA = createInMemoryAssetsClient();
      const { scope: scopeA } = createFakeScope("acct-A", { assets: memA.assets });
      const { scope: scopeB } = createFakeScope("acct-B");
      const { shell, setScope } = createFakeShell(scopeA);
      attachNimiShell(shell);
      setRequireRuntimeOverride(async () => ({ ok: true, scope: scopeA }));

      await saveMangaProjectBytesToNimiPc({
        name: "Account A Comic",
        bytes: new Uint8Array([10, 20, 30]),
        payloadFormat: "lz4",
        pageCount: 1,
        canvasWidth: 750,
        canvasHeight: 1050
      });
      dismissGuestDraftImportPrompt("acct-A");
      expect(getCachedMangaProjects().length).toBe(1);
      expect(isGuestDraftImportDismissed("acct-A")).toBe(true);

      // Switch to account B -> Account A cache & prompt state cleared immediately.
      setScope(scopeB);
      expect(getCachedMangaProjects().length).toBe(0);
      expect(isGuestDraftImportDismissed("acct-A")).toBe(false);

      // Disconnect -> scope null clears state cleanly.
      setScope(null);
      expect(getNimiSessionState().connected).toBe(false);
      expect(getCachedMangaProjects().length).toBe(0);
    });

    it("isolates guest drafts and only imports when explicitly invoked by the user", async () => {
      const mem = createInMemoryAssetsClient();
      const { scope } = createFakeScope("acct-guest-import", { assets: mem.assets });
      setRequireRuntimeOverride(async () => ({ ok: true, scope }));

      const mergedPayload = new Uint8Array([77, 69, 68, 1, 2, 3]);
      (window as unknown as Record<string, unknown>).lz4Compressor = {
        mergeLz4Blobs: vi.fn().mockResolvedValue(new Blob([mergedPayload]))
      };

      const res = await importGuestAutoSaveDraftToNimiPc(
        {
          exists: true,
          timestamp: Date.UTC(2026, 5, 1, 12, 0, 0),
          pageCount: 2,
          totalBytes: 1200,
          pages: [
            { guid: "p1", blob: new Blob([new Uint8Array([1, 2])]) },
            { guid: "p2", blob: new Blob([new Uint8Array([3, 4])]) }
          ]
        },
        "My Guest Manga"
      );

      expect(res?.status).toBe("saved");
      if (res?.status === "saved") {
        expect(res.entry.name).toBe("My Guest Manga");
        expect(res.entry.pageCount).toBe(2);
      }
    });
  });

  describe("Drawer Keyboard Isolation", () => {
    it("stops keydown/paste propagation inside Nimi AI Manga Studio drawer so global Fabric.js shortcuts never fire", () => {
      const docKeydownSpy = vi.fn();
      const docPasteSpy = vi.fn();
      document.addEventListener("keydown", docKeydownSpy);
      document.addEventListener("paste", docPasteSpy);

      try {
        const studio = new NimiMangaStudioController();
        studio.mount();
        studio.open("writer");

        const promptTextarea = document.getElementById("nimi-writer-prompt") as HTMLTextAreaElement;
        expect(promptTextarea).toBeTruthy();

        promptTextarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
        promptTextarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
        promptTextarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
        promptTextarea.dispatchEvent(new Event("paste", { bubbles: true }));

        expect(docKeydownSpy).not.toHaveBeenCalled();
        expect(docPasteSpy).not.toHaveBeenCalled();
      } finally {
        document.removeEventListener("keydown", docKeydownSpy);
        document.removeEventListener("paste", docPasteSpy);
      }
    });
  });
});
