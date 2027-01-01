// Settings → Notifications: what may ring on this Mac, how one looks, what comes by email, and when nothing rings.
import { useEffect, useRef, useState } from "react";
import type { AgentView } from "../../agents.tsx";
import { type Edits, HoursPick, NotKept } from "../../day.tsx";
import { type Notification, turn, turnedOn } from "../../notify.ts";
import { useFocusKept } from "../../panel.tsx";
import { Stamp, type StampOf } from "../../parts/stamp.tsx";
import { type AgentState, Button, inView, type Load, Loaded, Switch } from "../../ui.tsx";
import { Block, Page, Row } from "./parts.tsx";

type Kind = {
  kind: Notification["kind"];
  name: string;
  line: string;
  /** Whose stamp it has: the main one's, or the first of the others if there is one. */
  of: number;
  state: AgentState;
  /** The words of one, as notify.ts and the Mac app write them. */
  title(name: string): string;
  says: string;
};
const kinds: readonly Kind[] = [
  {
    kind: "needs-yes",
    name: "Needs your yes",
    line: "Or your answer. It can’t go on without you.",
    ...{ of: 1, state: "Needs you", title: (name) => `${name} needs your yes` },
    says: "Open it to answer.",
  },
  {
    kind: "brief",
    name: "Morning brief",
    line: "When it is in.",
    ...{ of: 0, state: "Idle", title: () => "Your brief is here" },
    says: "Open it to read.",
  },
  {
    kind: "finished",
    name: "Finished a task",
    line: "Only when you’re looking elsewhere.",
    ...{ of: 2, state: "Idle", title: (name) => `${name} is done` },
    says: "Open it to see.",
  },
];

type Named = StampOf & Pick<AgentView, "name">;

export function NotifyPage(props: {
  person: string;
  /** Their agents, the main one first; unset until the hub has answered. */
  agents?: readonly Named[];
  load: Load<unknown>;
  retry(): void;
  edits: Edits;
}) {
  const { person, agents = [], edits } = props;
  const { shown } = edits;
  const [on, setOn] = useState(() => turnedOn(person));
  const [refused, setRefused] = useState(false);
  const [isShown, setIsShown] = useState(false);
  const agentOf = (n: number): Named =>
    agents[Math.min(n, agents.length - 1)] ?? { name: "Your agent", character: 0, main: true };
  const shows = useRef<HTMLButtonElement>(null);
  const kept = useFocusKept(() => shows.current?.focus());
  const example = isShown && kinds.find(({ kind }) => on.includes(kind));
  useEffect(() => {
    if (!isShown) return;
    const away = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Before Settings hears it, which it would close.
      event.preventDefault();
      setIsShown(false);
    };
    addEventListener("keydown", away, true);
    return () => removeEventListener("keydown", away, true);
  }, [isShown]);
  return (
    <>
      <Page drawing="bell" title="Notifications" line="What may ring on this Mac.">
        <Block
          head="Tell me when"
          acts={
            <Button
              ref={shows}
              kind="quiet"
              size={32}
              // Of one that is on: with none there is nothing that rings.
              waiting={!on.length}
              onClick={() => setIsShown(!isShown)}
            >
              Show an example
            </Button>
          }
          foot={
            refused ? (
              <span className="error" role="alert" ref={inView}>
                Your Mac does not allow notifications from Oryxa Hub. Allow them in System Settings,
                then turn this on.
              </span>
            ) : (
              "What needs you waits in the Inbox too, whatever you switch off here."
            )
          }
        >
          {kinds.map(({ kind, name, line, of, state }) => (
            <Row
              key={kind}
              name={name}
              line={line}
              lead={<Stamp agent={agentOf(of)} size="xs" state={state} />}
            >
              <Switch
                label={name}
                on={on.includes(kind)}
                onChange={(next) =>
                  void turn(person, kind, next).then((allowed) => {
                    setRefused(!allowed);
                    setOn(turnedOn(person));
                  })
                }
              />
            </Row>
          ))}
        </Block>
        <Loaded load={props.load} retry={props.retry}>
          {() =>
            shown && (
              <>
                {shown.waitingMail !== undefined && (
                  <Block head="By email">
                    <Row
                      name="Waits for an hour"
                      line="An email that says who needs your yes, and never what it is about."
                    >
                      <Switch
                        label="Waits for an hour"
                        on={shown.waitingMail}
                        onChange={(waitingMail) => {
                          edits.show({ waitingMail });
                          edits.settle();
                        }}
                      />
                    </Row>
                  </Block>
                )}
                <Block head="Quiet hours">
                  <Row name="Nothing rings between" wide>
                    <HoursPick edits={{ ...edits, shown }} of="quiet" word="and" />
                  </Row>
                </Block>
              </>
            )
          }
        </Loaded>
        <NotKept edits={edits} />
      </Page>
      {example && (
        <button
          type="button"
          className="set-example pop-in"
          aria-label="Close this example"
          {...kept}
          onClick={() => setIsShown(false)}
        >
          <Stamp agent={agentOf(example.of)} size="xs" state={example.state} />
          <span className="set-example-words">
            <span className="set-example-top">
              <strong className="cut">{example.title(agentOf(example.of).name)}</strong>
              <span>now</span>
            </span>
            <span className="cut">{example.says}</span>
          </span>
        </button>
      )}
    </>
  );
}
