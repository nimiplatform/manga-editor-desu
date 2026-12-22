import type { NimiAppScope } from "@nimiplatform/app-shell";
import type {
  NimiLocalAppImageGenerateSpec,
  NimiLocalAppScenarioArtifact,
  NimiLocalAppScenarioJob
} from "@nimiplatform/sdk/app";
import {
  ARTIST_SLOT_ID,
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  NimiConnectionRequiredError,
  registerActiveNimiOperation
} from "./runtime";

export type MangaArtStyle = "manga-bw" | "anime-color" | "storyboard" | "custom";
export type MangaArtAspectRatio = "1:1" | "3:4" | "4:3" | "16:9" | "9:16";

export interface PanelArtworkProgress {
  readonly status: NimiLocalAppScenarioJob["status"];
  readonly progressPercent: number;
  readonly currentStep: number;
  readonly totalSteps: number;
}

export interface GeneratePanelArtworkInput {
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly stylePreset?: MangaArtStyle;
  readonly aspectRatio?: MangaArtAspectRatio;
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: PanelArtworkProgress) => void;
}

export type GeneratePanelArtworkResult =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
      readonly jobId: string;
      readonly artifactId: string;
    }
  | {
      readonly ok: false;
      readonly blocked: true;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly cancelled: true;
    };

const TERMINAL_JOB_STATUSES = new Set<NimiLocalAppScenarioJob["status"]>([
  "completed",
  "failed",
  "canceled",
  "timeout"
]);

interface ImageSlotCapabilities {
  readonly supportedAspectRatios: readonly string[];
  readonly supportedSizes: readonly string[];
  readonly supportsNegativePrompt?: boolean;
}

interface ResolvedImageSlotProfile {
  readonly imageCaps: ImageSlotCapabilities | null;
  readonly resourceKind: "local" | "cloud" | "external" | null;
}

const ALIGNED_RATIO_SIZES: Readonly<Record<string, string>> = {
  "1:1": "1024x1024",
  "16:9": "1344x768",
  "9:16": "768x1344",
  "4:3": "1152x896",
  "3:4": "896x1152"
};

function parseAspectRatio(value: string): number | null {
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return width / height;
}

function parsePixelSize(
  value: string
): { readonly width: number; readonly height: number; readonly raw: string } | null {
  const match = /^(\d+)x(\d+)$/i.exec(value.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height, raw: `${width}x${height}` };
}

function pickAspectRatio(supported: readonly string[], requested: string): string | null {
  const trimmed = requested.trim();
  if (!trimmed || supported.length === 0) return null;
  const exact = supported.find(ratio => ratio.trim() === trimmed);
  if (exact) return exact.trim();
  const target = parseAspectRatio(trimmed);
  if (target === null) return supported[0]?.trim() || null;
  let best: string | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const candidate of supported) {
    const ratio = parseAspectRatio(candidate);
    if (ratio === null) continue;
    const diff = Math.abs(Math.log(ratio / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate.trim();
    }
  }
  return best ?? supported[0]?.trim() ?? null;
}

function pickPixelSizeForRatio(supportedSizes: readonly string[], requestedRatio: string): string | null {
  const pixelSizes = supportedSizes
    .map(parsePixelSize)
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (pixelSizes.length === 0) return null;
  const preferred = ALIGNED_RATIO_SIZES[requestedRatio];
  if (preferred) {
    const exact = pixelSizes.find(entry => entry.raw === preferred);
    if (exact) return exact.raw;
  }
  const target = parseAspectRatio(requestedRatio);
  if (target === null) return pixelSizes[0].raw;
  let best = pixelSizes[0];
  let bestDiff = Math.abs(Math.log(best.width / best.height / target));
  for (let i = 1; i < pixelSizes.length; i += 1) {
    const entry = pixelSizes[i];
    const diff = Math.abs(Math.log(entry.width / entry.height / target));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = entry;
    }
  }
  return best.raw;
}

async function readImageSlotProfile(scope: NimiAppScope, slotId: string): Promise<ResolvedImageSlotProfile> {
  if (typeof scope.client.aiConfig?.get !== "function") {
    return { imageCaps: null, resourceKind: null };
  }
  try {
    const snapshot = await scope.client.aiConfig.get({ slotId });
    const selection =
      snapshot?.effectiveSelections?.find(s => s.capabilityContract === "image.generate") ??
      snapshot?.effectiveSelections?.[0];
    const resourceKind = selection?.resource?.oneofKind ?? null;
    const profile =
      selection?.capabilityProfile ??
      (selection?.resource?.oneofKind === "local"
        ? selection.resource.local?.capabilityProfile
        : selection?.resource?.oneofKind === "cloud"
          ? selection.resource.cloud?.target?.capabilityProfile
          : selection?.resource?.oneofKind === "external"
            ? selection.resource.external?.target?.capabilityProfile
            : undefined);
    const imageCaps = profile?.detail?.oneofKind === "image" ? profile.detail.image : null;
    return { imageCaps, resourceKind };
  } catch {
    return { imageCaps: null, resourceKind: null };
  }
}

