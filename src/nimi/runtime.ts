import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeReason,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
  requireNimiRuntime,
  waitForNimiShell
} from "@nimiplatform/app-shell";

export { isNimiConnectionRequiredResult, isNimiSlotReady, NIMI_CONNECTION_REQUIRED_REASON_CODE };

export const WRITER_SLOT_ID = "writer";
export const ARTIST_SLOT_ID = "artist";

export type RequireRuntimeFn = (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>;

export interface NimiSlotSummary {
  readonly modelName: string;
  readonly source: string;
  readonly posture: string;
  readonly ready: boolean;
}

export interface NimiSessionState {
  readonly nimiMode: boolean;
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly accountLabel: string | null;
  readonly slotModels: Readonly<Record<string, NimiSlotSummary>>;
}

type SessionListener = (state: NimiSessionState) => void;
type ClearListener = (reason: string) => void;

const sessionListeners = new Set<SessionListener>();
const clearListeners = new Set<ClearListener>();
const activeOperations = new Set<(reason: string) => void>();

let customRequireRuntime: RequireRuntimeFn | null = null;
let initialized = false;
let attachedShell: NimiShellElement | null = null;
let cleanupShellListeners: (() => void) | null = null;
let activeScope: NimiAppScope | null = null;
let activeViewKey: string | null = null;
let lastRevoked = false;

let sessionState: NimiSessionState = {
  nimiMode: false,
  connected: false,
  viewKey: null,
  accountLabel: null,
  slotModels: {}
};

export function isNimiRuntimeBuild(): boolean {
  if (typeof globalThis !== "undefined") {
    const g = globalThis as {
      __NIMI_APP_SHELL_BOOTSTRAP__?: unknown;
      __NIMI_MODE__?: unknown;
    };
    if (g.__NIMI_APP_SHELL_BOOTSTRAP__ || g.__NIMI_MODE__) return true;
  }
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    if (document.querySelector("nimi-shell") !== null) return true;
  }
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  return env?.VITE_NIMI_MODE === "1";
}

export class NimiConnectionRequiredError extends Error {
  readonly code = NIMI_CONNECTION_REQUIRED_REASON_CODE;
  readonly reason: NimiRequireRuntimeReason;
  readonly prompted: boolean;
  readonly slotId?: string;
  readonly feature?: string;

  constructor(result: NimiRequireRuntimeBlockedResult, feature?: string) {
    super(formatConnectionRequiredReason(result.reason, feature, result.slotId));
    this.name = "NimiConnectionRequiredError";
    this.reason = result.reason;
    this.prompted = result.prompted;
    if (result.slotId !== undefined) this.slotId = result.slotId;
    if (feature !== undefined) this.feature = feature;
  }
}

export function isNimiConnectionRequiredError(error: unknown): error is NimiConnectionRequiredError {
  if (error instanceof NimiConnectionRequiredError) return true;
  if (!error || typeof error !== "object") return false;
  return (error as { code?: unknown }).code === NIMI_CONNECTION_REQUIRED_REASON_CODE;
}

export function formatConnectionRequiredReason(
  reason: NimiRequireRuntimeReason,
  feature?: string,
  slotId?: string
): string {
  if (reason === "slot-unconfigured" || reason === "slot-blocked") {
    const slot = slotId ?? WRITER_SLOT_ID;
    return `Configure an available model for the "${slot}" slot in Nimi Center before running ${feature ?? "this AI action"}.`;
  }
  if (reason === "revoked") {
    return "Your Nimi PC authorization was revoked or paused. Reconnect your Nimi PC in Nimi Center to continue.";
  }
  return `Sign in and connect your Nimi PC in Nimi Center to use ${feature ?? "this feature"}.`;
}

/** Test seam to inject a mock `requireNimiRuntime` without touching DOM globals. */
export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  customRequireRuntime = fn;
}

export async function guardNimiRuntime(options: NimiRequireRuntimeOptions): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn(options);
}

/** Register an abort/cancel hook for an in-flight AI or storage operation; returns unregister function. */
export function registerActiveNimiOperation(abortFn: (reason: string) => void): () => void {
  activeOperations.add(abortFn);
  return () => {
    activeOperations.delete(abortFn);
  };
}

export function abortAllActiveNimiOperations(reason: string): void {
  const ops = [...activeOperations];
  activeOperations.clear();
  for (const abortFn of ops) {
    try {
      abortFn(reason);
    } catch {
      // Best-effort abort during teardown or revocation.
    }
  }
}

