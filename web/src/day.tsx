// The person's own profile as Settings changes it, and their day: a band of 24 hours with the hours they
// work and the quiet ones, whose ends are moved by hand, by keys, or picked from a list. Nothing here has a
// Save button: letting go, leaving a field and picking each save.
import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { schedulesChanged } from "./data/schedules.ts";
import { type Profile, saveProfile, timeIn } from "./data/settings.ts";
import { Menu, Select } from "./menu.tsx";
import { Button, Icon, inView, Notice, useSave } from "./ui.tsx";

type Edge = "workStart" | "workEnd" | "quietStart" | "quietEnd";
type Hours = "work" | "quiet";

/** Its name, the other end of its hours, and where it starts once the person sets them. */
const edges: Record<Edge, { label: string; other: Edge; first: string }> = {
  quietStart: { label: "Quiet starts", other: "quietEnd", first: "22:00" },
  quietEnd: { label: "Quiet ends", other: "quietStart", first: "08:00" },
  workStart: { label: "Work starts", other: "workEnd", first: "10:00" },
  workEnd: { label: "Work ends", other: "workStart", first: "19:00" },
};
const endsOf: Record<Hours, readonly [Edge, Edge]> = {
  work: ["workStart", "workEnd"],
  quiet: ["quietStart", "quietEnd"],
};

const hourOf = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours + minutes / 60;
};
/** To the nearest half hour, round the clock: 24 is 0, and -0.5 is 23:30. */
const timeOf = (hour: number) => {
  const halves = ((Math.round(hour * 2) % 48) + 48) % 48;
  return `${String(halves >> 1).padStart(2, "0")}:${halves % 2 ? "30" : "00"}`;
};
/** The half hour after this time or before it. The agent can set 09:10, which a step rounds off. */
const step = (time: string, by: 1 | -1) =>
  timeOf((by > 0 ? Math.floor(hourOf(time) * 2) + 1 : Math.ceil(hourOf(time) * 2) - 1) / 2);

/** Every half hour, from two before the one that is set, which is among them whatever it is. */
const timesFrom = (time: string) => {
  const from = Math.floor(hourOf(time) * 2) / 2;
  const all = Array.from({ length: 48 }, (_, n) => timeOf(from - 2 + n / 2));
  return all.includes(time) ? all : all.toSpliced(5, 0, time);
};

/** The hours from one time on to the next: two pieces when they run past midnight, the longer one named. */
export function pieces(start: string, end: string): { from: number; to: number; named: boolean }[] {
  const [from, to] = [hourOf(start), hourOf(end)];
  if (from < to) return [{ from, to, named: true }];
  const evening = { from, to: 24, named: 24 - from > to };
  return to ? [evening, { from: 0, to, named: !evening.named }] : [evening];
}
/** "10 h", "9.5 h" */
const long = (start: string, end: string) =>
  `${Number(((hourOf(end) - hourOf(start) + 24) % 24).toFixed(1))} h`;

// Browsers still list these cities under names since changed.
const renamed: Record<string, string> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Godthab": "America/Nuuk",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};
const today = (zone: string) => renamed[zone] ?? zone;
/** "Kolkata" for Asia/Kolkata, or for the older Asia/Calcutta. */
export const cityOf = (zone: string) => today(zone).split("/").at(-1)?.replaceAll("_", " ") ?? "";

/** The cities that the drawing lists first; every other one is found by its name. */
const usual = [
  ...["Kolkata", "Dubai", "London", "New York", "Singapore"],
  ...["Berlin", "Lisbon", "Nairobi", "Sydney", "Tokyo"],
];
const rank = (zone: string) => {
  const at = usual.indexOf(cityOf(zone));
  return at < 0 ? usual.length : at;
};

/** Every time zone by its city, the person's own first, or this browser's until they pick one. */
export function zones(picked: string) {
  const first = picked || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const rest = Intl.supportedValuesOf("timeZone")
    .filter((zone) => cityOf(zone) !== cityOf(first))
    .sort((a, b) => rank(a) - rank(b) || cityOf(a).localeCompare(cityOf(b)));
  return [first, ...rest].map((zone) => ({
    id: today(zone),
    name: cityOf(zone),
    // Read as its row is drawn, so it is right whenever the list opens and costs nothing before.
    get more() {
      return timeIn(zone);
    },
  }));
}

type Heard = {
  onSaved(saved: Profile): void;
  /** Settings closed, and what was set last did not save. */
  onLost(lost: Profile): void;
};

