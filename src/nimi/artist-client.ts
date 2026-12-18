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
  const guard = await guardNimiRuntime({
    feature,
    action: "ai",
    slotId: ARTIST_SLOT_ID
  });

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

  const spec: NimiLocalAppImageGenerateSpec = {
    type: "image-generate",
    prompt: finalPrompt,
    negativePrompt: composePanelNegativePrompt(input.negativePrompt, stylePreset),
    n: 1,
    size: "",
    aspectRatio: input.aspectRatio ?? "3:4",
    quality: "",
    style: stylePreset === "custom" ? "" : stylePreset,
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
