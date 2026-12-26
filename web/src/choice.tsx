// A question the agent asks, with choices, as the design canvas draws it (Choice). eve asks one
// question at a time, and one answer is all it takes: a choice, or the person's own words.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useId, useState } from "react";
import { YOU_DECIDE } from "./tool-row.tsx";
import { type Answer, type AnswerState, Button, Closed, Icon } from "./ui.tsx";

export function Choice(props: {
  title: string;
  /** The rest of what it asks, when it asks in more than one line. */
  line?: string;
  options: readonly { id: string; label: string; description?: string }[];
  /** The option picked for the person until they pick. */
  initial?: string;
  freeform: boolean;
  state?: AnswerState;
  onAnswer(answer: Answer): void;
}) {
  const { options } = props;
  const [picked, setPicked] = useState(props.initial ?? "");
  const [own, setOwn] = useState("");
  const titleId = useId();
  const busy = props.state === "sending";
  const whole = !busy && !!(picked || own.trim());
  return (
    <form
      className="ask pick"
      aria-labelledby={titleId}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) props.onAnswer(picked ? { optionId: picked } : { text: own.trim() });
      }}
    >
      <div className="pick-question">
        <div className="ask-words">
          <h2 id={titleId}>{props.title}</h2>
          {props.line && <p>{props.line}</p>}
        </div>
        <div className="pick-list">
          {options.length > 0 && (
            <RadioGroup
              aria-labelledby={titleId}
              value={picked}
              // One answer: picking one replaces the person's own words, and the other way round.
              onValueChange={(id: string) => {
                setPicked(id);
                setOwn("");
              }}
            >
              {options.map((option) => (
                // biome-ignore lint/a11y/noLabelWithoutControl: Radio.Root is the control.
                <label key={option.id} className="pick-row">
                  <span className="pick-words">
                    <span>{option.label}</span>
                    {option.description && <span>{option.description}</span>}
                  </span>
                  <Radio.Root value={option.id} className="pick-mark">
                    <Icon name="check" size={11} />
                  </Radio.Root>
                </label>
              ))}
            </RadioGroup>
          )}
          {props.freeform && (
            <input
              className="pick-own"
              aria-label={options.length ? `Your own answer to: ${props.title}` : "Your answer"}
              placeholder={options.length ? "Or say it in your own words" : "Your answer"}
              value={own}
              onChange={(event) => {
                setOwn(event.target.value);
                setPicked("");
              }}
            />
          )}
        </div>
      </div>
      {props.state === "sent" || props.state === "already" ? (
        <Closed state={props.state} />
      ) : (
        <div className="ask-buttons">
          <Button type="submit" kind="do" waiting={!whole}>
            Answer
          </Button>
          {props.freeform && (
            <Button waiting={busy} onClick={() => props.onAnswer({ text: YOU_DECIDE })}>
              You decide
            </Button>
          )}
        </div>
      )}
      {busy && (
        <p className="caption" role="status">
          Sending your answer
        </p>
      )}
      {props.state === "failed" && (
        <p className="error" role="alert">
          Your answer did not go through. Try again.
        </p>
      )}
    </form>
  );
}