/** Saves what was set, one save at a time and the newest last, so a slow one never undoes a later. */
function useKeep(profile: Profile | undefined, { onSaved, onLost }: Heard) {
  const [failed, save] = useSave();
  const wanted = useRef(profile);
  const saved = useRef(profile);
  // What the hub has, once it has said so.
  if (!saved.current) [wanted.current, saved.current] = [profile, profile];
  const saving = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const keep = (next: Profile) => {
    if (JSON.stringify(next) !== JSON.stringify(wanted.current)) wanted.current = next;
    if (saving.current || wanted.current === saved.current) return;
    saving.current = true;
    void save(async () => {
      while (wanted.current !== saved.current) {
        const sent = wanted.current;
        if (!sent) return;
        try {
          await saveProfile(sent);
          // What comes by itself does not in their quiet hours.
          schedulesChanged();
          saved.current = sent;
          onSaved(sent);
        } catch (error) {
          // Something newer was set meanwhile: that one gets its own try.
          if (sent !== wanted.current) continue;
          // Settings has closed: nothing here is left to say so.
          if (gone.current) onLost(sent);
          throw error;
        }
      }
    }).finally(() => {
      saving.current = false;
    });
  };
  return [failed, keep] as const;
}

/** What the person set, saved or not, and how to set more. */
export type Edits = {
  /** Unset until the hub has said what there is. */
  shown?: Profile;
  failed: boolean;
  /** Draws it; `settle` saves all that was shown. */
  show(change: Partial<Profile>): void;
  settle(): void;
};

/** `profile` is where it starts; from then on it is what the person set. */
export function useProfile(profile: Profile | undefined, heard: Heard): Edits {
  const [shown, setShown] = useState(profile);
  // The same, but never a draw behind: a drag can move and end between two draws.
  const latest = useRef(profile);
  if (!shown && profile) {
    latest.current = profile;
    setShown(profile);
  }
  const [failed, keep] = useKeep(profile, heard);
  const show = (change: Partial<Profile>) => {
    if (!latest.current) return;
    latest.current = { ...latest.current, ...change };
    setShown(latest.current);
  };
  const settle = () => {
    const { current: now } = latest;
    if (!now) return;
    const title = now.title !== undefined && { title: now.title.trim() };
    keep({ ...now, name: now.name.trim(), ...title });
  };
  // Settings closed with the name still being typed: it is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on the way out; it reads only refs.
  useEffect(() => settle, []);
  return { shown, failed, show, settle };
}

/** Says when the last of it did not save. What was set stays, and goes again. */
export const NotKept = ({ edits }: { edits: Edits }) =>
  edits.failed && (
    <div className="set-failed">
      <Notice role="alert" ref={inView} loud={{ label: "Try again", onPick: edits.settle }}>
        Could not save.
      </Notice>
    </div>
  );

type Filled = Edits & { shown: Profile };
const isSet = ({ shown }: Filled, edge: Edge) =>
  shown[edge] !== "" && shown[edges[edge].other] !== "";
/** Its hours, from nothing set to a day to change. */
const begin = ({ shown, show }: Filled, edge: Edge) => {
  const { other, first } = edges[edge];
  show({ [edge]: shown[edge] || first, [other]: shown[other] || edges[other].first });
};
const clear = ({ show, settle }: Filled, edge: Edge) => {
  show({ [edge]: "", [edges[edge].other]: "" });
  settle();
};

