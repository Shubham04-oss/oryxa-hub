// What waits for the person in their other chats, under the brief that says how much that is: a postcard each,
// answered where it stands.
import { Link } from "@tanstack/react-router";
import { useCallback, useContext, useRef, useState } from "react";
import { useAgents } from "../agents.tsx";
import { covers, fromItsStart, ItemQuestion, useHeldInChat } from "../asked.tsx";
import { loadInbox, type OpenItem, useAnswers } from "../data/inbox.ts";
import { useFocusKept } from "../panel.tsx";
import { Post } from "../parts/cards.tsx";
import { Stamp } from "../parts/stamp.tsx";
import { areTickets, askOf } from "../parts/ticket.tsx";
import { actLabel } from "../tool-row.tsx";
import { type Answer, Button, Icon, useFresh } from "../ui.tsx";
import { AroundIt } from "./result.tsx";

/** What a card says, and what its two buttons answer; none where only the whole question will do. */
type Short = {
  title: string;
  yes?: { label: string; answer: Answer };
  no?: { label: string; answer: Answer };
  /** A yes covers more than the title says, so that is shown first. */
  hasMore: boolean;
};

export function shortOf(item: OpenItem): Short {
  const { title, lines, rest } = covers(item);
  if (item.ask || item.macPrompt) return { title, hasMore: true };
  const [yes, no] = item.options;
  if (item.kind === "question") {
    if (!areTickets(item.options)) return { title, hasMore: true };
    // The first is the one that the agent would take.
    const { title: asks, ...act } = askOf(item.options[0]);
    return {
      title: asks,
      yes: { label: act.yes, answer: { optionId: yes.id } },
      no: { label: act.no, answer: { text: `${act.no}.` } },
      // What the agent asks, what the other tickets are, and what each of them means.
      hasMore: true,
    };
  }
  if (item.options.length !== 2) return { title, hasMore: true };
  return {
    title,
    yes: { label: actLabel(yes, item.tool), answer: { optionId: yes.id } },
    no: { label: actLabel(no, item.tool), answer: { optionId: no.id } },
    hasMore: lines.length > 0 || !!rest,
  };
}

export function Posts({ chat }: { chat: string }) {
  const { of } = useAgents();
  const around = useContext(AroundIt);
  const [load, , refresh] = useFresh(loadInbox);
  const { states, respond } = useAnswers(refresh);
  /** Which button was pressed, by its words; the card stays with them once it is answered. */
  const [said, setSaid] = useState<Readonly<Record<string, string>>>({});
  const [whole, setWhole] = useState<string>();
  const kept = useRef(new Map<string, OpenItem>()).current;
  if (load.state === "ready")
    for (const item of load.data.open)
      if (item.conversationId !== chat && !item.job) kept.set(item.id, item);
  const open = new Set(load.state === "ready" ? load.data.open.map(({ id }) => id) : []);
  // One that was answered elsewhere has nothing to say here any more.
  const items = [...kept.values()].filter(({ id }) => open.has(id) || said[id]);
  // One that goes, or opens to all of it, moves the others.
  const [inChat, held] = useHeldInChat([whole, ...items.map(({ id }) => id)].join());
  const place = useRef<HTMLDivElement>(null);
  const here = useCallback(
    (el: HTMLDivElement | null) => {
      place.current = el;
      return inChat(el);
    },
    [inChat],
  );
  /** The card that was pressed last: the keyboard goes on from there once its button is gone. */
  const pressed = useRef("");
  const focus = useFocusKept(() => {
    const cards = [...(place.current?.children ?? [])] as HTMLElement[];
    (cards.find(({ dataset }) => dataset.post === pressed.current) ?? place.current)?.focus();
  });
  if (!items.length) return null;
  return (
    <div className="posts" ref={here} tabIndex={-1} {...held} {...focus}>
      {items.map((item) => {
        const { id, conversationId } = item;
        const agent = of(conversationId ?? undefined);
        const { title, yes, no, hasMore } = shortOf(item);
        const state = states[id];
        const isOver = state === "sent" || state === "already";
        const answer = (one: { label: string; answer: Answer }) => {
          pressed.current = id;
          setSaid((now) => ({ ...now, [id]: one.label }));
          respond(item, one.answer);
        };
        if (whole === id && !isOver)
          return (
            // biome-ignore lint/a11y/useSemanticElements: it is no set of fields.
            <div
              key={id}
              ref={fromItsStart}
              data-post={id}
              className="post-whole"
              role="group"
              aria-label={title}
              tabIndex={-1}
            >
              <AroundIt value={{ ...around, agent }}>
                <ItemQuestion
                  item={item}
                  state={state}
                  onAnswer={(given) => {
                    const label = item.options.find(
                      (one) => "optionId" in given && one.id === given.optionId,
                    );
                    setSaid((now) => ({
                      ...now,
                      [id]: label ? actLabel(label, item.tool) : "Answered",
                    }));
                    respond(item, given);
                  }}
                />
              </AroundIt>
            </div>
          );
        return (
          <Post
            key={id}
            data-post={id}
            open={!isOver}
            className="post-ask"
            aria-label={title}
            tabIndex={-1}
          >
            <div>
              <div>
                <p>{agent.name} asks</p>
                <h2>
                  {conversationId ? (
                    <Link to="/chat/$id" params={{ id: conversationId }}>
                      {title}
                    </Link>
                  ) : (
                    title
                  )}
                </h2>
              </div>
              <Stamp agent={agent} size="s" state={isOver ? "Idle" : "Needs you"} />
            </div>
            <footer>
              {isOver ? (
                <span className="post-said" role="status">
                  <Icon name="check" size={13} pen={3} />
                  {state === "already" ? "This is no longer waiting." : said[id]}
                </span>
              ) : (
                <>
                  <Button
                    kind="do"
                    size={34}
                    waiting={state === "sending"}
                    onClick={() => {
                      if (yes && !hasMore) return answer(yes);
                      pressed.current = id;
                      setWhole(id);
                    }}
                  >
                    {yes?.label ?? "Answer"}
                  </Button>
                  {no && (
                    <Button size={34} waiting={state === "sending"} onClick={() => answer(no)}>
                      {no.label}
                    </Button>
                  )}
                </>
              )}
            </footer>
            {state === "failed" && (
              <p className="error" role="alert">
                Could not send your answer. Try again.
              </p>
            )}
          </Post>
        );
      })}
    </div>
  );
}
