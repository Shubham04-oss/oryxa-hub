// Settings → Skills: what the person's agents know how to do step by step. Ours are put in with a press. In the
// Mac app those of their own that are on this Mac are here too, each to copy to the hub or not, and the copies
// are everywhere, to take out. Not on the list of pages where the hub has none.
import { type ReactNode, useEffect, useState } from "react";
import { HubError } from "../../data/auth.ts";
import { copySkill, installSkill, removeSkill, type Skills } from "../../data/skills.ts";
import type { MacSkill } from "../../data/this-mac.ts";
import { Question } from "../../question.tsx";
import { Button, type Load, Loaded } from "../../ui.tsx";
import { Block, Page, Row, useSaid, Value } from "./parts.tsx";

/** "weekly-report" as people would write it. */
const titleOf = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ");
/** What it does. The rest of a description tells an agent when to use it. */
const lineOf = (description: string) => description.split(/(?<=[.!?])\s/)[0];

export function SkillsPage(props: {
  load: Load<Skills>;
  retry(): void;
  onChange(skills: Skills): void;
}) {
  const [busy, setBusy] = useState<string>();
  const [asking, setAsking] = useState<string>();
  const { said, say } = useSaid();
  /** The one on this Mac that `said` is about: their list can be long, so it is said in its row. */
  const [inRow, setInRow] = useState<string>();
  /** `act` gives nothing where they thought better of it. */
  const change = async (
    name: string,
    act: (name: string) => Promise<Skills | undefined>,
    done: string,
  ) => {
    setBusy(name);
    setInRow(undefined);
    say();
    try {
      const next = await act(name);
      if (!next) return;
      props.onChange(next);
      say(done);
    } catch (error) {
      const isFull = error instanceof HubError && error.code === "too_many_skills";
      say(
        isFull
          ? "You have as many skills as the hub keeps. Remove one first."
          : "Could not reach the hub. Try again.",
        true,
      );
    } finally {
      setBusy(undefined);
    }
  };
  const remove = (name: string) =>
    void change(name, removeSkill, `${titleOf(name)} is removed. Your agents no longer use it.`);
  const removes = (name: string, onPick: () => void) => (
    <Button
      kind="quiet"
      size={32}
      aria-label={`Remove ${titleOf(name)}`}
      waiting={busy === name}
      onClick={onPick}
    >
      Remove
    </Button>
  );
  const copy = (name: string) => {
    void change(
      name,
      async () => {
        const files = await window.thisMac?.copySkill?.(name);
        return files ? copySkill(name, files) : undefined;
      },
      "Your agents can use it everywhere.",
    );
    setInRow(name);
  };
  return (
    <Page
      drawing="spark"
      title="Skills"
      line="Steps for one kind of work, which all your agents follow."
    >
      <Loaded load={props.load} retry={props.retry}>
        {({ ours, own }) => (
          <>
            <Block head="From Oryxa" foot={!inRow && said}>
              {ours.map(({ name, description, installed }) => (
                <Row key={name} name={titleOf(name)} finds={false} line={lineOf(description)}>
                  {own.some((one) => one.name === name) ? (
                    <Value>You use your own</Value>
                  ) : installed ? (
                    <>
                      <Value>Installed</Value>
                      {removes(name, () => remove(name))}
                    </>
                  ) : (
                    <Button
                      kind="do"
                      size={32}
                      aria-label={`Install ${titleOf(name)}`}
                      waiting={busy === name}
                      onClick={() =>
                        void change(
                          name,
                          installSkill,
                          `${titleOf(name)} is installed. Ask any of your agents for it.`,
                        )
                      }
                    >
                      Install
                    </Button>
                  )}
                </Row>
              ))}
            </Block>
            <OnThisMac
              own={own}
              busy={busy}
              onCopy={copy}
              said={(name) => name === inRow && said}
            />
            {own.length > 0 && (
              <Block head="Your own, in the hub" foot="Only you and your agents can read these.">
                {own.map(({ name, description }) => (
                  <Row key={name} name={name} finds={false} line={lineOf(description)}>
                    {removes(name, () => setAsking(name))}
                  </Row>
                ))}
              </Block>
            )}
          </>
        )}
      </Loaded>
      {asking && (
        <Question
          title={`Remove ${asking} from the hub?`}
          line="The hub deletes its copy. The one on your Mac stays."
          no="Keep it"
          yes="Remove"
          onNo={() => setAsking(undefined)}
          onYes={() => {
            setAsking(undefined);
            remove(asking);
          }}
        />
      )}
    </Page>
  );
}

/** Their own skills on this Mac, as its app finds them. No such block in a browser, or an older app. */
function OnThisMac(props: {
  own: Skills["own"];
  busy?: string;
  onCopy(name: string): void;
  said(name: string): ReactNode;
}) {
  const [found, setFound] = useState<readonly MacSkill[]>();
  const { own } = props;
  // Once more after each copy, and as they come back: they may have changed one meanwhile.
  useEffect(() => {
    let live = true;
    const look = () =>
      void window.thisMac?.skills?.(own.map(({ name }) => name)).then(
        (all) => live && setFound(all),
        () => {},
      );
    look();
    addEventListener("focus", look);
    return () => {
      live = false;
      removeEventListener("focus", look);
    };
  }, [own]);
  if (!found) return null;
  const copied = new Map(own.map(({ name, hash }) => [name, hash]));
  return (
    <Block
      head="On this Mac"
      foot={
        found.length > 0 &&
        "Your agents use these while they work on this Mac. Copy one to the hub to have it everywhere."
      }
    >
      {!found.length && (
        <Row
          name="None yet"
          finds={false}
          line="Those you have in Claude Code, Codex or Cursor show here"
        />
      )}
      {found.map(({ name, from, hash }) => (
        <Row key={name} name={name} finds={false} line={`from ${from}`} wrong={props.said(name)}>
          {copied.has(name) && copied.get(name) === hash ? (
            <Value>In the hub</Value>
          ) : (
            <Button
              kind="quiet"
              size={32}
              aria-label={copied.has(name) ? `Copy ${name} again` : `Copy ${name} to the hub`}
              waiting={props.busy === name}
              onClick={() => props.onCopy(name)}
            >
              {copied.has(name) ? "Copy again" : "Copy to hub"}
            </Button>
          )}
        </Row>
      ))}
    </Block>
  );
}
