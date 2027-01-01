// A new chat, for a big topic: the stamps to pick whom it is with, the question, and a few ways to begin.
import { type RefObject, useLayoutEffect, useRef } from "react";
import { doesOf } from "./agents.tsx";
import { leavesKeys, type Whom } from "./composer.tsx";
import { calledIn } from "./data/agents.ts";
import { Stamp } from "./parts/stamp.tsx";

/** The chief of staff does what none of the others is for. */
const ALL = "Mail, plans and anything else";

export function NewChat(props: {
  box: RefObject<HTMLTextAreaElement | null>;
  whom: Whom;
  /** Somebody of the team, by the name they go by. */
  mate?: string;
  /** Puts these words in the message box: they are the person's to send. */
  onBegin(words: string): void;
}) {
  const { agent, others = [agent], onPick } = props.whom;
  const { mate } = props;
  const does = agent.off
    ? `${agent.job ? `${agent.job}. ` : ""}It is off now`
    : agent.main
      ? ALL
      : agent.job;
  const ways = agent.main
    ? ["Plan my day", mate ? `Find time with ${mate}` : "Plan my week", "Sort my inbox"]
    : ["What can you do?", "What is still open?"];
  const picked = useRef<HTMLButtonElement>(null);
  // Among many the picked one is not at the edge, or out of sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each.
  useLayoutEffect(() => {
    picked.current?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [agent.id]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the buttons in it are what is pressed.
    <div className="new-chat" onMouseDown={leavesKeys(props.box)}>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset does not lay out as a row that scrolls. */}
      <div className="new-chat-stamps" role="group" aria-label="Whom this chat is with">
        {others.map((one) => {
          const isPicked = one.id === agent.id;
          return (
            <button
              key={one.id ?? "main"}
              type="button"
              ref={isPicked ? picked : undefined}
              aria-pressed={isPicked}
              aria-label={[one.name, doesOf(one)].filter(Boolean).join(", ")}
              onClick={() => !isPicked && onPick?.(one)}
            >
              <span>
                <Stamp agent={one} size="l" state={one.off ? "Off" : "Idle"} />
              </span>
            </button>
          );
        })}
      </div>
      <h1 id="chat-heading">What should {calledIn(agent)} do?</h1>
      {does && <p className="new-chat-does">{does}</p>}
      <div className="new-chat-ways">
        {ways.map((words) => (
          <button key={words} type="button" onClick={() => props.onBegin(words)}>
            {words}
          </button>
        ))}
      </div>
    </div>
  );
}
