// Settings → Skills: what the person's agents know how to do step by step. Ours are put in with a press, and
// the copies of the person's own are there to take out. Not on the list of pages where the hub has none.
import { useState } from "react";
import { HubError } from "../../data/auth.ts";
import { installSkill, removeSkill, type Skills } from "../../data/skills.ts";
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
  const change = async (name: string, act: typeof installSkill, done: string) => {
    setBusy(name);
    say();
    try {
      props.onChange(await act(name));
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
  return (
    <Page
      drawing="spark"
      title="Skills"
      line="Steps for one kind of work, which all your agents follow."
    >
      <Loaded load={props.load} retry={props.retry}>
        {({ ours, own }) => (
          <>
            <Block head="From Oryxa" foot={said}>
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
