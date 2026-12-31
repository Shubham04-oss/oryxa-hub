import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type LanguageModel, wrapLanguageModel } from "ai";
import { withPicture } from "#lib/computer.ts";
import { requireEnv } from "#lib/env.ts";
import { withoutMacSteps, withStopped } from "#lib/mac-model.ts";

/** A whole number of tokens. Anything else is refused: a wrong size would silently break compaction. */
export function contextTokens(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error("HUB_MODEL_CONTEXT_TOKENS is not a whole number of tokens");
  }
  return Number(value);
}

type Prompt = Parameters<
  Extract<LanguageModel, { specificationVersion: "v4" }>["doStream"]
>[0]["prompt"];
/** A reminder begins its chat, as the agent's words, and some models take no chat that begins with those. */
export function personFirst(prompt: Prompt): Prompt {
  const first = prompt.findIndex(({ role }) => role !== "system");
  if (prompt[first]?.role !== "assistant") return prompt;
  const text = "(What they asked to be reminded of came at its time.)";
  const theirs = { role: "user" as const, content: [{ type: "text" as const, text }] };
  return [...prompt.slice(0, first), theirs, ...prompt.slice(first)];
}

/**
 * The model behind Cloudflare AI Gateway, for one conversation. Its name, size and the gateway come
 * from configuration.
 */
export function gatewayModel(session: string) {
  const gateway = createOpenAICompatible({
    name: "gateway",
    baseURL: requireEnv("HUB_AI_GATEWAY_URL"),
    // No apiKey, so no Authorization header: the gateway holds the provider keys.
    headers: {
      "cf-aig-authorization": `Bearer ${requireEnv("HUB_AI_GATEWAY_KEY")}`,
      // The gateway keeps metadata only, never prompts or replies.
      "cf-aig-collect-log-payload": "false",
      // Every turn needs a fresh answer; the gateway would otherwise replay an identical request's.
      "cf-aig-skip-cache": "true",
    },
    // Streamed usage feeds eve's session limits and compaction.
    includeUsage: true,
  })(requireEnv("HUB_MODEL"));
  const model = wrapLanguageModel({
    model: gateway,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => ({
        ...params,
        prompt: personFirst(withPicture(withoutMacSteps(withStopped(params.prompt)), session)),
      }),
    },
  });
  // eve looks sizes up in Vercel's model catalog, which lists none of our gateway's names.
  return { model, modelContextWindowTokens: contextTokens(requireEnv("HUB_MODEL_CONTEXT_TOKENS")) };
}
