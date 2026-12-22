import type { NimiAppScope, NimiScopeChangeReason, NimiShellElement, NimiShellSlotState } from "@nimiplatform/app-shell";
import type { NimiLocalAppAssetRecord, NimiLocalAppScenarioJob } from "@nimiplatform/sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePanelArtwork } from "./artist-client";
import {
  captureCurrentProjectArchive,
  getMangaGlobals,
  insertArtworkOnCanvas,
  insertTextBubbleOnCanvas,
  loadProjectArchiveToCanvas,
  readCanvasContext,
  uint8ArrayToDataUrl
} from "./canvas-bridge";
import {
  clearMangaProjectArchiveCache,
  computePrefixedSha256,
  connectAndListSavedMangaProjects,
  getCachedMangaProjects,
  importGuestAutoSaveDraftToNimiPc,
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
  isSlotConfiguredAndReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  onNimiSessionCleared,
  resetNimiLifecycleForTests,
  setRequireRuntimeOverride,
  subscribeNimiSession
} from "./runtime";
import { NimiMangaStudioController } from "./studio-ui";
import { extractInsertableLines, streamMangaWriterTurn } from "./writer-client";

interface FakeAssetEntry {
  bytes: Uint8Array;
  sha256: string;
  mediaType: string;
}

function createFakeShell(
  initialScope: NimiAppScope | null = null,
  slotStates: Record<string, NimiShellSlotState | null> = {}
): {
  shell: NimiShellElement;
  setScope: (
    next: NimiAppScope | null,
    options?: { retained?: boolean; reason?: NimiScopeChangeReason; viewKey?: string | null }
  ) => void;
  setSlotState: (slotId: string, state: NimiShellSlotState | null) => void;
  dispatch: (type: string, detail?: unknown) => void;
} {
  const slots = new Map<string, NimiShellSlotState | null>(Object.entries(slotStates));
  const el = document.createElement("nimi-shell") as unknown as {
    scope: NimiAppScope | null;
    snapshot: unknown;
    getSlotState: (slotId: string) => NimiShellSlotState | null;
    dispatchEvent: (event: Event) => boolean;
    addEventListener: HTMLElement["addEventListener"];
  };
  el.scope = initialScope;
  el.snapshot = initialScope
    ? {
        identity: { status: "signed-in", user: { displayName: "Manga Artist", handle: "artist" } },
        revoked: false,
        view: { viewKey: initialScope.viewKey, scope: initialScope }
      }
    : {
        identity: { status: "signed-out" },
        revoked: false,
        view: null
      };
  el.getSlotState = (slotId: string) => slots.get(slotId) ?? null;
  document.body.appendChild(el as unknown as HTMLElement);

  return {
    shell: el as unknown as NimiShellElement,
    setScope(next, options = {}) {
      const retained = options.retained ?? false;
      const reason: NimiScopeChangeReason =
        options.reason ?? (next ? "connected" : retained ? "transient-disconnect" : "signed-out");
      const viewKey = options.viewKey !== undefined ? options.viewKey : (next?.viewKey ?? null);
      el.scope = next;
      el.snapshot =
        next || retained
          ? {
              identity: { status: "signed-in", user: { displayName: "Manga Artist", handle: "artist" } },
              revoked: false,
              view: { viewKey, scope: next }
            }
          : {
              identity: { status: "signed-out" },
              revoked: reason === "revoked",
              view: null
            };
      el.dispatchEvent(
        new CustomEvent("nimi:scope-change", {
          detail: { scope: next, viewKey, retained, reason }
        })
      );
    },
    setSlotState(slotId, state) {
      slots.set(slotId, state);
      el.dispatchEvent(new CustomEvent("nimi:slot-change", { detail: { slotId, slot: state } }));
    },
    dispatch(type, detail) {
      if (type === "nimi:revoked") {
        el.snapshot = { identity: { status: "signed-in" }, revoked: true, view: null };
      }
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
          throw Object.assign(new Error("Precondition failed: sha256 mismatch"), {
            code: "content-conflict",
            reasonCode: "APP_STORAGE_CONTENT_CONFLICT"
          });
        }
      } else if (input.overwrite === false && existing) {
        throw Object.assign(new Error("Asset already exists"), {
          code: "already-exists",
          reasonCode: "APP_STORAGE_ENTRY_ALREADY_EXISTS"
        });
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
        throw Object.assign(new Error("Asset not found"), {
          code: "not-found",
          reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND"
        });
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
    aiConfig?: Record<string, unknown>;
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
      ...(overrides.aiConfig ? { aiConfig: overrides.aiConfig } : {}),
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
  delete win.btmProjectsMap;
  delete win.btmSaveProjectFile;
  delete win.btmShouldSaveCurrentPage;
  delete win.btmUpdateHandleText;
  delete win.clearAllProjectPages;
  delete win.multiLoadLz4;
  delete win.chengeCanvasByGuid;
  delete win.UnsavedGuard;
  delete win.isProjectBusy;
  win.__NIMI_MODE__ = true;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Manga Editor Desu! Nimi Integration", () => {
  describe("Guest-preview passive startup & non-intrusive chrome", () => {
    it("attaches passively to <nimi-shell> without invoking requireNimiRuntime or mounting nag banners", async () => {
      const requireSpy = vi.fn();
      setRequireRuntimeOverride(requireSpy);
      createFakeShell(null);

      initNimiLifecycle();
      const studio = new NimiMangaStudioController();
      studio.mount();
      try {
        expect(getNimiSessionState().nimiMode).toBe(true);
        expect(getNimiSessionState().connected).toBe(false);
        expect(requireSpy).not.toHaveBeenCalled();

        // Drawer mounts closed and contains no intrusive status/guest-draft import banners.
        const drawer = document.getElementById("nimi-manga-studio-drawer");
        expect(drawer?.getAttribute("aria-hidden")).toBe("true");
        expect(document.getElementById("nimi-projects-connection-banner")).toBeNull();
        expect(document.getElementById("nimi-guest-draft-banner")).toBeNull();

        const passiveList = await listSavedMangaProjectsPassive();
        expect(passiveList).toEqual({ connected: false, viewKey: null, entries: [] });
        expect(requireSpy).not.toHaveBeenCalled();
      } finally {
        studio.unmount();
      }
    });

    it("evaluates AI slot readiness via official isNimiSlotReady helper", () => {
      const { shell, setSlotState } = createFakeShell(null, {
        writer: {
          slotId: "writer",
          capabilityContract: "text.generate",
          label: "AI Manga Script & Dialogue",
          modelName: "qwen2.5",
          source: "local",
          posture: "local-configured",
          ready: true
        },
        artist: {
          slotId: "artist",
          capabilityContract: "image.generate",
          label: "AI Panel Artwork",
          modelName: "",
          source: "unset",
          posture: "unset",
          ready: false
        }
      });

      attachNimiShell(shell);
      expect(getNimiSessionState().slotModels.writer?.ready).toBe(true);
      expect(getNimiSessionState().slotModels.artist?.ready).toBe(false);
      expect(isSlotConfiguredAndReady("writer")).toBe(true);
      expect(isSlotConfiguredAndReady("artist")).toBe(false);

      setSlotState("artist", {
        slotId: "artist",
        capabilityContract: "image.generate",
        label: "AI Panel Artwork",
        modelName: "flux-schnell",
        source: "cloud",
        posture: "cloud-configured",
        ready: true
      });
      expect(getNimiSessionState().slotModels.artist?.ready).toBe(true);
      expect(isSlotConfiguredAndReady("artist")).toBe(true);
    });

    it("publishes a new view once when scope and state events share a snapshot", () => {
      const { shell, setScope, dispatch } = createFakeShell(null);
      attachNimiShell(shell);
      const onChange = vi.fn();
      const detach = subscribeNimiSession(onChange);
      try {
        const { scope } = createFakeScope("conn-1");
        setScope(scope, { viewKey: "workspace-A" });
        dispatch("nimi:state-change", { snapshot: shell.snapshot });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(getNimiSessionState().viewKey).toBe("workspace-A");
      } finally {
        detach();
      }
    });

    it("blocks a stale scope and fires session-cleared when the first mounted snapshot is revoked", async () => {
      const { scope } = createFakeScope("old-connection");
      const { shell, dispatch } = createFakeShell(scope);
      dispatch("nimi:revoked");
      const onCleared = vi.fn();
      const unsub = onNimiSessionCleared(onCleared);
      try {
        attachNimiShell(shell);
        expect(onCleared).toHaveBeenCalledTimes(1);
        expect(getNimiSessionState().connected).toBe(false);
        expect(getNimiSessionState().viewKey).toBeNull();
        expect(await listSavedMangaProjectsPassive()).toEqual({ connected: false, viewKey: null, entries: [] });

        setRequireRuntimeOverride(async () => ({ ok: true, scope }));
        expect(await connectAndListSavedMangaProjects()).toEqual({
          status: "connection-required",
          reason: "revoked"
        });
      } finally {
        unsub();
      }
    });

    it("hydrates session and slot state on nimi:ready when static <nimi-shell> upgrades after initial mount", () => {
      const { shell, dispatch } = createFakeShell(null);
      attachNimiShell(shell);
      expect(getNimiSessionState().connected).toBe(false);

      const { scope } = createFakeScope("acct-hydrated");
      (shell as unknown as { scope: NimiAppScope | null }).scope = scope;
      (shell as unknown as { snapshot: unknown }).snapshot = {
        identity: { status: "signed-in", user: { displayName: "Hydrated Artist" } },
        revoked: false,
        view: { viewKey: "acct-hydrated", scope }
      };
      dispatch("nimi:ready");

      expect(getNimiSessionState().connected).toBe(true);
      expect(getNimiSessionState().viewKey).toBe("acct-hydrated");
      expect(getNimiSessionState().accountLabel).toBe("Hydrated Artist");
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

    it("resolves local SD vs cloud image.generate capability profiles and always clears style/quality", async () => {
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
      const doneJob: NimiLocalAppScenarioJob = {
        jobId: "job-art-cap",
        status: "completed",
        progressPercent: 100,
        progressCurrentStep: 10,
        progressTotalSteps: 10,
        reasonCode: "",
        reasonDetail: "",
        artifacts: [
          {
            artifactId: "art-cap-1",
            artifactRole: "primary",
            mimeType: "image/png",
            width: 896,
            height: 1152,
            bytes: pngBytes
          }
        ]
      } as unknown as NimiLocalAppScenarioJob;

      const runWithProfile = async (
        aiConfigSnapshot: unknown,
        input: { aspectRatio?: "1:1" | "3:4" | "16:9"; stylePreset?: "manga-bw" | "anime-color" }
      ) => {
        const submit = vi.fn().mockResolvedValue({ job: doneJob });
        const { scope } = createFakeScope("acct-cap", {
          aiConfig: { get: vi.fn().mockResolvedValue(aiConfigSnapshot) },
          scenarioJobs: { submit, subscribe: vi.fn(), get: vi.fn(), cancel: vi.fn().mockResolvedValue({}) }
        });
        setRequireRuntimeOverride(async () => ({ ok: true, scope }));

        const res = await generatePanelArtwork({
          prompt: "Rooftop samurai duel in rain",
          ...input
        });
        expect(res.ok).toBe(true);
        return submit.mock.calls[0]?.[0];
      };

      const localSnapshot = {
        effectiveSelections: [
          {
            capabilityContract: "image.generate",
            resource: {
              oneofKind: "local",
              local: {
                capabilityProfile: {
                  detail: {
                    oneofKind: "image",
                    image: {
                      supportedAspectRatios: [],
                      supportedSizes: []
                    }
                  }
                }
              }
            }
          }
        ]
      };

      const local3x4 = await runWithProfile(localSnapshot, {
        aspectRatio: "3:4",
        stylePreset: "manga-bw"
      });
      expect(local3x4.size).toBe("896x1152");
      expect(local3x4.aspectRatio).toBe("");
      expect(local3x4.style).toBe("");
      expect(local3x4.quality).toBe("");
      expect(local3x4.prompt).toContain("Black and white Japanese manga");

      const local1x1 = await runWithProfile(localSnapshot, { aspectRatio: "1:1" });
      expect(local1x1.size).toBe("1024x1024");
      expect(local1x1.aspectRatio).toBe("");

      const local16x9 = await runWithProfile(localSnapshot, { aspectRatio: "16:9" });
      expect(local16x9.size).toBe("1344x768");
      expect(local16x9.aspectRatio).toBe("");

      const explicitSized = await runWithProfile(
        {
          effectiveSelections: [
            {
              capabilityContract: "image.generate",
              capabilityProfile: {
                detail: {
                  oneofKind: "image",
                  image: {
                    supportedAspectRatios: [],
                    supportedSizes: ["768x1024", "1024x1024"]
                  }
                }
              }
            }
          ]
        },
        { aspectRatio: "3:4" }
      );
      expect(explicitSized.size).toBe("768x1024");
      expect(explicitSized.aspectRatio).toBe("");

      const cloudSpec = await runWithProfile(
        {
          effectiveSelections: [
            {
              capabilityContract: "image.generate",
              resource: {
                oneofKind: "cloud",
                cloud: {
                  target: {
                    capabilityProfile: {
                      detail: {
                        oneofKind: "image",
                        image: {
                          supportedAspectRatios: ["1:1", "3:4", "16:9"],
                          supportedSizes: ["1K", "2K", "4K"]
                        }
                      }
                    }
                  }
                }
              }
            }
          ]
        },
        { aspectRatio: "3:4", stylePreset: "anime-color" }
      );
      expect(cloudSpec.aspectRatio).toBe("3:4");
      expect(cloudSpec.size).toBe("");
      expect(cloudSpec.style).toBe("");
      expect(cloudSpec.quality).toBe("");
      expect(cloudSpec.prompt).toContain("Vibrant full-color anime");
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

    it("preserves canvas, panel selection, and unsaved edits when artist slot is unconfigured or generation is cancelled", async () => {
      const panelObj = { isPanel: true, left: 40, top: 40, width: 240, height: 320, scaleX: 1, scaleY: 1, set: vi.fn() };
      const textObj = { type: "textbox", text: "Unsaved manual lettering", set: vi.fn() };
      const canvasObjects = [panelObj, textObj];
      const clearAllPagesSpy = vi.fn();
      const markSavedSpy = vi.fn();

      const win = window as unknown as Record<string, unknown>;
      win.canvas = {
        width: 750,
        height: 1050,
        getObjects: () => canvasObjects,
        getActiveObject: () => panelObj,
        setActiveObject: vi.fn(),
        add: vi.fn(),
        renderAll: vi.fn(),
        requestRenderAll: vi.fn()
      };
      win.isPanel = (obj: { isPanel?: boolean }) => Boolean(obj?.isPanel);
      win.clearAllProjectPages = clearAllPagesSpy;
      win.UnsavedGuard = { markSaved: markSavedSpy, isDirty: () => true };

      setRequireRuntimeOverride(async opts => ({
        ok: false,
        reason: "slot-unconfigured",
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: true,
        slotId: opts?.slotId
      }));

      const studio = new NimiMangaStudioController();
      studio.mount();
      try {
        studio.open("artist");
        (document.getElementById("nimi-art-prompt") as HTMLTextAreaElement).value = "Heroic pose";
        (document.getElementById("nimi-art-run-btn") as HTMLButtonElement).click();
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(clearAllPagesSpy).not.toHaveBeenCalled();
        expect(markSavedSpy).not.toHaveBeenCalled();
        expect(readCanvasContext().existingDialogues).toEqual(["Unsaved manual lettering"]);
        expect(readCanvasContext().hasSelectedPanel).toBe(true);
        expect((win.canvas as { getActiveObject: () => unknown }).getActiveObject()).toBe(panelObj);
      } finally {
        studio.unmount();
      }
    });

    it("captures and restores multi-page LZ4 archives via native pipeline without wiping pages on invalid archives", async () => {
      const page1Blob = new Blob([new Uint8Array([1, 2, 3, 4])]);
      const page2Blob = new Blob([new Uint8Array([5, 6, 7, 8])]);
      const pagesMap = new Map<string, { blob?: Blob }>([
        ["page-1", { blob: page1Blob }],
        ["page-2", { blob: page2Blob }]
      ]);
      const clearAllSpy = vi.fn();
      const changeGuidSpy = vi.fn().mockResolvedValue(undefined);
      const updateHandleSpy = vi.fn();
      const markSavedSpy = vi.fn();
      const multiLoadSpy = vi.fn().mockResolvedValue("page-1");

      const win = window as unknown as Record<string, unknown>;
      win.canvas = {
        width: 800,
        height: 1120,
        getObjects: () => [],
        getActiveObject: () => null,
        setActiveObject: vi.fn(),
        add: vi.fn(),
        renderAll: vi.fn(),
        requestRenderAll: vi.fn()
      };
      win.btmProjectsMap = pagesMap;
      win.btmSaveProjectFile = vi.fn().mockResolvedValue(undefined);
      win.btmUpdateHandleText = updateHandleSpy;
      win.clearAllProjectPages = clearAllSpy;
      win.multiLoadLz4 = multiLoadSpy;
      win.chengeCanvasByGuid = changeGuidSpy;
      win.UnsavedGuard = { markSaved: markSavedSpy, isDirty: () => false };
      win.lz4Compressor = {
        mergeLz4Blobs: vi.fn(async (blobs: Blob[]) => new Blob(blobs)),
        unLz4FilesByBuffer: vi.fn(async (buf: ArrayBuffer) =>
          buf.byteLength === 0 ? [] : [{ name: "0.lz4", data: new Uint8Array(buf) }]
        )
      };

      const captured = await captureCurrentProjectArchive();
      expect(captured.format).toBe("lz4");
      expect(captured.pageCount).toBe(2);
      expect(captured.bytes.byteLength).toBe(8);

      // Corrupted/empty LZ4 archive must throw BEFORE clearing existing pages.
      await expect(loadProjectArchiveToCanvas(new Uint8Array(0), "lz4", "replace")).rejects.toThrow(/no pages/i);
      expect(clearAllSpy).not.toHaveBeenCalled();

      // Valid LZ4 archive restores cleanly and marks saved.
      const restored = await loadProjectArchiveToCanvas(captured.bytes, "lz4", "replace");
      expect(clearAllSpy).toHaveBeenCalledTimes(1);
      expect(multiLoadSpy).toHaveBeenCalledTimes(1);
      expect(changeGuidSpy).toHaveBeenCalledWith("page-1");
      expect(updateHandleSpy).toHaveBeenCalledTimes(1);
      expect(markSavedSpy).toHaveBeenCalledTimes(1);
      expect(restored.pageCount).toBe(2);

      // Verify getMangaGlobals resolves global lexical bindings (such as classic-script `const` declarations).
      const g = getMangaGlobals();
      expect(g.btmProjectsMap).toBe(pagesMap);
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

    it("preserves active canvas, speech bubbles, and retained cache on transient disconnect; clears private archive cache only on explicit sign-out/revocation or account switch", async () => {
      const memA = createInMemoryAssetsClient();
      const cancelStreamSpy = vi.fn().mockResolvedValue(undefined);
      let releaseStream!: () => void;
      const waitStream = new Promise<void>(resolve => {
        releaseStream = resolve;
      });
      const streamTurn = vi.fn(async () => ({
        cancel: cancelStreamSpy,
        async *[Symbol.asyncIterator]() {
          yield { type: "delta", text: "Draft line..." };
          await waitStream;
          yield { type: "completed", finishReason: "stop" };
        }
      }));

      const { scope: scopeA } = createFakeScope("connection-1", { assets: memA.assets, streamTurn });
      const { scope: scopeB } = createFakeScope("acct-B");
      const { shell, setScope } = createFakeShell(scopeA);
      setScope(scopeA, { viewKey: "acct-A" });

      // Simulate active Fabric.js manga canvas with a panel and speech bubble.
      const canvasObjects = [
        { type: "polygon", isPanel: true, set: vi.fn() },
        { type: "textbox", text: "Don't wipe my speech bubble!", set: vi.fn() }
      ];
      const clearAllPagesSpy = vi.fn();
      const win = window as unknown as Record<string, unknown>;
      win.canvas = {
        width: 750,
        height: 1050,
        getObjects: () => canvasObjects,
        getActiveObject: () => null,
        setActiveObject: vi.fn(),
        add: vi.fn(),
        renderAll: vi.fn(),
        requestRenderAll: vi.fn()
      };
      win.clearAllProjectPages = clearAllPagesSpy;

      attachNimiShell(shell);
      setRequireRuntimeOverride(async () => ({ ok: true, scope: scopeA }));

      const studio = new NimiMangaStudioController();
      studio.mount();
      try {
        await saveMangaProjectBytesToNimiPc({
          name: "Account A Comic",
          bytes: new Uint8Array([10, 20, 30]),
          payloadFormat: "lz4",
          pageCount: 1,
          canvasWidth: 750,
          canvasHeight: 1050
        });
        expect(getCachedMangaProjects().length).toBe(1);

        // Start an in-flight AI writer stream before transient disconnect.
        const turnPromise = streamMangaWriterTurn({
          mode: "dialogue",
          prompt: "Cliffhanger line",
          includeCanvasContext: false,
          onDelta: vi.fn()
        });
        await new Promise(resolve => setTimeout(resolve, 10));

        // 1. Transient disconnect: aborts active AI stream ONLY — never wipes canvas or private cache.
        setScope(null, { retained: true, reason: "transient-disconnect", viewKey: "acct-A" });
        releaseStream();
        const turnRes = await turnPromise;
        expect(turnRes.ok).toBe(false);
        expect(cancelStreamSpy).toHaveBeenCalled();

        expect(getNimiSessionState().connected).toBe(false);
        expect(getNimiSessionState().viewKey).toBe("acct-A");
        expect(getCachedMangaProjects().length).toBe(1);
        expect(clearAllPagesSpy).not.toHaveBeenCalled();
        expect(readCanvasContext().existingDialogues).toEqual(["Don't wipe my speech bubble!"]);

        const offline = await listSavedMangaProjectsPassive();
        expect(offline.viewKey).toBe("acct-A");
        expect(offline.entries).toHaveLength(1);
        const { scope: freshScope } = createFakeScope("connection-2", { assets: memA.assets });
        setScope(freshScope, { retained: true, reason: "connected", viewKey: "acct-A" });
        expect(getCachedMangaProjects()).toHaveLength(1);
        expect(getNimiSessionState().viewKey).toBe("acct-A");

        // 2. Explicit sign-out: clears private Nimi PC project archive cache while still preserving canvas & speech bubbles.
        setScope(null, { retained: false, reason: "signed-out", viewKey: null });
        expect(getNimiSessionState().connected).toBe(false);
        expect(getNimiSessionState().viewKey).toBeNull();
        expect(getCachedMangaProjects().length).toBe(0);
        expect(clearAllPagesSpy).not.toHaveBeenCalled();
        expect(readCanvasContext().existingDialogues).toEqual(["Don't wipe my speech bubble!"]);

        // 3. Reconnect as Account A, save again, then switch to Account B -> Account A cache cleared immediately.
        setScope(scopeA, { retained: false, reason: "connected", viewKey: "acct-A" });
        await saveMangaProjectBytesToNimiPc({
          name: "Account A Comic v2",
          bytes: new Uint8Array([40, 50, 60]),
          payloadFormat: "lz4",
          pageCount: 1,
          canvasWidth: 750,
          canvasHeight: 1050
        });
        expect(getCachedMangaProjects().length).toBe(2);

        setScope(scopeB, { retained: false, reason: "connected", viewKey: "acct-B" });
        expect(getCachedMangaProjects().length).toBe(0);
        expect(readCanvasContext().existingDialogues).toEqual(["Don't wipe my speech bubble!"]);
      } finally {
        studio.unmount();
        delete win.clearAllProjectPages;
      }
    });

    it("handles official SDK storage not-found errors across Electron and gRPC/remote carriers and rethrows unexpected failures", async () => {
      // Electron BridgeError hyphenated code ('not-found')
      const electronNotFoundAssets = {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(),
        remove: vi.fn(),
        read: vi.fn().mockRejectedValue(Object.assign(new Error("Missing"), { code: "not-found" }))
      };
      const { scope: scopeElectron } = createFakeScope("acct-electron", {
        assets: electronNotFoundAssets as unknown as ReturnType<typeof createInMemoryAssetsClient>["assets"]
      });
      const { shell: shellElectron } = createFakeShell(scopeElectron);
      attachNimiShell(shellElectron);

      const electronRes = await listSavedMangaProjectsPassive();
      expect(electronRes).toEqual({ connected: true, viewKey: "acct-electron", entries: [] });

      // Remote / gRPC APP_STORAGE_ENTRY_NOT_FOUND
      resetNimiLifecycleForTests();
      clearMangaProjectArchiveCache();
      const grpcNotFoundAssets = {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(),
        remove: vi.fn(),
        read: vi.fn().mockRejectedValue(Object.assign(new Error("Missing"), { reasonCode: "APP_STORAGE_ENTRY_NOT_FOUND" }))
      };
      const { scope: scopeGrpc } = createFakeScope("acct-grpc", {
        assets: grpcNotFoundAssets as unknown as ReturnType<typeof createInMemoryAssetsClient>["assets"]
      });
      const { shell: shellGrpc } = createFakeShell(scopeGrpc);
      attachNimiShell(shellGrpc);

      const grpcRes = await listSavedMangaProjectsPassive();
      expect(grpcRes).toEqual({ connected: true, viewKey: "acct-grpc", entries: [] });

      // Unrelated storage error must NOT be swallowed as not-found.
      resetNimiLifecycleForTests();
      clearMangaProjectArchiveCache();
      const brokenAssets = {
        stat: vi.fn(),
        list: vi.fn(),
        write: vi.fn(),
        remove: vi.fn(),
        read: vi.fn().mockRejectedValue(Object.assign(new Error("Disk I/O failure"), { code: "INTERNAL" }))
      };
      const { scope: scopeBroken } = createFakeScope("acct-broken", {
        assets: brokenAssets as unknown as ReturnType<typeof createInMemoryAssetsClient>["assets"]
      });
      const { shell: shellBroken } = createFakeShell(scopeBroken);
      attachNimiShell(shellBroken);

      await expect(listSavedMangaProjectsPassive()).rejects.toThrow(/Disk I\/O failure/);

      // Index CAS retries once on official conflict error (APP_STORAGE_CONTENT_CONFLICT).
      resetNimiLifecycleForTests();
      clearMangaProjectArchiveCache();
      const mem = createInMemoryAssetsClient();
      let injectedConflict = false;
      const flakyAssets = {
        ...mem.assets,
        async write(input: Parameters<typeof mem.assets.write>[0]) {
          if (input.relativePath === MANGA_ARCHIVE_INDEX_PATH && !injectedConflict) {
            injectedConflict = true;
            throw Object.assign(new Error("Concurrent edit"), {
              reasonCode: "APP_STORAGE_CONTENT_CONFLICT"
            });
          }
          return mem.assets.write(input);
        }
      };
      const { scope: scopeRetry } = createFakeScope("acct-retry", {
        assets: flakyAssets as unknown as ReturnType<typeof createInMemoryAssetsClient>["assets"]
      });
      setRequireRuntimeOverride(async () => ({ ok: true, scope: scopeRetry }));
      const retrySaved = await saveMangaProjectBytesToNimiPc({
        name: "Conflict Retry Comic",
        bytes: new Uint8Array([9, 8, 7]),
        payloadFormat: "lz4",
        pageCount: 1,
        canvasWidth: 750,
        canvasHeight: 1050
      });
      expect(retrySaved.status).toBe("saved");
      expect(injectedConflict).toBe(true);
    });

    it("returns quietly without redundant error notices when requireNimiRuntime reports connection-required", async () => {
      const toastSpy = vi.fn();
      const toastErrorSpy = vi.fn();
      const win = window as unknown as Record<string, unknown>;
      win.createToast = toastSpy;
      win.createToastError = toastErrorSpy;

      setRequireRuntimeOverride(async opts => ({
        ok: false,
        reason: "disconnected",
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: true,
        ...(opts?.slotId ? { slotId: opts.slotId } : {})
      }));

      const studio = new NimiMangaStudioController();
      studio.mount();
      try {
        studio.open("writer");
        const promptEl = document.getElementById("nimi-writer-prompt") as HTMLTextAreaElement;
        promptEl.value = "Write a tense rooftop exchange";
        (document.getElementById("nimi-writer-run-btn") as HTMLButtonElement).click();
        await new Promise(resolve => setTimeout(resolve, 10));

        const writerStatus = document.getElementById("nimi-writer-status");
        expect(writerStatus?.textContent).toBe("");
        expect(writerStatus?.classList.contains("is-error")).toBe(false);

        studio.selectTab("artist");
        const artPromptEl = document.getElementById("nimi-art-prompt") as HTMLTextAreaElement;
        artPromptEl.value = "Rainy shonen duel";
        (document.getElementById("nimi-art-run-btn") as HTMLButtonElement).click();
        await new Promise(resolve => setTimeout(resolve, 10));

        const artStatus = document.getElementById("nimi-art-status");
        expect(artStatus?.textContent).toBe("");
        expect(artStatus?.classList.contains("is-error")).toBe(false);

        studio.selectTab("projects");
        (document.getElementById("nimi-project-save-btn") as HTMLButtonElement).click();
        await new Promise(resolve => setTimeout(resolve, 10));

        const projectsStatus = document.getElementById("nimi-projects-status");
        expect(projectsStatus?.textContent).toBe("");
        expect(projectsStatus?.classList.contains("is-error")).toBe(false);

        expect(toastSpy).not.toHaveBeenCalled();
        expect(toastErrorSpy).not.toHaveBeenCalled();
      } finally {
        studio.unmount();
        delete win.createToast;
        delete win.createToastError;
      }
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

    it("prevents stale async archive reads from backfilling cache or clobbering UI across disconnect, account switch, and re-login", async () => {
      const memA = createInMemoryAssetsClient();
      const memA2 = createInMemoryAssetsClient();
      const memB = createInMemoryAssetsClient();

      // Seed Account A (stale session), Account A (post-relogin fresh state), and Account B archives cleanly.
      const { scope: seedA } = createFakeScope("seed-conn-a", { assets: memA.assets });
      setRequireRuntimeOverride(async () => ({ ok: true, scope: seedA }));
      await saveMangaProjectBytesToNimiPc({
        name: "Account A Original",
        bytes: new Uint8Array([1, 2, 3]),
        payloadFormat: "lz4",
        pageCount: 1,
        canvasWidth: 750,
        canvasHeight: 1050
      });

      const { scope: seedA2 } = createFakeScope("seed-conn-a2", { assets: memA2.assets });
      setRequireRuntimeOverride(async () => ({ ok: true, scope: seedA2 }));
      await saveMangaProjectBytesToNimiPc({
        name: "Account A Re-Logged-In Fresh",
        bytes: new Uint8Array([7, 8, 9]),
        payloadFormat: "lz4",
        pageCount: 3,
        canvasWidth: 750,
        canvasHeight: 1050
      });

      const { scope: seedB } = createFakeScope("seed-conn-b", { assets: memB.assets });
      setRequireRuntimeOverride(async () => ({ ok: true, scope: seedB }));
      await saveMangaProjectBytesToNimiPc({
        name: "Account B Exclusive",
        bytes: new Uint8Array([4, 5, 6]),
        payloadFormat: "lz4",
        pageCount: 2,
        canvasWidth: 750,
        canvasHeight: 1050
      });

      clearMangaProjectArchiveCache();

      // Wrap Account A reads with a controllable gate so we can resolve them AFTER session changes.
      let releaseDelayedReadA!: () => void;
      let gatedReadA = false;
      const slowAssetsA = {
        ...memA.assets,
        async read(input: { relativePath: string }) {
          if (gatedReadA && input.relativePath === MANGA_ARCHIVE_INDEX_PATH) {
            gatedReadA = false;
            await new Promise<void>(resolve => {
              releaseDelayedReadA = resolve;
            });
          }
          return memA.assets.read(input);
        }
      };

      const { scope: scopeA1 } = createFakeScope("connection-1", { assets: slowAssetsA });
      const { scope: scopeA2 } = createFakeScope("connection-2", { assets: memA2.assets });
      const { scope: scopeB1 } = createFakeScope("connection-3", { assets: memB.assets });

      // Stable snapshot.view.viewKey ("web-A") is completely distinct from ephemeral scope.viewKey ("connection-1").
      const { shell, setScope } = createFakeShell(null);
      attachNimiShell(shell);
      setScope(scopeA1, { retained: false, reason: "connected", viewKey: "web-A" });
      expect(getNimiSessionState().viewKey).toBe("web-A");

      const studio = new NimiMangaStudioController();
      studio.mount();
      try {
        // 1. Prime cache for web-A via normal read.
        const initial = await listSavedMangaProjectsPassive();
        expect(initial.connected).toBe(true);
        expect(initial.viewKey).toBe("web-A");
        expect(initial.entries.map(e => e.name)).toEqual(["Account A Original"]);

        // 2. Start a slow read on connection-1, then switch to Account B ("web-B") BEFORE it resolves.
        gatedReadA = true;
        studio.open("projects");
        await vi.waitFor(() => expect(releaseDelayedReadA).toBeDefined());

        // Account B connects and finishes rendering its own projects first.
        setScope(scopeB1, { retained: false, reason: "connected", viewKey: "web-B" });
        await vi.waitFor(() => {
          expect(document.getElementById("nimi-project-list")?.textContent).toContain("Account B Exclusive");
        });

        // Now release Account A's stale in-flight read -> must NEVER backfill cache or overwrite Account B's UI!
        releaseDelayedReadA();
        await new Promise(resolve => setTimeout(resolve, 15));

        expect(getNimiSessionState().viewKey).toBe("web-B");
        expect(getCachedMangaProjects().map(e => e.name)).toEqual(["Account B Exclusive"]);
        const listText = document.getElementById("nimi-project-list")?.textContent ?? "";
        expect(listText).toContain("Account B Exclusive");
        expect(listText).not.toContain("Account A Original");

        // 3. Re-login to Account A ("web-A" with connection-1), start a slow read, sign out, re-login ("web-A" with connection-2).
        setScope(null, { retained: false, reason: "signed-out", viewKey: null });
        setScope(scopeA1, { retained: false, reason: "connected", viewKey: "web-A" });
        gatedReadA = true;
        const staleReloginRead = listSavedMangaProjectsPassive();
        await vi.waitFor(() => expect(releaseDelayedReadA).toBeDefined());

        // Sign out and re-login with connection-2 (same stable viewKey "web-A", fresh scope & data).
        setScope(null, { retained: false, reason: "signed-out", viewKey: null });
        expect(getCachedMangaProjects()).toEqual([]);
        setScope(scopeA2, { retained: false, reason: "connected", viewKey: "web-A" });
        await vi.waitFor(() => {
          expect(document.getElementById("nimi-project-list")?.textContent).toContain("Account A Re-Logged-In Fresh");
        });

        // Release connection-1's stale read -> must NOT overwrite connection-2's fresh cache or UI!
        releaseDelayedReadA();
        const staleRes = await staleReloginRead;
        expect(staleRes).toEqual({ connected: false, viewKey: null, entries: [] });
        expect(getCachedMangaProjects().map(e => e.name)).toEqual(["Account A Re-Logged-In Fresh"]);
        expect(document.getElementById("nimi-project-list")?.textContent).toContain("Account A Re-Logged-In Fresh");

        // Fresh connectAndListSavedMangaProjects on connection-2 succeeds with stable viewKey "web-A".
        setRequireRuntimeOverride(async () => ({ ok: true, scope: scopeA2 }));
        const freshRes = await connectAndListSavedMangaProjects();
        expect(freshRes.status).toBe("connected");
        if (freshRes.status === "connected") {
          expect(freshRes.viewKey).toBe("web-A");
          expect(freshRes.entries.map(e => e.name)).toEqual(["Account A Re-Logged-In Fresh"]);
        }

        // 4. Same-view transient disconnect during a slow read preserves previously cached entries instead of wiping them.
        setScope(scopeA1, { retained: true, reason: "connected", viewKey: "web-A" });
        gatedReadA = true;
        const transientRead = listSavedMangaProjectsPassive();
        await vi.waitFor(() => expect(releaseDelayedReadA).toBeDefined());
        setScope(null, { retained: true, reason: "transient-disconnect", viewKey: "web-A" });
        releaseDelayedReadA();
        const transientRes = await transientRead;
        expect(transientRes.connected).toBe(false);
        expect(transientRes.viewKey).toBe("web-A");
        expect(transientRes.entries.map(e => e.name)).toEqual(["Account A Re-Logged-In Fresh"]);
        expect(getCachedMangaProjects().map(e => e.name)).toEqual(["Account A Re-Logged-In Fresh"]);
      } finally {
        studio.unmount();
      }
    });

    it("stops in-flight archive writes and loads immediately on revocation or account switch", async () => {
      const memA = createInMemoryAssetsClient();
      let releaseWriteA!: () => void;
      let blockPayloadWrite = true;
      const writeSpy = vi.fn(async (input: Parameters<typeof memA.assets.write>[0]) => {
        if (blockPayloadWrite && input.relativePath !== MANGA_ARCHIVE_INDEX_PATH) {
          blockPayloadWrite = false;
          await new Promise<void>(resolve => {
            releaseWriteA = resolve;
          });
        }
        return memA.assets.write(input);
      });
      const controlledAssets = { ...memA.assets, write: writeSpy };

      const { scope: scopeA } = createFakeScope("connection-write-1", { assets: controlledAssets });
      const { shell, setScope, dispatch } = createFakeShell(null);
      attachNimiShell(shell);
      setScope(scopeA, { retained: false, reason: "connected", viewKey: "web-write-A" });
      setRequireRuntimeOverride(async () => ({ ok: true, scope: scopeA }));

      const pendingSave = saveMangaProjectBytesToNimiPc({
        name: "Mid-Flight Revoked Comic",
        bytes: new Uint8Array([9, 9, 9]),
        payloadFormat: "lz4",
        pageCount: 1,
        canvasWidth: 750,
        canvasHeight: 1050
      });

      await vi.waitFor(() => expect(releaseWriteA).toBeDefined());
      // Revoke session while payload write is still in flight.
      dispatch("nimi:revoked");
      releaseWriteA();

      const saveRes = await pendingSave;
      expect(saveRes).toEqual({ status: "connection-required", reason: "revoked" });
      // Must NOT have proceeded to commit the index after revocation!
      expect(writeSpy.mock.calls.some(call => call[0].relativePath === MANGA_ARCHIVE_INDEX_PATH)).toBe(false);
      expect(getCachedMangaProjects()).toEqual([]);
    });
  });

  describe("Drawer Keyboard Isolation", () => {
    it("stops keydown/paste propagation inside Nimi AI Manga Studio drawer so global Fabric.js shortcuts never fire", () => {
      const docKeydownSpy = vi.fn();
      const docPasteSpy = vi.fn();
      document.addEventListener("keydown", docKeydownSpy);
      document.addEventListener("paste", docPasteSpy);

      const studio = new NimiMangaStudioController();
      try {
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
        studio.unmount();
        document.removeEventListener("keydown", docKeydownSpy);
        document.removeEventListener("paste", docPasteSpy);
      }
    });
  });
});
