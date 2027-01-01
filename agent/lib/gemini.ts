import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod";
import { urlSetting } from "#lib/auth.ts";

/** Google's decision model, which says what of a person's apps matters to them (matters.ts). */
export type GeminiSettings = {
  /** Of a project with billing on: on the free tier, people at Google may read what is sent. */
  apiKey: string;
  /** Google's API, a gateway's path to it, or the stand-in in test/gemini-stand-in.ts. */
  apiUrl: string;
};

/** Gemini settings from the environment, or null when unset: then the hub looks at no apps by itself. */
export function geminiFromEnv(env: NodeJS.ProcessEnv = process.env): GeminiSettings | null {
  if (!env.GEMINI_API_KEY) return null;
  const url = env.GEMINI_API_URL || "https://generativelanguage.googleapis.com";
  const apiUrl = urlSetting("GEMINI_API_URL", url).href.replace(/\/$/, "");
  return { apiKey: env.GEMINI_API_KEY, apiUrl };
}

/** Gemini could not be reached, refused the hub, or answered something else than it documents. */
export class GeminiUnavailable extends Error {
  override name = "GeminiUnavailable";
}

/** The model sees no key, neither of a question nor of our own names: all of it is in `instructions`. */
export type Question =
  | {
      type: "noul";
      instructions: string;
      criteria?: { true_description: string; false_description: string };
    }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };

/** By key: how likely a yes is, or the option that was chosen. `refused` when Google will not read it. */
export type Decided = { answers: Record<string, number | string>; tokens: number } | "refused";

const TRIES = 2;
/** The codes by which Google says that it will not read an input, and not that something is wrong. */
const WONT_READ = new Set([
  "safety",
  "prohibited_content",
  "blocklist",
  "image_safety",
  "content_blocked",
]);
const refusal = z.object({ error: z.object({ code: z.string() }) });

/** The form that the answers to these questions have to have: each one, of its own type. */
const answersTo = (questions: Record<string, Question>) =>
  z.object({
    answers: z.object(
      Object.fromEntries(
        Object.entries(questions).map(([key, question]) => [
          key,
          question.type === "noul"
            ? z
                .object({ type: z.literal("noul"), noul: z.number().min(0).max(1) })
                .transform(({ noul }) => noul)
            : z
                .object({
                  type: z.literal("choice"),
                  choice: z.enum(Object.keys(question.criteria)),
                })
                .transform(({ choice }) => choice),
        ]),
      ),
    ),
    usage: z.object({ total_input_tokens: z.int().min(0) }),
  });

/** One call, tried twice. Throws only `GeminiUnavailable`, and logs nothing of what was asked. */
export async function decide(
  settings: GeminiSettings,
  input: object,
  questions: Record<string, Question>,
): Promise<Decided> {
  const ask = async (): Promise<Decided> => {
    const response = await fetch(`${settings.apiUrl}/v1beta/decisions`, {
      method: "POST",
      headers: { "x-goog-api-key": settings.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model: "gemini-decision-2",
        input: JSON.stringify(input),
        questions,
      }),
      // The key goes to Google's API and nowhere it may point to.
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 400) {
      const { data } = refusal.safeParse(await response.json());
      if (data && WONT_READ.has(data.error.code)) return "refused";
    }
    if (!response.ok) {
      throw Object.assign(new Error(), { name: `HttpError ${response.status}` });
    }
    const { answers, usage } = answersTo(questions).parse(await response.json());
    return { answers, tokens: usage.total_input_tokens };
  };
  for (let tries = 1; ; tries++) {
    try {
      return await ask();
    } catch (error) {
      if (tries < TRIES) {
        await sleep(500);
        continue;
      }
      // The kind and status only: Google's message can quote what was sent.
      console.error("gemini: unavailable:", error instanceof Error ? error.name : "error");
      throw new GeminiUnavailable();
    }
  }
}
