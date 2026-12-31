// The agent's replies are Markdown. react-markdown builds React elements from a syntax tree, so
// raw HTML in a reply is never rendered, and a half-streamed list or code block is just shorter
// Markdown. remark-gfm adds the tables and task lists the agent writes.
import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChartBlock } from "./chart.tsx";

/** Only absolute http and https links survive; anything else (javascript:, data:, relative) is dropped. */
export function safeUrl(url: string): string | undefined {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

type HastNode = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
};

/** Whether a fenced code block's raw Markdown slice ends with a matching closing fence line. */
function isFenceClosed(slice: string): boolean {
  const lines = slice.split(/\r?\n/);
  if (lines.length < 2) return false;
  const open = /^([`~]{3,})/.exec(lines[0].trimStart());
  if (!open) return false;
  const ch = open[1][0];
  const minLen = open[1].length;
  const trimmed = lines[lines.length - 1].replace(/^[ \t>]+|[ \t]+$/g, "");
  return trimmed.length >= minLen && [...trimmed].every((c) => c === ch);
}

/** Extracts a `chart` code fence's raw text and whether it is still open while streaming. */
function chartFence(
  node: HastNode | undefined,
  markdown: string,
): { raw: string; streaming: boolean } | undefined {
  if (node?.children?.length !== 1) return undefined;
  const child = node.children[0];
  if (child?.type !== "element" || child.tagName !== "code") return undefined;
  const classes = child.properties?.className;
  if (!Array.isArray(classes) || !classes.includes("language-chart")) return undefined;

  const raw = (child.children ?? [])
    .map((c) => (c.type === "text" && typeof c.value === "string" ? c.value : ""))
    .join("")
    .replace(/\n$/, "");

  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  let streaming = false;
  if (start !== undefined && end !== undefined) {
    const slice = markdown.slice(start, end);
    const closed = isFenceClosed(slice);
    streaming = !closed && end >= markdown.trimEnd().length;
  }
  return { raw, streaming };
}

/** Read again only when its text changes: a key pressed in the box draws the whole thread. */
export const AgentText = memo(function AgentText({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      urlTransform={(url) => safeUrl(url)}
      components={{
        pre: ({ node, children }) => {
          const chart = chartFence(node as HastNode | undefined, text);
          if (chart) return <ChartBlock raw={chart.raw} streaming={chart.streaming} />;
          return <pre>{children}</pre>;
        },
        a: ({ href, children }) =>
          href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ) : (
            <span>{children}</span>
          ),
        // A reply never loads a remote image on its own; the alt text stands in.
        img: ({ alt }) => <span>{alt}</span>,
      }}
    >
      {text}
    </Markdown>
  );
});