function resolveImageDimensions(
  resolved: ResolvedImageSlotProfile,
  requestedRatio: string | undefined
): { readonly size: string; readonly aspectRatio: string } {
  const ratio = requestedRatio?.trim() ?? "";
  if (!ratio) return { size: "", aspectRatio: "" };
  const supportedRatios = resolved.imageCaps?.supportedAspectRatios ?? [];
  if (supportedRatios.length > 0) {
    const matchedRatio = pickAspectRatio(supportedRatios, ratio);
    if (matchedRatio) return { aspectRatio: matchedRatio, size: "" };
  }
  const supportedSizes = resolved.imageCaps?.supportedSizes ?? [];
  const matchedSize = pickPixelSizeForRatio(supportedSizes, ratio);
  if (matchedSize) return { aspectRatio: "", size: matchedSize };
  if (
    supportedSizes.length === 0 &&
    (resolved.resourceKind === "local" || (resolved.imageCaps !== null && resolved.resourceKind !== "cloud"))
  ) {
    return { aspectRatio: "", size: ALIGNED_RATIO_SIZES[ratio] ?? "" };
  }
  return { aspectRatio: "", size: "" };
}

function makeSubmissionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `med-art-${crypto.randomUUID()}`;
  }
  return `med-art-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function composePanelArtPrompt(prompt: string, stylePreset: MangaArtStyle = "manga-bw"): string {
  const trimmed = prompt.trim();
  if (!trimmed) return "";
  switch (stylePreset) {
    case "manga-bw":
      return `Black and white Japanese manga panel illustration, crisp G-pen ink linework, authentic halftone screentones, dramatic comic framing, clean composition with no speech bubbles or text: ${trimmed}`;
    case "anime-color":
      return `Vibrant full-color anime and webtoon comic panel illustration, expressive lighting, clean cel-shaded linework, cinematic composition with no speech bubbles or text: ${trimmed}`;
    case "storyboard":
      return `Clean monochrome manga rough storyboard name sketch, expressive gesture lines and clear camera perspective, pencil ink draft on white paper, no text: ${trimmed}`;
    case "custom":
      return trimmed;
  }
}

export function composePanelNegativePrompt(negativePrompt: string | undefined, stylePreset: MangaArtStyle): string {
  const userNeg = (negativePrompt ?? "").trim();
  const baseNeg =
    stylePreset === "manga-bw"
      ? "speech bubble, text, watermark, signature, color, blurry"
      : "speech bubble, text, watermark, signature, blurry";
  if (!userNeg) return stylePreset === "custom" ? "" : baseNeg;
  return stylePreset === "custom" ? userNeg : `${baseNeg}, ${userNeg}`;
}

export async function generatePanelArtwork(
  input: GeneratePanelArtworkInput
): Promise<GeneratePanelArtworkResult> {
  const stylePreset = input.stylePreset ?? "manga-bw";
  const finalPrompt = composePanelArtPrompt(input.prompt, stylePreset);
  if (!finalPrompt) throw new Error("Please enter a panel artwork prompt.");

  const feature = "AI Panel Artwork Generator";
  let guard;
  try {
    guard = await guardNimiRuntime({
      feature,
      action: "ai",
      slotId: ARTIST_SLOT_ID,
      ...(input.signal ? { signal: input.signal } : {})
    });
  } catch (error) {
    if (input.signal?.aborted) {
      return { ok: false, cancelled: true };
    }
    throw error;
  }

  if (!guard.ok) {
    if (isNimiConnectionRequiredResult(guard)) {
      return { ok: false, blocked: true, reason: guard.reason };
    }
    throw new NimiConnectionRequiredError(guard, feature);
  }

  const scope = guard.scope;
  if (scope.signal.aborted || input.signal?.aborted) {
    return { ok: false, cancelled: true };
  }

  const slotProfile = await readImageSlotProfile(scope, ARTIST_SLOT_ID);
  const dimensions = resolveImageDimensions(slotProfile, input.aspectRatio ?? "3:4");
  if (scope.signal.aborted || input.signal?.aborted) {
    return { ok: false, cancelled: true };
  }

  const spec: NimiLocalAppImageGenerateSpec = {
    type: "image-generate",
    prompt: finalPrompt,
    negativePrompt:
      slotProfile.imageCaps?.supportsNegativePrompt === false
        ? ""
        : composePanelNegativePrompt(input.negativePrompt, stylePreset),
    n: 1,
    size: dimensions.size,
    aspectRatio: dimensions.aspectRatio,
    quality: "",
    style: "",
    outputFormat: "png"
  };

  let cancelled = false;
  let activeJobId: string | null = null;
  let cancelSub: (() => Promise<void>) | null = null;

  const triggerCancel = () => {
    if (cancelled) return;
    cancelled = true;
    void cancelSub?.().catch(() => undefined);
    if (activeJobId && !scope.signal.aborted) {
      void scope.client.ai.scenarioJobs.cancel(activeJobId, "user_cancelled").catch(() => undefined);
    }
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onScopeAbort = () => triggerCancel();
  const onCallerAbort = () => triggerCancel();
  scope.signal.addEventListener("abort", onScopeAbort, { once: true });
  input.signal?.addEventListener("abort", onCallerAbort, { once: true });

  const report = (job: NimiLocalAppScenarioJob) => {
    input.onProgress?.({
      status: job.status,
      progressPercent: job.progressPercent,
      currentStep: job.progressCurrentStep,
      totalSteps: job.progressTotalSteps
    });
  };

  try {
    const submitted = await scope.client.ai.scenarioJobs.submit(spec, {
      selection: { slotId: ARTIST_SLOT_ID },
      clientSubmissionId: makeSubmissionId()
    });
    let job = submitted.job;
    activeJobId = job.jobId;
    report(job);

    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      triggerCancel();
      return { ok: false, cancelled: true };
    }

    if (!TERMINAL_JOB_STATUSES.has(job.status)) {
      const subscription = await scope.client.ai.scenarioJobs.subscribe(job.jobId);
      cancelSub = () => subscription.cancel();
      try {
        for await (const event of subscription) {
          if (cancelled || input.signal?.aborted || scope.signal.aborted) {
            await subscription.cancel().catch(() => undefined);
            return { ok: false, cancelled: true };
          }
          job = event.job;
          report(job);
          if (TERMINAL_JOB_STATUSES.has(job.status)) break;
        }
      } finally {
        await subscription.cancel().catch(() => undefined);
      }

      if (!TERMINAL_JOB_STATUSES.has(job.status) && !cancelled) {
        const latest = await scope.client.ai.scenarioJobs.get(job.jobId);
        if (cancelled || input.signal?.aborted || scope.signal.aborted) {
          return { ok: false, cancelled: true };
        }
        job = latest.job;
        report(job);
      }
    }

    if (cancelled || job.status === "canceled") {
      return { ok: false, cancelled: true };
    }
    if (job.status !== "completed") {
      throw new Error(
        job.reasonDetail || `Artwork generation ended with status: ${job.status} (${job.reasonCode || "unknown"})`
      );
    }

    let primary: NimiLocalAppScenarioArtifact | undefined =
      job.artifacts.find((a: NimiLocalAppScenarioArtifact) => a.artifactRole === "primary") ?? job.artifacts[0];
    if (!primary) {
      const refreshed = await scope.client.ai.scenarioJobs.get(job.jobId);
      if (cancelled || input.signal?.aborted || scope.signal.aborted) {
        return { ok: false, cancelled: true };
      }
      primary =
        refreshed.job.artifacts.find((a: NimiLocalAppScenarioArtifact) => a.artifactRole === "primary") ??
        refreshed.job.artifacts[0];
    }
    if (!primary) {
      throw new Error("Artwork job completed without returning an image artifact.");
    }

    let bytes = primary.bytes;
    let mimeType = primary.mimeType || "image/png";
    if (!bytes || bytes.byteLength === 0) {
      const read = await scope.client.ai.artifacts.read(primary.artifactId);
      if (cancelled || input.signal?.aborted || scope.signal.aborted) {
        return { ok: false, cancelled: true };
      }
      bytes = read.bytes;
      mimeType = read.mimeType || mimeType;
    }

    return {
      ok: true,
      bytes,
      mimeType,
      width: primary.width,
      height: primary.height,
      jobId: job.jobId,
      artifactId: primary.artifactId
    };
  } catch (error) {
    if (cancelled || input.signal?.aborted || scope.signal.aborted) {
      return { ok: false, cancelled: true };
    }
    throw error;
  } finally {
    unregister();
    scope.signal.removeEventListener("abort", onScopeAbort);
    input.signal?.removeEventListener("abort", onCallerAbort);
  }
}
