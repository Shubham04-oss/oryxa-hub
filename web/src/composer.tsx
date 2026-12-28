// The box you type in, as the design canvas draws it (Composer): files above the words, Stop while
// your agent answers, and Send once there is something to send.
import { type ReactNode, type RefObject, useId, useRef } from "react";
import type { FilePart } from "./data/chats.ts";
import { canPickWork, type Look, type Seat, type ThisMac, type Work } from "./data/this-mac.ts";
import { Menu } from "./menu.tsx";
import { AppLogo, useLooks } from "./own-app.tsx";
import { Button, Icon } from "./ui.tsx";

export function Composer(props: {
  box: RefObject<HTMLTextAreaElement | null>;
  /** Whom it goes to, as its hint says it. */
  to: string;
  draft: string;
  onDraft(text: string): void;
  files: readonly FilePart[];
  onAttach(files: FilePart[]): void;
  onRemove(index: number): void;
  onSend(): void;
  /** A turn is running that can be stopped. */
  canStop: boolean;
  onStop(): void;
  /** Who answers, where the person can pick (`SeatPicker`). */
  seat?: ReactNode;
  /** Nothing can be sent now. */
  blocked: boolean;
  /** Not yet, as the one they picked can't answer or the chat catches up: they may write meanwhile. */
  waits?: boolean;
  /** A card in the conversation waits for the person, out of view. */
  waiting?: { says: string; onShow(): void };
}) {
  const boxId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const { box, files, waiting } = props;
  const ready = !props.blocked && !props.waits && (props.draft.trim() !== "" || files.length > 0);
  const send = () => {
    if (ready) props.onSend();
  };
  return (
    <form
      className="composer"
      aria-label="Message"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {waiting && (
        <div className="composer-waiting" role="status">
          <span className="dot" aria-hidden="true" />
          <span className="trunc">{waiting.says}</span>
          <Button onClick={waiting.onShow}>Show</Button>
        </div>
      )}
      {files.length > 0 && (
        <ul className="composer-files" aria-label="Attached">
          {files.map((file, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the same file can be attached twice.
            <li key={`${index} ${file.filename}`}>
              <Icon name="page" size={12} />
              <span className="trunc">{file.filename}</span>
              <button
                type="button"
                className="composer-button"
                aria-label={`Remove ${file.filename}`}
                onClick={() => {
                  props.onRemove(index);
                  // The button goes with its file, so the keyboard moves to the box.
                  box.current?.focus();
                }}
              >
                <Icon name="close" size={11} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-line">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            // Cleared, so the same file can be picked again after it was removed.
            event.target.value = "";
            void Promise.all(picked.map(readFile)).then(props.onAttach, () => undefined);
          }}
        />
        <button
          type="button"
          className="composer-button"
          aria-label="Attach a file"
          title="Attach a file"
          disabled={props.blocked}
          onClick={() => picker.current?.click()}
        >
          <Icon name="plus" size={15} />
        </button>
        <label htmlFor={boxId} className="sr-only">
          Message
        </label>
        <textarea
          id={boxId}
          ref={box}
          rows={1}
          placeholder={`Message ${props.to}`}
          value={props.draft}
          disabled={props.blocked}
          onChange={(event) => props.onDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter that ends a word being composed (Japanese, Hindi) is not Send.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
        <div className="composer-acts">
          {props.seat}
          {props.canStop && (
            <button
              type="button"
              className="composer-button stop"
              aria-label="Stop"
              title="Stop"
              onClick={props.onStop}
            >
              <span aria-hidden="true" />
            </button>
          )}
          {(ready || !props.canStop) && (
            <button
              type="submit"
              className="composer-button send"
              aria-label="Send"
              title="Send"
              aria-disabled={!ready}
            >
              <Icon name="send" size={15} />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

const seats = { claude: "Claude", codex: "Codex", cloud: "Our cloud" };

/** Why one can't answer, beside its name. Picking it all the same has the chat say what helps. */
const why: Partial<Record<Look["status"], string>> = {
  checking: "Checking",
  signed_out: "Signed out",
  signing: "Signed out",
  not_installed: "Not on this Mac",
  too_old: "Too old",
  limit: "Used up",
  no_answer: "Could not check",
};

const works = { cloud: "Cloud computer", mac: "This Mac" };

/** Who answers the next message, and where one of the person's own apps then works. */
export function SeatPicker(props: {
  mac: ThisMac;
  seat: Seat;
  work: Work;
  onPick(seat: Seat, work: Work): void;
}) {
  const { mac, seat, work } = props;
  const looks = useLooks(mac);
  const onMac = seat !== "cloud" && work === "mac";
  return (
    <Menu
      label="Who answers"
      side="top"
      width={212}
      trigger={
        <button
          type="button"
          className="composer-seat"
          aria-label={`Who answers: ${seats[seat]}${onMac ? ", working on this Mac" : ""}`}
          title="Who answers"
        >
          <AppLogo app={seat} size={14} />
          {onMac ? `${seats[seat]} · ${works.mac}` : seats[seat]}
          <Icon name="chevron" size={11} />
        </button>
      }
      items={(["claude", "codex", "cloud"] as const).map((one) => ({
        id: one,
        name: seats[one],
        icon: <AppLogo app={one} size={14} />,
        more: one === "cloud" ? undefined : why[looks[one].status],
        picked: one === seat,
        onPick: () => props.onPick(one, work),
      }))}
      {...(seat !== "cloud" &&
        canPickWork() && {
          also: {
            name: "Commands and files",
            items: (["cloud", "mac"] as const).map((one) => ({
              id: `work-${one}`,
              name: works[one],
              picked: one === work,
              onPick: () => props.onPick(seat, one),
            })),
          },
        })}
    />
  );
}

const readFile = (file: File) =>
  new Promise<FilePart>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({
        type: "file",
        data: String(reader.result),
        mediaType: file.type || "application/octet-stream",
        filename: file.name,
      });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
