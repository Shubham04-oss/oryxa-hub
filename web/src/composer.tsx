// The box you type in, as the design canvas draws it (Composer): files above the words, Stop while
// your agent answers, and Send once there is something to send.
import { type RefObject, useId, useRef } from "react";
import type { FilePart } from "./data/chats.ts";
import { Button, Icon } from "./ui.tsx";

export function Composer(props: {
  box: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  onDraft(text: string): void;
  files: readonly FilePart[];
  onAttach(files: FilePart[]): void;
  onRemove(index: number): void;
  onSend(): void;
  /** A turn is running that can be stopped. */
  canStop: boolean;
  onStop(): void;
  /** Nothing can be sent now. */
  blocked: boolean;
  /** A card in the conversation waits for the person, out of view. */
  waiting?: { says: string; onShow(): void };
}) {
  const boxId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const { box, files, waiting } = props;
  const ready = !props.blocked && (props.draft.trim() !== "" || files.length > 0);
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
          placeholder="Message your agent"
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
