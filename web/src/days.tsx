// The days that a chat goes on for: a line where one begins.
import { datesIn, daysIn } from "./data/settings.ts";

/** A chat that goes on for days says the day alone, and any other when it began. */
export function DayLine(props: { at: number; zone?: string; time?: boolean }) {
  const { at, zone, time } = props;
  const name = daysIn(zone)(at);
  return (
    <p className="day-begins" data-time={time || undefined}>
      {time ? `${name}, ${datesIn(zone).time(at)}` : name}
    </p>
  );
}
