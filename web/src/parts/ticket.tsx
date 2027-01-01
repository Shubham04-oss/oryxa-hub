// A choice between a few things with a time or a price: a train, a room, a table. Each is a ticket, one of
// them is picked, and the row under them asks for that one.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { loadPicture } from "../data/files.ts";
import type { Ticket } from "../data/inbox.ts";
import { Icon } from "../ui.tsx";

export type TicketChoice = { label: string; description?: string; ticket?: Ticket };

/** What the row under the tickets says of the picked one, where its own words begin with what a yes does. */
const ACTS: Record<string, { yes: string; no: string }> = {
  book: { yes: "Book it", no: "Not now" },
  buy: { yes: "Buy it", no: "Not now" },
  hold: { yes: "Hold it", no: "Not yet" },
  order: { yes: "Order it", no: "Not now" },
  rent: { yes: "Rent it", no: "Not now" },
  reserve: { yes: "Reserve it", no: "Not yet" },
  take: { yes: "Take it", no: "Not now" },
};
/** "Book the 08:10 for ₹1,240?", "You can cancel until this evening.", and its two buttons. */
export function askOf({ label, description }: TicketChoice) {
  const verb = label.trim().split(/\s/, 1)[0].toLowerCase();
  const act = Object.hasOwn(ACTS, verb) ? ACTS[verb] : { yes: "Pick it", no: "Not now" };
  return { title: `${label.trim().replace(/[.?!]+$/, "")}?`, line: description, ...act };
}

/** Whether all of them have a ticket: else they are words, as one alone would not be a choice of tickets. */
export const areTickets = (
  options: readonly TicketChoice[],
): options is readonly (TicketChoice & { ticket: Ticket })[] =>
  options.length > 0 && options.every(({ ticket }) => !!ticket);

/** A place, a room or a table: it has a picture, or only a name, a line and a price, and nothing for a stub. */
const isPlace = ({ over, note, seat, picture }: Ticket) => !!picture || (!over && !note && !seat);

/** The picture on a place. Where there is none to be had, as from a computer that sleeps, the card goes without. */
function Picture({ path, alt }: NonNullable<Ticket["picture"]>) {
  const [seen, setSeen] = useState<{ url: string; isPhoto: boolean } | "none">();
  useEffect(() => {
    let url = "";
    let isGone = false;
    loadPicture(path).then(
      (file) => {
        if (isGone) return;
        url = URL.createObjectURL(file);
        // Of a drawing nothing may be cut off, and a photo with grey beside it looks broken.
        setSeen({ url, isPhoto: file.type !== "image/png" });
      },
      () => !isGone && setSeen("none"),
    );
    return () => {
      isGone = true;
      URL.revokeObjectURL(url);
    };
  }, [path]);
  if (seen === "none") return null;
  return (
    <span className="place-picture" data-photo={seen?.isPhoto || undefined}>
      {seen && <img src={seen.url} alt={alt} onError={() => setSeen("none")} />}
    </span>
  );
}

const STUB = 92;
/** Its outline, `w` wide and 128 high, with a bite above and below where the stub begins. */
const outline = (w: number) =>
  `M19 1H${w - STUB - 9}A9 9 0 0 0 ${w - STUB + 9} 1H${w - 19}A18 18 0 0 1 ${w - 1} 19V109A18 18 0 0 1 ${w - 19} 127H${w - STUB + 9}A9 9 0 0 0 ${w - STUB - 9} 127H19A18 18 0 0 1 1 109V19A18 18 0 0 1 19 1Z`;

/** How wide the first ticket is: they are all as wide, and the outline has to be drawn for it. */
function useWidth(el: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const one = el?.firstElementChild;
    if (!(one instanceof HTMLElement)) return;
    const read = () => setWidth(Math.max(200, one.offsetWidth));
    read();
    const watch = new ResizeObserver(() => flushSync(read));
    watch.observe(one);
    return () => watch.disconnect();
  }, [el]);
  return width;
}

/** The tickets, two beside each other where there is room. */
export function Tickets(props: {
  /** What they are a choice of, for a screen reader: "Which train to Mumbai?" */
  label: string;
  choices: readonly (TicketChoice & { ticket: Ticket })[];
  /** Which of them, by its place. */
  picked?: number;
  /** Left out once it is settled: the others are faint then. */
  onPick?(at: number): void;
}) {
  const { choices, picked, onPick } = props;
  const [el, setEl] = useState<HTMLElement | null>(null);
  const width = useWidth(el);
  return (
    <RadioGroup
      ref={setEl}
      className="tickets"
      aria-label={props.label}
      value={picked ?? null}
      readOnly={!onPick}
      data-settled={!onPick || undefined}
      onValueChange={(at) => at !== null && onPick?.(at)}
    >
      {choices.map(({ ticket }, at) => {
        const { over, big, under, price, seat, picture } = ticket;
        const place = isPlace(ticket);
        // A place has no stub to say the seat on.
        const note = place ? [ticket.note, seat].filter(Boolean).join(", ") : ticket.note;
        return (
          <Radio.Root
            // biome-ignore lint/suspicious/noArrayIndexKey: two can say the same.
            key={at}
            value={at}
            nativeButton
            render={<button type="button" />}
            className={place ? "place" : "ticket"}
            aria-label={[over, big, under, note, price, place ? picture?.alt : seat]
              .filter(Boolean)
              .join(", ")}
          >
            {picture && <Picture {...picture} />}
            {!place && width > 0 && (
              <svg width={width} height="128" viewBox={`0 0 ${width} 128`} aria-hidden="true">
                <path className="ticket-paper" d={outline(width)} />
                <path className="ticket-tear" d={`M${width - STUB} 18V110`} />
              </svg>
            )}
            <span className="ticket-says">
              {over && <span className="ticket-over cut">{over}</span>}
              <span className="ticket-big cut">{big}</span>
              {under && <span className="ticket-under cut">{under}</span>}
              {note && <span className="ticket-note cut">{note}</span>}
            </span>
            {place ? (
              price && <span className="place-price">{price}</span>
            ) : (
              <span className="ticket-stub">
                {price && <span className="ticket-price cut">{price}</span>}
                {seat && <span className="ticket-seat cut">{seat}</span>}
                <span className="ticket-mark">
                  {at === picked && <Icon name="check" size={12} pen={3.4} />}
                </span>
              </span>
            )}
          </Radio.Root>
        );
      })}
    </RadioGroup>
  );
}