/** The 24 hours. Their end is dragged, or moved half an hour by an arrow key; Delete takes them off. */
export function DayBand({ edits }: { edits: Filled }) {
  const { shown, show, settle } = edits;
  const band = useRef<HTMLDivElement>(null);
  const move = (edge: Edge, time: string) => {
    // Never onto the other end: that would leave no hours.
    if (time !== shown[edges[edge].other]) show({ [edge]: time });
  };
  const onKeyDown = (of: Hours, edge: Edge, event: KeyboardEvent) => {
    if (event.key === "Backspace" || event.key === "Delete") {
      flushSync(() => clear(edits, edge));
      // The end is gone with its hours, so the keyboard's place moves to the button that sets them.
      document.querySelector<HTMLElement>(`[data-hours="${of}"]`)?.focus();
      return;
    }
    const by = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as const)[event.key];
    if (!by) return;
    event.preventDefault();
    const next = step(shown[edge], by);
    // Past the other end, never onto it.
    show({ [edge]: next === shown[edges[edge].other] ? step(next, by) : next });
  };
  const onDrag = (edge: Edge, event: PointerEvent<HTMLElement>) => {
    const at = band.current?.getBoundingClientRect();
    if (at && event.currentTarget.hasPointerCapture(event.pointerId))
      move(edge, timeOf(((event.clientX - at.left) / at.width) * 24));
  };
  const all = (["work", "quiet"] as const).filter((of) => isSet(edits, endsOf[of][0]));
  return (
    <div className="hours">
      <div className="hours-band" ref={band}>
        {all.flatMap((of) => {
          const [start, end] = endsOf[of].map((edge) => shown[edge]);
          return pieces(start, end).map(({ from, to, named }) => (
            <span
              key={`${of} ${from ? "from" : "until"}`}
              className="hours-piece"
              data-of={of}
              style={{ left: `${(from / 24) * 100}%`, width: `${((to - from) / 24) * 100}%` }}
              aria-hidden="true"
            >
              {named && (
                <span className="hours-says">
                  {of === "quiet" && <Icon name="moon" />}
                  <span className="cut">
                    {of === "work" ? "Work" : "Quiet"}, {long(start, end)}
                  </span>
                </span>
              )}
            </span>
          ));
        })}
        {all.flatMap((of) =>
          endsOf[of].map((edge, isEnd) => {
            const hour = hourOf(shown[edge]);
            return (
              <button
                key={edge}
                type="button"
                role="slider"
                className="hours-end"
                aria-label={edges[edge].label}
                aria-valuemin={0}
                aria-valuemax={24}
                aria-valuenow={hour}
                aria-valuetext={shown[edge]}
                // What ends at midnight ends with the day.
                style={{ left: `${((isEnd && !hour ? 24 : hour) / 24) * 100}%` }}
                onKeyDown={(event) => onKeyDown(of, edge, event)}
                onKeyUp={settle}
                onBlur={settle}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  // Safari gives a pressed button no focus.
                  event.currentTarget.focus();
                }}
                onPointerMove={(event) => onDrag(edge, event)}
                onPointerUp={settle}
                onPointerCancel={settle}
              />
            );
          }),
        )}
      </div>
      <div className="hours-ticks" aria-hidden="true">
        {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((hour) => (
          <span key={hour} style={{ left: `${(hour / 24) * 100}%` }}>
            {String(hour).padStart(2, "0")}
          </span>
        ))}
      </div>
    </div>
  );
}

/** From when until when, each picked from a list, which can take them off too. */
export function HoursPick(props: {
  edits: Filled;
  of: Hours;
  /** Between the two: "to", or "and". */
  word?: string;
  side?: "top" | "bottom";
}) {
  const { edits, of, word = "to", side = "bottom" } = props;
  const { shown, show, settle } = edits;
  const ends = endsOf[of];
  if (!isSet(edits, ends[0]))
    return (
      <Button
        kind="quiet"
        size={32}
        data-hours={of}
        onClick={() => {
          begin(edits, ends[0]);
          settle();
        }}
      >
        Set hours
      </Button>
    );
  return ends.map((edge, isEnd) => {
    const { label, other } = edges[edge];
    const time = shown[edge];
    return (
      <span className="hours-pick" key={edge}>
        {isEnd > 0 && <span className="hours-word">{word}</span>}
        <Menu
          label={label}
          width={118}
          side={side}
          list
          trigger={
            <button type="button" className="pick" aria-label={`${label}: ${time}`}>
              <span className="cut">{time}</span>
              <Icon name="up-down" size={12} />
            </button>
          }
          items={[
            ...timesFrom(time)
              .filter((one) => one !== shown[other])
              .map((one) => ({
                ...{ id: one, name: one, picked: one === time },
                onPick: () => {
                  show({ [edge]: one });
                  settle();
                },
              })),
            {
              ...{ id: "none", name: "No hours", ruleAbove: true },
              onPick: () => clear(edits, edge),
            },
          ]}
        />
      </span>
    );
  });
}

/** Where they are, by its city. */
export function ZonePick({ edits }: { edits: Filled }) {
  const { shown, show, settle } = edits;
  const cities = useMemo(() => zones(shown.timeZone), [shown.timeZone]);
  return (
    <Select
      label="Time zone"
      value={today(shown.timeZone)}
      options={cities}
      none="Not set"
      find
      side="top"
      onPick={(timeZone) => {
        show({ timeZone });
        settle();
      }}
    />
  );
}
