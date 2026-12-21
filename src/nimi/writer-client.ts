import type { NimiLocalAppTextMessage } from "@nimiplatform/sdk/app";
import { readCanvasContext, type CanvasContextSummary } from "./canvas-bridge";
import {
  guardNimiRuntime,
  isNimiConnectionRequiredResult,
  NimiConnectionRequiredError,
  registerActiveNimiOperation,
  WRITER_SLOT_ID
} from "./runtime";

export type MangaWriterMode = "script" | "dialogue" | "sfx" | "translate";
export type TargetLanguage = "auto" | "en" | "ja" | "zh";

export interface StreamMangaWriterOptions {
  readonly mode: MangaWriterMode;
  readonly prompt: string;
  readonly targetLanguage?: TargetLanguage;
  readonly includeCanvasContext?: boolean;
  readonly canvasContextOverride?: CanvasContextSummary;
  readonly temperature?: number;
  readonly signal?: AbortSignal;
  readonly onDelta: (delta: string) => void;
}

export type StreamMangaWriterResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly finishReason: "stop" | "length" | "tool-calls" | "content-filter";
    }
  | {
      readonly ok: false;
      readonly blocked: true;
      readonly reason: string;
    }
  | {
      readonly ok: false;
      readonly cancelled: true;
      readonly partialText: string;
    };

function buildSystemPrompt(mode: MangaWriterMode, targetLanguage: TargetLanguage): string {
  const langRule =
    targetLanguage === "ja"
      ? "Write output in natural, idiomatic Japanese manga style (日本語)."
      : targetLanguage === "zh"
        ? "Write output in natural, idiomatic Simplified Chinese manga style (简体中文)."
        : targetLanguage === "en"
          ? "Write output in natural, punchy English manga/comic lettering style."
          : "Match the language of the user's request unless translating between languages.";

  switch (mode) {
    case "script":
      return [
        "You are an experienced manga story editor and scriptwriter assisting inside Manga Editor Desu!.",
        "Create concise, high-impact panel-by-panel breakdowns formatted clearly as:",
        "Panel 1: [Visual / framing] | Dialogue: \"...\" | SFX: ...",
        "Keep each speech bubble line short and punchy (under 18 words or 28 CJK characters) so it fits cleanly inside a manga speech bubble.",
        langRule
      ].join("\n");
    case "dialogue":
      return [
        "You are a manga dialogue writer and lettering polish specialist.",
        "Return crisp, emotionally expressive speech-bubble lines—one quoted line per bubble so the artist can insert each bubble directly onto the canvas.",
        "Avoid long prose or exposition; favor dramatic pacing and natural manga cadence.",
        langRule
      ].join("\n");
    case "sfx":
      return [
        "You are a Japanese/English/Chinese manga sound-effects (SFX / 擬音語・擬態語 / 拟声词) specialist.",
        "Provide 5-8 tailored manga SFX options for the scene, each on its own line with the bold SFX lettering first (e.g. ドォォン！ / BOOM! / 轰隆！) followed by a brief visual placement note.",
        langRule
      ].join("\n");
    case "translate":
      return [
        "You are a professional manga localization translator fluent in Japanese (日本語), English, and Chinese (中文).",
        "Translate the provided manga dialogue preserving character voice, emotional punch, and tight speech-bubble line length.",
        "Output each translated bubble line clearly on its own line (in quotes), with a brief translator note only when an idiom or SFX needs nuance.",
        langRule
      ].join("\n");
  }
}

export function buildUserPromptWithContext(
  prompt: string,
  context: CanvasContextSummary | null
): string {
  const trimmed = prompt.trim();
  if (!context || !context.available) return trimmed;

  const lines: string[] = [
    `Active page context: ${context.width}x${context.height}px, ${context.pageCount} page(s), ${context.panelCount} panel(s).`
  ];
  if (context.existingDialogues.length > 0) {
    lines.push(
      `Existing text/bubbles on this page: ${context.existingDialogues.map(t => `"${t}"`).join(" / ")}`
    );
  }
  lines.push("", trimmed);
  return lines.join("\n");
}

/**
 * Extracts clean, bubble-ready dialogue or SFX lines from AI writer output so the user
 * can click any suggestion to insert it directly into a Fabric.js speech bubble.
 */
