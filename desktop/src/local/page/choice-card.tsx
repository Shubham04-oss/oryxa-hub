// The agent's own questions, answered by picking or in the person's words. It looks like the web
// app's approval card, which asks for a yes.
import { useState } from "react";
import { Mascot } from "../../../../web/src/ui.tsx";
import type { Answers, Choice } from "../driver.ts";

export function ChoiceCard(props: {
  id: string;
  choices: readonly Choice[];
  /** The answers, or false for "rather not say". */
  onAnswer: (answer: Answers | false) => void;
}) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [own, setOwn] = useState<Record<string, string>>({});
  const answers = Object.fromEntries(
    props.choices.map(({ question }) => [
      question,
      [...(picked[question] ?? []), own[question]?.trim()].filter(Boolean).join(", "),
    ]),
  );
  const whole = Object.values(answers).every(Boolean);
  return (
    <form
      className="approval"
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) props.onAnswer(answers);
      }}
    >
      <header className="approval-head">
        <Mascot size={26} />
        <span className="approval-who">
          <strong>Your agent</strong>
        </span>
        <span className="needs-you">Needs you</span>
      </header>
      {props.choices.map(({ question, options, many }) => (
        <fieldset key={question} className="local-choice">
          <legend className="approval-what">{question}</legend>
          <div className="choice-grid">
            {options.map(({ label, description }) => (
              <label key={label} className="choice">
                <input
                  type={many ? "checkbox" : "radio"}
                  name={`${props.id} ${question}`}
                  checked={picked[question]?.includes(label) ?? false}
                  onChange={(event) => {
                    const rest = many ? (picked[question] ?? []).filter((l) => l !== label) : [];
                    const now = event.target.checked ? [...rest, label] : rest;
                    setPicked({ ...picked, [question]: now });
                    // One answer only: picking one replaces their own words.
                    if (!many) setOwn({ ...own, [question]: "" });
                  }}
                />
                <span className="choice-text">
                  <span className="choice-label">{label}</span>
                  {description && <span className="choice-line">{description}</span>}
                </span>
              </label>
            ))}
          </div>
          <input
            className="field"
            aria-label={`Your own answer to: ${question}`}
            placeholder={options.length ? "Or say it in your own words" : "Your answer"}
            value={own[question] ?? ""}
            onChange={(event) => {
              setOwn({ ...own, [question]: event.target.value });
              if (!many) setPicked({ ...picked, [question]: [] });
            }}
          />
        </fieldset>
      ))}
      <div className="actions">
        <button type="submit" className="button gold" disabled={!whole}>
          Answer
        </button>
        <button type="button" className="button" onClick={() => props.onAnswer(false)}>
          You decide
        </button>
      </div>
    </form>
  );
}
