import type { BedrockAgentCoreClient, WebSearchResult } from "@aws-sdk/client-bedrock-agentcore";

/** Search is not set up on this hub: HUB_WEB_SEARCH_REGION is unset, as under `eve dev`. */
export class SearchUnavailable extends Error {
  name = "SearchUnavailable";
}

export const MAX_RESULTS = 8;
const SNIPPET_CHARS = 400;
const TIMEOUT_MS = 10_000;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** The day the page was published, when the search knows it. */
  published?: string;
}

/** One query to the search provider, as it answers. */
export type Search = (query: string, signal: AbortSignal) => Promise<WebSearchResult[]>;

let client: BedrockAgentCoreClient | undefined;

/** AWS AgentCore Web Search, as the task's role (no key). It is not in Mumbai, so another region. */
function agentCore(region: string): Search {
  return async (query, signal) => {
    const { BedrockAgentCoreClient, InvokeWebSearchCommand } = await import(
      "@aws-sdk/client-bedrock-agentcore"
    );
    client ??= new BedrockAgentCoreClient({ region });
    const answer = await client.send(
      new InvokeWebSearchCommand({
        webSearchId: "web-search.v1",
        searchQuery: query,
        maxResults: MAX_RESULTS,
      }),
      { abortSignal: signal },
    );
    return answer.results ?? [];
  };
}

/** Where this hub searches the web; unset, it does not. */
export const searchRegion = () => process.env.HUB_WEB_SEARCH_REGION;

/** Searches the web: at most eight results, each a title, an address and a short snippet. */
export async function searchWeb(
  query: string,
  options: { signal?: AbortSignal; search?: Search } = {},
): Promise<SearchResult[]> {
  const region = searchRegion();
  const search = options.search ?? (region ? agentCore(region) : undefined);
  if (!search) throw new SearchUnavailable("Web search is not set up on this hub.");
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let found: WebSearchResult[];
  try {
    found = await search(query, signal);
  } catch (error) {
    if (timeout.aborted)
      throw new Error(`Web search took longer than ${TIMEOUT_MS / 1000} seconds.`);
    // The error's name (ThrottlingException, AccessDeniedException), never its message.
    throw new Error(`Web search failed (${error instanceof Error ? error.name : "error"}).`);
  }
  return found
    .flatMap((result) =>
      result.url
        ? [
            {
              title: oneLine(result.title ?? ""),
              url: result.url,
              snippet: cut(oneLine(result.text ?? ""), SNIPPET_CHARS),
              ...(result.publishedAt && {
                published: result.publishedAt.toISOString().slice(0, 10),
              }),
            },
          ]
        : [],
    )
    .slice(0, MAX_RESULTS);
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
