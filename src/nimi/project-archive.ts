import type { NimiLocalAppAssetRecord, NimiLocalAppAssetsClient } from "@nimiplatform/sdk/app";
import {
  captureCurrentProjectArchive,
  loadProjectArchiveToCanvas,
  mergeAutoSaveDraftToLz4Bytes,
  readLocalAutoSaveDraft,
  type LocalGuestAutoSaveSummary
} from "./canvas-bridge";
import {
  getPassiveNimiScope,
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  onNimiSessionCleared
} from "./runtime";

export const MANGA_ARCHIVE_FORMAT = "manga-editor-desu.nimi-project-archive/v1";
export const MANGA_ARCHIVE_INDEX_PATH = "manga-editor-desu/v1/projects-index.json";
export const MANGA_ARCHIVE_PROJECTS_PREFIX = "manga-editor-desu/v1/projects/";
const ASSET_WRITE_CHUNK_BYTES = 512 * 1024;
const MAX_SAVED_PROJECTS = 40;

export interface SavedMangaProjectEntry {
  readonly id: string;
  readonly name: string;
  readonly savedAt: string;
  readonly pageCount: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly payloadFormat: "lz4" | "json";
  readonly assetPath: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface MangaProjectArchiveIndex {
  readonly format: typeof MANGA_ARCHIVE_FORMAT;
  readonly revision: number;
  readonly updatedAt: string;
  readonly entries: readonly SavedMangaProjectEntry[];
}

export type ProjectAssetsClient = Pick<NimiLocalAppAssetsClient, "stat" | "list" | "write" | "read" | "remove">;

export interface SaveMangaProjectInput {
  readonly id?: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly payloadFormat: "lz4" | "json";
  readonly pageCount: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

export type SaveMangaProjectResult =
  | { readonly status: "saved"; readonly entry: SavedMangaProjectEntry }
  | { readonly status: "connection-required"; readonly reason: string };

export type LoadMangaProjectResult =
  | { readonly status: "loaded"; readonly entry: SavedMangaProjectEntry; readonly bytes: Uint8Array }
  | { readonly status: "connection-required"; readonly reason: string }
  | { readonly status: "not-found" };

export type RemoveMangaProjectResult =
  | { readonly status: "removed" }
  | { readonly status: "connection-required"; readonly reason: string };

interface CachedArchiveState {
  viewKey: string;
  entries: SavedMangaProjectEntry[];
  indexSha256: string | null;
  revision: number;
}

let cachedState: CachedArchiveState | null = null;
const dismissedGuestPromptViewKeys = new Set<string>();

onNimiSessionCleared(() => {
  cachedState = null;
  dismissedGuestPromptViewKeys.clear();
});

export function clearMangaProjectArchiveCache(): void {
  cachedState = null;
  dismissedGuestPromptViewKeys.clear();
}

export function isGuestDraftImportDismissed(viewKey: string | null): boolean {
  return Boolean(viewKey && dismissedGuestPromptViewKeys.has(viewKey));
}

export function dismissGuestDraftImportPrompt(viewKey: string | null): void {
  if (viewKey) dismissedGuestPromptViewKeys.add(viewKey);
}

export function getCachedMangaProjects(): readonly SavedMangaProjectEntry[] {
  return cachedState?.entries ?? [];
}

export async function computePrefixedSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}

export async function readAssetBytes(
  assets: Pick<NimiLocalAppAssetsClient, "read">,
  relativePath: string
): Promise<{ asset: NimiLocalAppAssetRecord; bytes: Uint8Array }> {
  const result = await assets.read({ relativePath });
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of result.body) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { asset: result.asset, bytes: merged };
}

