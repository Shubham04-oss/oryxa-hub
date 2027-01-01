// The agent's replies are Markdown. react-markdown builds React elements from a syntax tree, so
// raw HTML in a reply is never rendered, and a half-streamed list or code block is just shorter
// Markdown. remark-gfm adds the tables and task lists the agent writes, and rehype-highlight says what each word
// of a program is, which styles/code.css colours.
import { type ComponentProps, createContext, memo, type ReactElement, useContext } from "react";
import Markdown, { type Components, type ExtraProps, type Options } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { ChartBlock } from "./chart.tsx";
import { CopyButton } from "./copy.tsx";
import { Mails } from "./results/mails.tsx";

/** Only absolute http and https links survive; anything else (javascript:, data:, relative) is dropped. */
export function safeUrl(url: string): string | undefined {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where a text that is still being written ends for now, before the `>` that a quote's next line begins
 * with; nowhere once it is whole.
 */
const End = createContext(Number.POSITIVE_INFINITY);

/** A block of code, or the chart or the mails that it says (agent/lib/about.ts). */
function Block({ node, children }: ComponentProps<"pre"> & ExtraProps) {
  const end = useContext(End);
  const code = (children as ReactElement<{ className?: string; children?: string }>).props;
  const [, kind] = /language-(chart|mail)$/.exec(code.className?.toLowerCase() ?? "") ?? [];
  if (!kind)
    return (
      <div className="code">
        <pre>{children}</pre>
        <CopyButton
          label="Copy the code"
          className="code-copy"
          what={(button) => [
            button.closest(".code")?.querySelector("pre")?.textContent?.replace(/\n$/, "") ?? "",
          ]}
        />
      </div>
    );
  const coming = (node?.position?.end.offset ?? 0) >= end;
  const raw = (code.children ?? "").trimEnd();
  return kind === "chart" ? (
    <ChartBlock raw={raw} coming={coming} />
  ) : (
    <Mails raw={raw} coming={coming} />
  );
}

// Held here: made anew for each letter that comes, they would have every block built again.
const PLUGINS: Pick<Options, "remarkPlugins" | "rehypePlugins"> = {
  remarkPlugins: [remarkGfm],
  rehypePlugins: [[rehypeHighlight, { plainText: ["chart", "mail"] }]],
};
const COMPONENTS: Components = {
  pre: Block,
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // The side of its marks is that of its first words.
  ul: ({ node, ...props }) => <ul dir="auto" {...props} />,
  ol: ({ node, ...props }) => <ol dir="auto" {...props} />,
  blockquote: ({ children }) => <blockquote dir="auto">{children}</blockquote>,
  // One that is wider than its place scrolls in it, and else it can be as wide as that.
  table: ({ children }) => (
    <div className="table" dir="auto">
      <table>{children}</table>
    </div>
  ),
  // A reply never loads a remote image on its own; the alt text stands in.
  img: ({ alt }) => <span>{alt}</span>,
};

/**
 * Read again only when its text changes: a key pressed in the box draws the whole thread. `live` while
 * more of it is coming. `whole` is for what they say yes to: HTML, which is never run, then stands there as text.
 */
export const AgentText = memo(function AgentText(props: {
  text: string;
  live?: boolean;
  whole?: boolean;
}) {
  const { text, live, whole } = props;
  return (
    <End value={live ? text.search(/(?<![\s>])[\s>]*$/) : Number.POSITIVE_INFINITY}>
      <Markdown
        remarkPlugins={PLUGINS.remarkPlugins}
        // ponytail: read anew with each letter that comes, so the colours of a very long text wait for its end.
        rehypePlugins={live && text.length > 20_000 ? undefined : PLUGINS.rehypePlugins}
        skipHtml={!whole}
        urlTransform={(url) => safeUrl(url)}
        components={COMPONENTS}
      >
        {text}
      </Markdown>
    </End>
  );
});
