// One question for the whole app, for what can't be undone: the safe answer first, the act last, red
// only when nothing brings it back.
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Button } from "./ui.tsx";

/** Shown while it is mounted: it closes itself, then says which way it went, once. */
export function Question(props: {
  title: string;
  line?: ReactNode;
  /** What goes and what stays, each with its word. */
  facts?: readonly (readonly [string, ReactNode])[];
  /** Typed first when the act can't be undone. */
  word?: string;
  no: string;
  yes: string;
  danger?: boolean;
  onNo(): void;
  onYes(): void;
}) {
  const [open, setOpen] = useState(true);
  const [typed, setTyped] = useState("");
  const agreed = useRef(false);
  const waiting = props.word !== undefined && typed.trim().toLowerCase() !== props.word;
  const yes = (event: FormEvent) => {
    event.preventDefault();
    if (waiting || !open) return;
    agreed.current = true;
    setOpen(false);
  };
  return (
    <AlertDialog.Root
      open={open}
      // Escape says no, as the first button does.
      onOpenChange={setOpen}
      // Told once it has gone, so the caller can take it away without cutting its closing short.
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) (agreed.current ? props.onYes : props.onNo)();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="dim" />
        <AlertDialog.Popup className="question" render={<form onSubmit={yes} />}>
          <AlertDialog.Title>{props.title}</AlertDialog.Title>
          <AlertDialog.Description render={<div />}>
            {props.line && <p className="question-line">{props.line}</p>}
            {props.facts && (
              <dl className="question-facts">
                {props.facts.map(([name, what]) => (
                  <div key={name} style={{ display: "contents" }}>
                    <dt>{name}</dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            )}
          </AlertDialog.Description>
          {props.word !== undefined && (
            <label className="question-word">
              Type “{props.word}” to confirm
              <input
                className="field"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
          )}
          <div className="question-buttons">
            <AlertDialog.Close
              render={
                <Button kind="quiet" size={36}>
                  {props.no}
                </Button>
              }
            />
            <Button type="submit" size={36} kind={props.danger ? "danger" : "do"} waiting={waiting}>
              {props.yes}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