function asChunkedStream(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      if (bytes.byteLength === 0) return;
      for (let offset = 0; offset < bytes.byteLength; offset += ASSET_WRITE_CHUNK_BYTES) {
        yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + ASSET_WRITE_CHUNK_BYTES));
      }
    }
  };
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; reasonCode?: unknown; status?: unknown; message?: unknown };
  const text =
    `${String(record.code ?? "")} ${String(record.reasonCode ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return (
    record.status === 404 ||
    text.includes("not-found") ||
    text.includes("not_found") ||
    text.includes("not found") ||
    text.includes("enoent") ||
    text.includes("missing")
  );
}

function isConflictError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as { code?: unknown; reasonCode?: unknown; status?: unknown; message?: unknown };
  const text =
    `${String(record.code ?? "")} ${String(record.reasonCode ?? "")} ${String(record.message ?? "")}`.toLowerCase();
  return (
    record.status === 409 ||
    record.status === 412 ||
    text.includes("conflict") ||
    text.includes("precondition") ||
    text.includes("already_exists") ||
    text.includes("already exists") ||
    text.includes("sha256") ||
    text.includes("mismatch")
  );
}

function parseArchiveIndex(bytes: Uint8Array): MangaProjectArchiveIndex {
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!parsed || typeof parsed !== "object" || (parsed as { format?: unknown }).format !== MANGA_ARCHIVE_FORMAT) {
    throw new Error("Invalid Manga Editor Desu! Nimi PC project index format.");
  }
  const index = parsed as MangaProjectArchiveIndex;
  if (!Array.isArray(index.entries) || typeof index.revision !== "number") {
    throw new Error("Corrupted Nimi PC project archive index metadata.");
  }
  return index;
}

async function readIndex(
  assets: ProjectAssetsClient
): Promise<{ index: MangaProjectArchiveIndex | null; sha256: string | null }> {
  try {
    const read = await readAssetBytes(assets, MANGA_ARCHIVE_INDEX_PATH);
    return { index: parseArchiveIndex(read.bytes), sha256: read.asset.sha256 };
  } catch (error) {
    if (isNotFoundError(error)) return { index: null, sha256: null };
    throw error;
  }
}

function sanitizeSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return cleaned || "manga-project";
}

function generateProjectId(slug: string): string {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `mp-${slug.slice(0, 16)}-${suffix}`;
}

async function commitIndexUpdate(
  assets: ProjectAssetsClient,
  updater: (current: MangaProjectArchiveIndex | null) => {
    entries: SavedMangaProjectEntry[];
    prunePaths: string[];
  }
): Promise<{ index: MangaProjectArchiveIndex; sha256: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { index: current, sha256: expectedSha256 } = await readIndex(assets);
    const { entries, prunePaths } = updater(current);
    const nextIndex: MangaProjectArchiveIndex = {
      format: MANGA_ARCHIVE_FORMAT,
      revision: (current?.revision ?? 0) + 1,
      updatedAt: new Date().toISOString(),
      entries: entries.slice(0, MAX_SAVED_PROJECTS)
    };
    const indexBytes = new TextEncoder().encode(`${JSON.stringify(nextIndex, null, 2)}\n`);

    try {
      // SDK contract: NEVER combine `expectedSha256` with `overwrite`.
      const record =
        expectedSha256 !== null
          ? await assets.write({
              relativePath: MANGA_ARCHIVE_INDEX_PATH,
              body: indexBytes,
              mediaType: "application/json",
              expectedSha256
            })
          : await assets.write({
              relativePath: MANGA_ARCHIVE_INDEX_PATH,
              body: indexBytes,
              mediaType: "application/json",
              overwrite: false
            });

      for (const obsoletePath of prunePaths) {
        void assets.remove(obsoletePath).catch(() => undefined);
      }
      return { index: nextIndex, sha256: record.sha256 };
    } catch (error) {
      if (attempt === 0 && isConflictError(error)) continue;
      throw error;
    }
  }
  throw new Error("Could not update Nimi PC manga project index due to concurrent edits.");
}

/**
 * Passive listing: reads the authenticated account's saved projects ONLY if already connected.
 * Never opens Nimi Center or prompts for sign-in.
 */
export async function listSavedMangaProjectsPassive(): Promise<{
  connected: boolean;
  viewKey: string | null;
  entries: SavedMangaProjectEntry[];
}> {
  const scope = getPassiveNimiScope();
  if (!scope) {
    cachedState = null;
    return { connected: false, viewKey: null, entries: [] };
  }

  const { index, sha256 } = await readIndex(scope.client.storage.assets);
  const entries = [...(index?.entries ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  cachedState = {
    viewKey: scope.viewKey,
    entries,
    indexSha256: sha256,
    revision: index?.revision ?? 0
  };
  return { connected: true, viewKey: scope.viewKey, entries };
}

/** Explicit user-initiated connect & list. */
export async function connectAndListSavedMangaProjects(): Promise<
  | { status: "connected"; viewKey: string; entries: SavedMangaProjectEntry[] }
  | { status: "connection-required"; reason: string }
> {
  const guard = await guardNimiRuntime({
    feature: "Nimi PC Saved Manga Projects",
    action: "storage"
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { status: "connection-required", reason: guard.reason };
    }
    throw new Error("Nimi PC Saved Manga Projects unavailable.");
  }

  const { index, sha256 } = await readIndex(guard.scope.client.storage.assets);
  const entries = [...(index?.entries ?? [])].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  cachedState = {
    viewKey: guard.scope.viewKey,
    entries,
    indexSha256: sha256,
    revision: index?.revision ?? 0
  };
  return { status: "connected", viewKey: guard.scope.viewKey, entries };
}

export async function saveMangaProjectBytesToNimiPc(
  input: SaveMangaProjectInput
): Promise<SaveMangaProjectResult> {
  const guard = await guardNimiRuntime({
    feature: "Save Manga Project to Nimi PC",
    action: "storage"
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { status: "connection-required", reason: guard.reason };
    }
    throw new Error("Unable to save manga project to Nimi PC.");
  }

  const scope = guard.scope;
  if (scope.signal.aborted) {
    return { status: "connection-required", reason: "disconnected" };
  }

  const assets = scope.client.storage.assets;
  const sha256 = await computePrefixedSha256(input.bytes);
  const shortHash = sha256.slice("sha256:".length, "sha256:".length + 12);
  const savedAt = new Date().toISOString();
  const stamp = savedAt.replace(/[^0-9]/g, "").slice(0, 14);
  const trimmedName = input.name.trim() || `Manga Project ${stamp.slice(0, 8)}`;
  const slug = sanitizeSlug(trimmedName);
  const id = input.id?.trim() || generateProjectId(slug);
  const ext = input.payloadFormat === "lz4" ? "lz4" : "json";
  const assetPath = `${MANGA_ARCHIVE_PROJECTS_PREFIX}${slug}-${stamp}-${shortHash}.${ext}`;

  const written = await assets.write({
    relativePath: assetPath,
    body: input.bytes.byteLength > ASSET_WRITE_CHUNK_BYTES ? asChunkedStream(input.bytes) : input.bytes,
    mediaType: input.payloadFormat === "lz4" ? "application/octet-stream" : "application/json",
    overwrite: true
  });

  if (written.sha256 !== sha256 || written.sizeBytes !== input.bytes.byteLength) {
    throw new Error(
      `Nimi PC project integrity verification failed: expected ${sha256} (${input.bytes.byteLength} B), got ${written.sha256} (${written.sizeBytes} B)`
    );
  }

  const entry: SavedMangaProjectEntry = {
    id,
    name: trimmedName,
    savedAt,
    pageCount: Math.max(1, input.pageCount),
    canvasWidth: input.canvasWidth,
    canvasHeight: input.canvasHeight,
    payloadFormat: input.payloadFormat,
    assetPath,
    sha256,
    sizeBytes: input.bytes.byteLength
  };

  const committed = await commitIndexUpdate(assets, current => {
    const prev = current?.entries ?? [];
    const existing = prev.find(item => item.id === id);
    const prunePaths = existing && existing.assetPath !== assetPath ? [existing.assetPath] : [];
    const merged = [entry, ...prev.filter(item => item.id !== id)];
    return { entries: merged, prunePaths };
  });

  cachedState = {
    viewKey: scope.viewKey,
    entries: [...committed.index.entries],
    indexSha256: committed.sha256,
    revision: committed.index.revision
  };

  return { status: "saved", entry };
}

export async function saveActiveCanvasProjectToNimiPc(name: string): Promise<SaveMangaProjectResult> {
  // Check Nimi connection first so we open Nimi Center immediately without doing unnecessary compression work if disconnected.
  const guard = await guardNimiRuntime({
    feature: "Save Manga Project to Nimi PC",
    action: "storage"
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { status: "connection-required", reason: guard.reason };
    }
    throw new Error("Unable to save manga project to Nimi PC.");
  }

  const captured = await captureCurrentProjectArchive();
  return saveMangaProjectBytesToNimiPc({
    name,
    bytes: captured.bytes,
    payloadFormat: captured.format,
    pageCount: captured.pageCount,
    canvasWidth: captured.canvasWidth,
    canvasHeight: captured.canvasHeight
  });
}

export async function loadMangaProjectBytesFromNimiPc(entryId: string): Promise<LoadMangaProjectResult> {
  const guard = await guardNimiRuntime({
    feature: "Open Manga Project from Nimi PC",
    action: "storage"
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { status: "connection-required", reason: guard.reason };
    }
    throw new Error("Unable to open manga project from Nimi PC.");
  }

  const assets = guard.scope.client.storage.assets;
  const { index } = await readIndex(assets);
  const entry = index?.entries.find(item => item.id === entryId);
  if (!entry) return { status: "not-found" };

  const read = await readAssetBytes(assets, entry.assetPath);
  const actualSha = await computePrefixedSha256(read.bytes);
  if (actualSha !== entry.sha256) {
    throw new Error(
      `Saved manga project integrity check failed for "${entry.name}": expected ${entry.sha256}, got ${actualSha}`
    );
  }

  return { status: "loaded", entry, bytes: read.bytes };
}

export async function openMangaProjectFromNimiPc(
  entryId: string,
  mode: "replace" | "append" = "replace"
): Promise<LoadMangaProjectResult> {
  const result = await loadMangaProjectBytesFromNimiPc(entryId);
  if (result.status !== "loaded") return result;
  await loadProjectArchiveToCanvas(result.bytes, result.entry.payloadFormat, mode);
  return result;
}

export async function removeMangaProjectFromNimiPc(entryId: string): Promise<RemoveMangaProjectResult> {
  const guard = await guardNimiRuntime({
    feature: "Delete Nimi PC Saved Manga Project",
    action: "storage"
  });
  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { status: "connection-required", reason: guard.reason };
    }
    throw new Error("Unable to remove saved manga project from Nimi PC.");
  }

  const assets = guard.scope.client.storage.assets;
  const committed = await commitIndexUpdate(assets, current => {
    const prev = current?.entries ?? [];
    const target = prev.find(item => item.id === entryId);
    return {
      entries: prev.filter(item => item.id !== entryId),
      prunePaths: target ? [target.assetPath] : []
    };
  });

  cachedState = {
    viewKey: guard.scope.viewKey,
    entries: [...committed.index.entries],
    indexSha256: committed.sha256,
    revision: committed.index.revision
  };
  return { status: "removed" };
}

/**
 * Explicit user-initiated import of the local guest browser auto-save into Nimi PC.
 * Never called automatically on sign-in or startup.
 */
export async function importGuestAutoSaveDraftToNimiPc(
  draftOverride?: LocalGuestAutoSaveSummary | null,
  customName?: string
): Promise<SaveMangaProjectResult | null> {
  const draft = draftOverride ?? (await readLocalAutoSaveDraft());
  if (!draft || !draft.exists || draft.pages.length === 0) return null;

  const bytes = await mergeAutoSaveDraftToLz4Bytes(draft);
  const dateLabel = new Date(draft.timestamp).toISOString().slice(0, 16).replace("T", " ");
  return saveMangaProjectBytesToNimiPc({
    name: customName?.trim() || `Imported Guest Draft (${dateLabel})`,
    bytes,
    payloadFormat: "lz4",
    pageCount: draft.pageCount,
    canvasWidth: 750,
    canvasHeight: 850
  });
}
