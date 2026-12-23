// The agent's replies are Markdown. react-markdown builds React elements from a syntax tree, so
// raw HTML in a reply is never rendered, and a half-streamed list or code block is just shorter
// Markdown. remark-gfm adds the tables and task lists the agent writes.
import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Only absolute http and https links survive; anything else (javascript:, data:, relative) is dropped. */
export function safeUrl(url: string): string | undefined {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Read again only when its text changes: a key pressed in the box draws the whole thread. */
export const AgentText = memo(function AgentText({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      urlTransform={(url) => safeUrl(url)}
      components={{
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
