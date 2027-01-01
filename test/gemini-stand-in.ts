// A stand-in for Google's decision model: the one REST call agent/lib/gemini.ts makes, kept in memory.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Question } from "#lib/gemini.ts";

export const GEMINI_KEY = "gm_test_stand_in";

export type Asked = { model: string; input: string; questions: Record<string, Question> };

export async function startGeminiStandIn() {
  /** Every request, so a test can say what was sent and what was not. */
  const calls: { path: string; key: unknown; body: Asked }[] = [];
  const state = {
    /** The answers by key: a number for a yes or no, a word for a choice, anything else as it is. */
    answer: (_: Asked): Record<string, unknown> => ({}),
    /** How many calls fail before one works. */
    failures: 0,
    /** What a call that fails answers with. */
    status: 503,
    code: "unavailable",
    /** Never answer at all. */
    hangs: false,
    /** The most calls that were open at once. */
    most: 0,
  };
  let open = 0;

  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Asked;
    calls.push({ path: request.url ?? "", key: request.headers["x-goog-api-key"], body });
    if (state.hangs) return;
    state.most = Math.max(state.most, ++open);
    await new Promise((done) => setTimeout(done, 5));
    open--;
    const reply = (status: number, value: object) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (state.failures > 0) {
      state.failures--;
      // Google's own message may quote what was sent.
      return reply(state.status, {
        error: { code: state.code, message: `Refused: ${body.input}` },
      });
    }
    const answers = Object.entries(state.answer(body)).map(([key, value]) => {
      if (typeof value === "number") return [key, { type: "noul", noul: value, confidence: 0.9 }];
      if (typeof value !== "string") return [key, value];
      return [key, { type: "choice", choice: value, probabilities: { [value]: 1 }, confidence: 1 }];
    });
    reply(200, { answers: Object.fromEntries(answers), usage: { total_input_tokens: 100 } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    settings: { apiKey: GEMINI_KEY, apiUrl: url },
    state,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
