// The agent's own questions, answered by picking or in the person's words. It looks like the web
// app's question (web/src/choice.tsx), which asks one at a time.
import { useState } from "react";
import { Button } from "../../../../web/src/ui.tsx";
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
      className="ask pick"
      onSubmit={(event) => {
        event.preventDefault();
        if (whole) props.onAnswer(answers);
      }}
    >
      {props.choices.map(({ question, options, many }) => (
        <fieldset key={question} aria-label={question}>
          <div className="pick-question">
            <div className="ask-words">
              <h2>{question}</h2>
              {many && <p>Pick any</p>}
            </div>
            <div className="pick-list">
              {options.map(({ label, description }) => (
                <label key={label} className="pick-row">
                  <span className="pick-words">
                    <span>{label}</span>
                    {description && <span>{description}</span>}
                  </span>
                  <input
                    className="pick-mark"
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
                </label>
              ))}
              <input
                className="pick-own"
                aria-label={`Your own answer to: ${question}`}
                placeholder={options.length ? "Or say it in your own words" : "Your answer"}
                value={own[question] ?? ""}
                onChange={(event) => {
                  setOwn({ ...own, [question]: event.target.value });
                  if (!many) setPicked({ ...picked, [question]: [] });
                }}
              />
            </div>
          </div>
        </fieldset>
      ))}
      <div className="ask-buttons">
        <Button type="submit" kind="do" waiting={!whole}>
          Answer
        </Button>
        <Button onClick={() => props.onAnswer(false)}>You decide</Button>
      </div>
    </form>
  );
}
