// The cards on the right of a page about somebody: one of them is open, and the others are a line each. They
// wait there unseen, a little further to the right, until the person asks for them.
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useFade } from "./fade.ts";
import { Beside, placed, useFocusKept, usePlan } from "./panel.tsx";
import { Postcard, PostRow, TwoSides } from "./parts/cards.tsx";
import { Ring } from "./parts/controls.tsx";
import { Paper } from "./parts/stamp.tsx";
import { Button, useHeld } from "./ui.tsx";
import { toWords } from "./who.tsx";

export type PileCard = {
  id: string;
  /** Over its title: whose it is, or when it was. As a line it stands under that. */
  from: string;
  title: string;
  /** Only on the one that is open. */
  line?: ReactNode;
  /** Whose or what it is: in a line, and large. */
  small: ReactNode;
  large: ReactNode;
  /** It goes on, or it waits for the person: dashed, and in a line with a dot if they are to do something. */
  open?: "goes on" | "waits";
  /** In place of the large picture, one that moves. The card is as wide as that then. */
  live?: ReactNode;
  /** The buttons. Without any there is "Open", for `onPick`. */
  acts?: ReactNode;
  /** What a press on the card does once it is open. */
  onPick?(): void;
  /** Its glass back is up: it was answered, and the next one takes its place. */
  down?: boolean;
};

/** An icon as a card has it: round in a line, and on paper once that is open. */
export const iconOf = (icon: (size: number, pen: number) => ReactElement) => ({
  small: <span className="pile-icon">{icon(16, 1.8)}</span>,
  large: (
    <Paper size="m" fill="var(--well)">
      <span className="stamp-inner pile-paper">{icon(22, 1.7)}</span>
    </Paper>
  ),
});

export function Pile(props: {
  /** What they are, for a screen reader. */
  label: string;
  cards: readonly PileCard[];
  /** They are asked for. */
  out: boolean;
  /**
   * Set where the cards have a glass back. While nothing needs the person they come in with that up, and
   * turn over one after the other.
   */
  isCalm?: boolean;
  /** One stamp stands over the page's words, and not a row of faces. */
  hasStamp?: boolean;
  /** Which of them is open. */
  at: number;
  onAt(at: number): void;
  /** Unset for one that comes and goes by itself. */
  onHide?(): void;
}) {
  const { cards, out, isCalm } = props;
  const { desk, room } = usePlan() ?? {};
  const { x: left = 0, y: top = 0 } = desk?.beside ?? {};
  const at = Math.min(props.at, cards.length - 1);
  const isLive = !!cards[at]?.live && at === 0;
  const list = useRef<HTMLUListElement>(null);
  useFade(list);
  const tall = useTall(list);
  const [openId, { y = 0, h: high = 0 }] = [cards[at]?.id, desk?.cards[at] ?? {}];
  const long = !!desk?.long && out;
  const over = y - top - ((desk?.beside.h ?? 0) - high) / 2;
  // Where they scroll, the one that is open is in the middle.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as it is opened or moves, and not for another height.
  useLayoutEffect(() => {
    if (long && openId && list.current) list.current.scrollTop = over;
  }, [long, openId, y]);
  // Answered, or put away: the keyboard goes to the card that is open now, or to the words that bring them back.
  const kept = useFocusKept(() => {
    const open = list.current?.querySelector<HTMLElement>('.pile-press[aria-expanded="true"]');
    if (out && open) open.focus();
    else toWords();
  });
  // One more card or one less moves them all.
  const { style: still } = useHeld(`${cards[at]?.id} ${at} of ${cards.length} ${out}`);
  const face = (card: PileCard, i: number, high?: number) => {
    if (i !== at)
      return (
        <PostRow
          as="div"
          slim
          raised
          open={!!card.open}
          title={card.title}
          line={card.from}
          stamp={card.small}
        >
          {card.open === "waits" && <span className="dot" />}
        </PostRow>
      );
    if (card.live && !i) return <LiveCard card={card} high={high && high - 115} />;
    return (
      <Postcard
        open={!!card.open}
        from={card.from}
        title={card.title}
        line={card.line}
        stamp={card.large}
      >
        {card.acts ??
          (card.onPick && (
            <Button kind="quiet" size={34} onClick={card.onPick}>
              Open
            </Button>
          ))}
      </Postcard>
    );
  };
  return (
    <Beside
      label={props.label}
      beside={out && cards.length > 0 && "cards"}
      cards={cards.length}
      open={at}
      live={isLive}
      tall={tall}
      faces={!props.hasStamp}
    >
      <ul
        ref={list}
        className="pile"
        data-out={out || undefined}
        data-long={desk?.long || undefined}
        inert={!out}
        style={desk && placed(desk.beside)}
        {...kept}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) props.onHide?.();
        }}
      >
        {cards.map((card, i) => {
          const { x = 0, y = 0, w, h } = desk?.cards[i] ?? {};
          return (
            <li
              key={card.id}
              className="pile-card"
              data-held={(i === at && !!still.pointerEvents) || undefined}
              style={
                {
                  ...{ left: x - left, top: y - top, width: w, height: h },
                  "--lag": `${i * 40}ms`,
                  // The shadow of each falls on the one under it.
                  zIndex: cards.length - i,
                } as CSSProperties
              }
            >
              {/* All of it can be pressed, but for its own buttons, which lie over this. */}
              <button
                type="button"
                className="pile-press"
                aria-label={card.title}
                aria-expanded={i === at}
                onClick={() => (i === at && card.onPick ? card.onPick() : props.onAt(i))}
              />
              {isCalm === undefined ? (
                face(card, i, h)
              ) : (
                <TwoSides down={!!card.down || (isCalm && !out)} wait={isCalm ? 260 + i * 70 : 0}>
                  {face(card, i, h)}
                </TwoSides>
              )}
            </li>
          );
        })}
      </ul>
      {out && cards.length > 0 && props.onHide && (
        <Button
          kind="bare"
          className="pile-hide pop-in"
          aria-label="Hide the cards"
          style={
            desk &&
            room && {
              top: (desk.cards[0]?.y ?? 0) - 38,
              right: room.w - desk.beside.x - desk.beside.w - 4,
            }
          }
          {...kept}
          onClick={props.onHide}
        >
          Hide
        </Button>
      )}
    </Beside>
  );
}

/** How high the card that is open has to be, for all that it says to stand over its buttons. */
function useTall(list: RefObject<HTMLElement | null>): number {
  const [tall, setTall] = useState(0);
  useLayoutEffect(() => {
    const part = (name: string) => list.current?.querySelector<HTMLElement>(`.postcard ${name}`);
    const [line, acts] = [part(".postcard-line"), part(".postcard-acts")];
    if (!line || !acts) return setTall(0);
    // The room between the two, and the card's own foot.
    const read = () => setTall(line.offsetTop + line.offsetHeight + acts.offsetHeight + 29);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(line);
    return () => watch.disconnect();
  });
  return tall;
}

/** What moves, with a line about it under it. */
const LiveCard = ({ card, high }: { card: PileCard; high?: number }) => (
  <article className="post pile-live" data-open="true" data-raised aria-label={card.title}>
    <div className="pile-picture" style={{ height: high }}>
      {card.live}
    </div>
    <div className="pile-says">
      <div>
        <h3 aria-level={2} className="cut">
          {card.title}
        </h3>
        <p>
          <Ring size={11} />
          <span className="cut">{card.line}</span>
        </p>
      </div>
      <div className="postcard-acts">{card.acts}</div>
    </div>
  </article>
);