export function onNimiSessionCleared(listener: ClearListener): () => void {
  clearListeners.add(listener);
  return () => {
    clearListeners.delete(listener);
  };
}

export function subscribeNimiSession(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function getNimiSessionState(): NimiSessionState {
  return sessionState;
}

/** Returns whether the active `<nimi-shell>` snapshot is currently revoked. */
export function isNimiSessionRevoked(): boolean {
  const shell = attachedShell ?? (typeof document !== "undefined" ? getNimiShell() : null);
  return Boolean(shell?.snapshot?.revoked);
}

/** Returns the active admitted `{ scope, viewKey }` pair atomically from `<nimi-shell>`; never prompts. */
export function getAdmittedNimiView(): { readonly scope: NimiAppScope; readonly viewKey: string } | null {
  const shell = attachedShell ?? (typeof document !== "undefined" ? getNimiShell() : null);
  const snapshot = shell?.snapshot;
  const view = snapshot && !snapshot.revoked ? snapshot.view : null;
  const scope = view?.scope;
  if (!view || !scope || scope.signal.aborted) return null;
  return { scope, viewKey: view.viewKey };
}

/** Returns the stable retained `viewKey` when the current non-revoked view still matches the active view. */
export function getRetainedNimiViewKey(): string | null {
  const shell = attachedShell ?? (typeof document !== "undefined" ? getNimiShell() : null);
  const snapshot = shell?.snapshot;
  if (!snapshot || snapshot.revoked || !snapshot.view) return null;
  if (snapshot.view.scope && !snapshot.view.scope.signal.aborted) {
    return snapshot.view.viewKey;
  }
  return snapshot.view.viewKey === sessionState.viewKey ? snapshot.view.viewKey : null;
}

/**
 * Validates that `scope` is still non-aborted and matches the current non-revoked
 * `<nimi-shell>` snapshot view, returning the stable `snapshot.view.viewKey`.
 */
export function resolveAdmittedViewKey(scope: NimiAppScope): string | null {
  if (scope.signal.aborted) return null;
  const shell =
    attachedShell ??
    (customRequireRuntime ? null : typeof document !== "undefined" ? getNimiShell() : null);
  if (!shell) {
    return customRequireRuntime ? scope.viewKey : null;
  }
  const snapshot = shell.snapshot;
  if (!snapshot || snapshot.revoked || snapshot.view?.scope !== scope) {
    return null;
  }
  return snapshot.view.viewKey;
}

/** Returns the active passive scope if connected and non-aborted; never prompts or opens Nimi Center. */
export function getPassiveNimiScope(): NimiAppScope | null {
  return getAdmittedNimiView()?.scope ?? null;
}

function emitState(next: NimiSessionState): void {
  sessionState = next;
  for (const listener of sessionListeners) {
    try {
      listener(sessionState);
    } catch {
      // Ignore subscriber errors.
    }
  }
}

function notifyCleared(reason: string): void {
  abortAllActiveNimiOperations(reason);
  for (const listener of clearListeners) {
    try {
      listener(reason);
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function readSlotModels(shell: NimiShellElement | null): Record<string, NimiSlotSummary> {
  if (!shell || typeof shell.getSlotState !== "function") return {};
  const result: Record<string, NimiSlotSummary> = {};
  for (const slotId of [WRITER_SLOT_ID, ARTIST_SLOT_ID] as const) {
    const state = shell.getSlotState(slotId);
    if (state) {
      result[slotId] = {
        modelName: state.modelName,
        source: state.source,
        posture: state.posture,
        ready: isNimiSlotReady(state)
      };
    }
  }
  return result;
}

/** Check whether a declared AI slot is currently ready via official shell predicate. */
export function isSlotConfiguredAndReady(slotId: string): boolean {
  const shell = attachedShell ?? (typeof document !== "undefined" ? getNimiShell() : null);
  if (!shell || typeof shell.getSlotState !== "function") return false;
  return isNimiSlotReady(shell.getSlotState(slotId));
}

function resolveAccountLabel(snapshot: NimiAppSessionSnapshot | undefined): string | null {
  if (!snapshot) return null;
  if (snapshot.identity.status === "signed-in") {
    return snapshot.identity.user?.displayName ?? snapshot.identity.user?.handle ?? "Nimi PC";
  }
  return null;
}

function syncFromShell(shell: NimiShellElement): void {
  const snapshot = shell.snapshot;
  const revoked = Boolean(snapshot?.revoked);
  const view = revoked ? null : snapshot?.view;
  const scope = view?.scope && !view.scope.signal.aborted ? view.scope : null;
  const nextViewKey = view && (scope || view.viewKey === activeViewKey) ? view.viewKey : null;
  if (revoked && (!lastRevoked || activeViewKey !== null || activeScope !== null)) {
    notifyCleared("Nimi session revoked");
  } else if (activeViewKey !== null && activeViewKey !== nextViewKey) {
    notifyCleared(nextViewKey ? "Nimi account switched" : "Nimi session cleared");
  } else if (activeScope && scope !== activeScope) {
    abortAllActiveNimiOperations("Nimi connection changed");
  }
  lastRevoked = revoked;
  activeScope = scope;
  activeViewKey = nextViewKey;
  emitState({
    nimiMode: isNimiRuntimeBuild(),
    connected: Boolean(scope),
    viewKey: nextViewKey,
    accountLabel: nextViewKey ? resolveAccountLabel(snapshot) : null,
    slotModels: readSlotModels(shell)
  });
}

function isolateShellKeyboardEvents(shell: NimiShellElement): () => void {
  const stopBubble = (event: Event) => {
    event.stopPropagation();
  };
  shell.addEventListener("keydown", stopBubble);
  shell.addEventListener("keyup", stopBubble);
  shell.addEventListener("keypress", stopBubble);
  shell.addEventListener("paste", stopBubble);
  return () => {
    shell.removeEventListener("keydown", stopBubble);
    shell.removeEventListener("keyup", stopBubble);
    shell.removeEventListener("keypress", stopBubble);
    shell.removeEventListener("paste", stopBubble);
  };
}

export function attachNimiShell(shell: NimiShellElement): void {
  if (attachedShell === shell) return;
  cleanupShellListeners?.();
  cleanupShellListeners = null;
  attachedShell = shell;
  const cleanupKeyboard = isolateShellKeyboardEvents(shell);
  syncFromShell(shell);
  const cleanupEvents = attachNimiShellListeners(shell);
  cleanupShellListeners = () => {
    cleanupKeyboard();
    cleanupEvents();
  };
}

function attachNimiShellListeners(shell: NimiShellElement): () => void {
  let lastSnapshot = shell.snapshot;
  const sync = () => {
    if (shell !== attachedShell || shell.snapshot === lastSnapshot) return;
    lastSnapshot = shell.snapshot;
    syncFromShell(shell);
  };
  const onSlotChange = () => {
    if (shell === attachedShell) emitState({ ...sessionState, slotModels: readSlotModels(shell) });
  };
  shell.addEventListener("nimi:ready", sync);
  shell.addEventListener("nimi:scope-change", sync);
  shell.addEventListener("nimi:state-change", sync);
  shell.addEventListener("nimi:revoked", sync);
  shell.addEventListener("nimi:disconnected", sync);
  shell.addEventListener("nimi:slot-change", onSlotChange);
  return () => {
    shell.removeEventListener("nimi:ready", sync);
    shell.removeEventListener("nimi:scope-change", sync);
    shell.removeEventListener("nimi:state-change", sync);
    shell.removeEventListener("nimi:revoked", sync);
    shell.removeEventListener("nimi:disconnected", sync);
    shell.removeEventListener("nimi:slot-change", onSlotChange);
  };
}

/**
 * Passive startup hook: attaches to `<nimi-shell>` when present without ever
 * triggering sign-in, opening Nimi Center, or delaying guest-preview canvas startup.
 */
export function initNimiLifecycle(): void {
  if (initialized) return;
  initialized = true;
  const nimiMode = isNimiRuntimeBuild();
  emitState({ ...sessionState, nimiMode });
  if (!nimiMode || typeof document === "undefined") return;

  const existing = getNimiShell();
  if (existing) {
    attachNimiShell(existing);
    return;
  }

  void waitForNimiShell({ timeoutMs: 15_000 })
    .then(shell => attachNimiShell(shell))
    .catch(() => {
      // Guest-preview remains fully usable even if shell element is absent.
    });
}

/** Reset internal singleton state between isolated unit tests. */
export function resetNimiLifecycleForTests(): void {
  abortAllActiveNimiOperations("test-reset");
  cleanupShellListeners?.();
  cleanupShellListeners = null;
  initialized = false;
  attachedShell = null;
  activeScope = null;
  activeViewKey = null;
  lastRevoked = false;
  customRequireRuntime = null;
  sessionListeners.clear();
  sessionState = {
    nimiMode: false,
    connected: false,
    viewKey: null,
    accountLabel: null,
    slotModels: {}
  };
}
