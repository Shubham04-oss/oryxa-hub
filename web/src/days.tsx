// The days that a chat goes on for: a line where one begins, and at the end of the tabs the day that is read,
// with the way to another.
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { datesIn } from "./data/settings.ts";
import { Icon } from "./ui.tsx";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Kept: a long chat asks for the day of every message each time that it is drawn. */
const clocks = new Map<string | undefined, Intl.DateTimeFormat>();
function clockOf(zone?: string) {
  const known = clocks.get(zone);
  if (known) return known;
  const how = { dateStyle: "short" } as const;
  let made = new Intl.DateTimeFormat("sv-SE", how);
  try {
    made = new Intl.DateTimeFormat("sv-SE", { ...how, timeZone: zone });
  } catch {
    // One that this browser does not know: the computer's own.
  }
  clocks.set(zone, made);
  return made;
}

/** The day as "2026-12-31" on a clock of that zone. */
export const dayOf = (at: number, zone?: string): string => clockOf(zone).format(at);

/** 0 for what was today, 1 for yesterday. */
export const daysAgo = (at: number, zone?: string): number =>
  Math.round((Date.parse(dayOf(Date.now(), zone)) - Date.parse(dayOf(at, zone))) / DAY_MS);

/** "Today", "Yesterday", "Monday" of the last week, or "24 Dec". */
export function dayName(at: number, zone?: string): string {
  const ago = daysAgo(at, zone);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  if (ago < 0 || ago > 6) return datesIn(zone).day(at);
  return new Date(Date.parse(dayOf(at, zone))).toLocaleDateString("en-GB", {
    weekday: "long",
    timeZone: "UTC",
  });
}

/** A chat that goes on for days says the day alone, and any other when it began. */
export function DayLine(props: { at: number; zone?: string; time?: boolean }) {
  const { at, zone, time } = props;
  const name = dayName(at, zone);
  return (
    <p className="day-begins" data-day={dayOf(at, zone)} data-time={time || undefined}>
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