export function extractInsertableLines(rawText: string): string[] {
  const cleaned = rawText.trim();
  if (!cleaned) return [];

  const results: string[] = [];
  const seen = new Set<string>();
  const addUnique = (candidate: string) => {
    const normalized = candidate
      .replace(/^[-*•\d.)\s]+/, "")
      .replace(/^\*\*|\*\*$/g, "")
      .replace(/^(?:Dialogue|Bubble|Line|SFX|台词|セリフ|拟声词|擬音語)\s*[:：]\s*/i, "")
      .replace(/^[「『"“”']|[」』"“”']$/g, "")
      .trim();
    if (normalized.length >= 2 && normalized.length <= 160 && !seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  };

  // First pull explicitly quoted dialogue phrases (Japanese/Chinese corner brackets or straight/curly quotes).
  const quoteRegex = /[「『“"]([^「」『』“"\n]{2,140})[」』”"]/g;
  for (const match of cleaned.matchAll(quoteRegex)) {
    if (match[1]) addUnique(match[1]);
  }

  // Also inspect individual non-empty lines for SFX / dialogue lists.
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^#+\s/.test(line) || /^---+$/.test(line)) continue;
    const pipeDialogue = line.match(/(?:Dialogue|台词|セリフ)\s*[:：]\s*([^|\n]+)/i);
    if (pipeDialogue?.[1]) {
      addUnique(pipeDialogue[1]);
      continue;
    }
    const pipeSfx = line.match(/(?:SFX|拟声词|擬音語)\s*[:：]\s*([^|\n]+)/i);
    if (pipeSfx?.[1]) {
      addUnique(pipeSfx[1]);
      continue;
    }
    if (results.length < 10) {
      // Strip trailing parenthetical explanation for crisp SFX/dialogue chips.
      const concise = line.replace(/\s*[—–-]\s+.{12,}$/, "").trim();
      if (concise.length >= 2 && concise.length <= 90) addUnique(concise);
    }
  }

  if (results.length === 0) {
    addUnique(cleaned.slice(0, 140));
  }
  return results.slice(0, 10);
}

export async function streamMangaWriterTurn(
  options: StreamMangaWriterOptions
): Promise<StreamMangaWriterResult> {
  const prompt = options.prompt.trim();
  if (!prompt) throw new Error("Please enter a scene idea, dialogue, or text to translate.");

  const featureMap: Record<MangaWriterMode, string> = {
    script: "AI Manga Script Writer",
    dialogue: "AI Speech-Bubble Dialogue",
    sfx: "AI Manga SFX Helper",
    translate: "AI Manga Dialogue Translator"
  };
  const feature = featureMap[options.mode];

  let guard;
  try {
    guard = await guardNimiRuntime({
      feature,
      action: "ai",
      slotId: WRITER_SLOT_ID,
      ...(options.signal ? { signal: options.signal } : {})
    });
  } catch (error) {
    if (options.signal?.aborted) {
      return { ok: false, cancelled: true, partialText: "" };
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
  if (scope.signal.aborted || options.signal?.aborted) {
    return { ok: false, cancelled: true, partialText: "" };
  }

  const context =
    options.includeCanvasContext === false
      ? null
      : (options.canvasContextOverride ?? readCanvasContext());

  const messages: NimiLocalAppTextMessage[] = [
    { role: "system", text: buildSystemPrompt(options.mode, options.targetLanguage ?? "auto") },
    { role: "user", text: buildUserPromptWithContext(prompt, context) }
  ];

  const temperature =
    typeof options.temperature === "number" && Number.isFinite(options.temperature)
      ? Math.max(0, Math.min(2, options.temperature))
      : options.mode === "translate"
        ? 0.3
        : 0.7;

  let cancelled = false;
  let cancelStream: (() => Promise<void>) | null = null;
  const triggerCancel = () => {
    cancelled = true;
    void cancelStream?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  const onScopeAbort = () => triggerCancel();
  const onCallerAbort = () => triggerCancel();
  scope.signal.addEventListener("abort", onScopeAbort, { once: true });
  options.signal?.addEventListener("abort", onCallerAbort, { once: true });

  let accumulated = "";
  let finishReason: "stop" | "length" | "tool-calls" | "content-filter" = "stop";
  let sawTerminal = false;

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: WRITER_SLOT_ID },
      messages,
      temperature
    });
    cancelStream = () => stream.cancel();

    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      await stream.cancel().catch(() => undefined);
      return { ok: false, cancelled: true, partialText: accumulated };
    }

    for await (const event of stream) {
      if (cancelled || scope.signal.aborted || options.signal?.aborted) {
        await stream.cancel().catch(() => undefined);
        return { ok: false, cancelled: true, partialText: accumulated };
      }
      if (event.type === "delta") {
        accumulated += event.text;
        options.onDelta(event.text);
      } else if (event.type === "completed") {
        sawTerminal = true;
        finishReason = event.finishReason;
        break;
      } else if (event.type === "failed") {
        sawTerminal = true;
        throw new Error(event.actionHint || `Nimi AI generation failed (${event.reasonCode})`);
      }
    }

    if (cancelled) {
      return { ok: false, cancelled: true, partialText: accumulated };
    }
    if (!sawTerminal) {
      throw new Error("Nimi Runtime stream ended before completion.");
    }
    return { ok: true, text: accumulated, finishReason };
  } catch (error) {
    if (cancelled || options.signal?.aborted || scope.signal.aborted) {
      return { ok: false, cancelled: true, partialText: accumulated };
    }
    throw error;
  } finally {
    unregister();
    scope.signal.removeEventListener("abort", onScopeAbort);
    options.signal?.removeEventListener("abort", onCallerAbort);
  }
}
