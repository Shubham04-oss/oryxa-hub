// The days that a chat goes on for: a line where one begins, and at the end of the tabs the day that is read,
// with the way to another.
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { dateIn, datesIn, daysIn } from "./data/settings.ts";
import { Icon } from "./ui.tsx";

/** A chat that goes on for days says the day alone, and any other when it began. */
export function DayLine(props: { at: number; zone?: string; time?: boolean }) {
  const { at, zone, time } = props;
  const name = daysIn(zone)(at);
  return (
    <p className="day-begins" data-day={dateIn(zone, at)} data-time={time || undefined}>
      {time ? `${name}, ${datesIn(zone).time(at)}` : name}
    </p>
  );
}

export type Day = {
  /** "2026-12-31" */
  id: string;
  name: string;
  /** What the person asked for first on it. */
  what: string;
};

/** The day that is read, which opens to the others that are here. */
export function DayPick(props: { days: readonly Day[]; now: string; onPick(id: string): void }) {
  const { days, now } = props;
  const name = days.find(({ id }) => id === now)?.name ?? "Today";
  return (
    <BaseMenu.Root modal={false}>
      <BaseMenu.Trigger
        render={
          <button
            type="button"
            className="btn frost day-pick"
            aria-label={`The day you read: ${name}`}
          >
            {name}
            <Icon name="chevron" size={12} pen={2.4} />
          </button>
        }
      />
      <BaseMenu.Portal>
        <BaseMenu.Positioner className="popup" side="bottom" align="end" sideOffset={8}>
          <BaseMenu.Popup className="menu days-menu" aria-label="Go to a day">
            {days.map(({ id, name, what }) => (
              <BaseMenu.Item
                key={id}
                className="menu-row"
                role="menuitemradio"
                aria-checked={id === now}
                label={name}
                onClick={() => props.onPick(id)}
              >
                <span className="days-words">
                  <span className="cut">{name}</span>
                  {what && <span className="cut">{what}</span>}
                </span>
                {id === now && <Icon name="check" size={14} pen={2.8} />}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}
