// The cards on the right of a page about somebody: one of them is open, and the others are a line each. They
// wait there unseen, a little further to the right, until the person asks for them.
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { Beside, placed, useFocusKept, usePlan } from "./panel.tsx";
import { Postcard, PostRow } from "./parts/cards.tsx";
import { Ring } from "./parts/controls.tsx";
import { Paper } from "./parts/stamp.tsx";
import { Button } from "./ui.tsx";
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
  /** The buttons. */
  acts?: ReactNode;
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
  /** Which of them is open. */
  at: number;
  onAt(at: number): void;
  onHide(): void;
}) {
  const { cards, out } = props;
  const { desk, room } = usePlan() ?? {};
  const { x: left = 0, y: top = 0 } = desk?.beside ?? {};
  const at = Math.min(props.at, cards.length - 1);
  const isLive = !!cards[at]?.live && at === 0;
  // Put away, they leave the keyboard on the words that bring them back.
  const kept = useFocusKept(toWords);
  return (
    <Beside
      label={props.label}
      beside={out && cards.length > 0 && "cards"}
      cards={cards.length}
      open={at}
      live={isLive}
      faces
    >
      <ul
        className="pile"
        data-out={out || undefined}
        data-long={desk?.long || undefined}
        inert={!out}
        style={desk && placed(desk.beside)}
        {...kept}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) props.onHide();
        }}
      >
        {cards.map((card, i) => {
          const { x = 0, y = 0, w, h } = desk?.cards[i] ?? {};
          return (
            <li
              key={card.id}
              className="pile-card"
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
                onClick={() => props.onAt(i)}
              />
              {i !== at ? (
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
              ) : card.live && i === 0 ? (
                <LiveCard card={card} high={h && h - 115} />
              ) : (
                <Postcard
                  open={!!card.open}
                  from={card.from}
                  title={card.title}
                  line={card.line}
                  stamp={card.large}
                >
                  {card.acts}
                </Postcard>
              )}
            </li>
          );
        })}
      </ul>
      {out && cards.length > 0 && (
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

/** What moves, with a line about it under it. */
const LiveCard = ({ card, high }: { card: PileCard; high?: number }) => (
  <article className="post pile-live" data-open="true" data-raised aria-label={card.title}>
    <div className="pile-picture" style={{ height: high }}>
      {card.live}
    </div>
    <div className="pile-says">
      <div>
        <h3 className="cut">{card.title}</h3>
        <p>
          <Ring size={11} />
          <span className="cut">{card.line}</span>
        </p>
      </div>
      <div className="postcard-acts">{card.acts}</div>
    </div>
  </article>
);
