// Settings → You: the person's day as a dial, then their name, hours and time zone in words, as the
// design canvas draws it (Day). Nothing here has a Save button: letting go, leaving the name and
// picking a zone each save.
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Profile, saveProfile, timeIn } from "./data/settings.ts";
import { SearchMenu } from "./menu.tsx";
import { drop, Icon, inView, Mascot, Notice, useSave } from "./ui.tsx";

type Edge = "workStart" | "workEnd" | "quietStart" | "quietEnd";

/** Its name, the other end of its hours, and where it starts once the person sets them. */
const edges: Record<Edge, { label: string; other: Edge; first: string }> = {
  quietStart: { label: "Quiet starts", other: "quietEnd", first: "22:00" },
  quietEnd: { label: "Quiet ends", other: "quietStart", first: "08:00" },
  workStart: { label: "Work starts", other: "workEnd", first: "10:00" },
  workEnd: { label: "Work ends", other: "workStart", first: "19:00" },
};

// The dial: 0 at the top, the ring 150 from the centre at 170, 170.
const place = (hour: number, radius = 150) => {
  const angle = ((hour - 6) / 12) * Math.PI;
  return { x: 170 + radius * Math.cos(angle), y: 170 + radius * Math.sin(angle) };
};
const hourOf = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours + minutes / 60;
};
/** To the nearest half hour, round the clock: 24 is 0, and -0.5 is 23:30. */
const timeOf = (hour: number) => {
  const halves = (Math.round(hour * 2) + 48) % 48;
  return `${String(halves >> 1).padStart(2, "0")}:${halves % 2 ? "30" : "00"}`;
};
/** The half hour after this time or before it. The agent can set 09:10, which a step rounds off. */
const step = (time: string, by: 1 | -1) =>
  timeOf((by > 0 ? Math.floor(hourOf(time) * 2) + 1 : Math.ceil(hourOf(time) * 2) - 1) / 2);

/** The ring from one time on to the next, clockwise, past midnight if need be. */
export function arc(start: string, end: string): string {
  const [from, to] = [hourOf(start), hourOf(end)];
  const [a, b] = [place(from), place(to)];
  const long = (to - from + 24) % 24 > 12 ? 1 : 0;
  return `M${a.x.toFixed(2)} ${a.y.toFixed(2)} A150 150 0 ${long} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

const ticks = Array.from({ length: 24 }, (_, hour) => ({ hour, ...place(hour, 124) }));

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

/** The cities the design canvas lists first; every other one is found by its name. */
const usual = ["Kolkata", "Dubai", "London", "New York", "Singapore"];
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

/** Saves what was set, one save at a time and the newest last, so a slow one never undoes a later. */
function useKeep(
  profile: Profile,
  onSaved: (saved: Profile) => void,
  onLost: (lost: Profile) => void,
) {
  const [failed, save] = useSave();
  const wanted = useRef(profile);
  const saved = useRef(profile);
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
        try {
          await saveProfile(sent);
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

/** `profile` is where it starts; from then on it shows what the person set, saved or not. */
export function Day(props: {
  profile: Profile;
  onSaved: (saved: Profile) => void;
  /** Settings closed, and what was set last did not save. */
  onLost: (lost: Profile) => void;
}) {
  const [shown, setShown] = useState(props.profile);
  // The same, but never a draw behind: a drag can move and end between two draws.
  const latest = useRef(props.profile);
  const [picked, setPicked] = useState<Edge>();
  const [now, setNow] = useState(() => Date.now());
  const [failed, keep] = useKeep(props.profile, props.onSaved, props.onLost);
  const id = useId();
  const cities = useMemo(() => zones(shown.timeZone), [shown.timeZone]);

  const show = (change: Partial<Profile>) => {
    latest.current = { ...latest.current, ...change };
    setShown(latest.current);
  };
  const settle = () =>
    keep({
      ...latest.current,
      name: latest.current.name.trim(),
      ...(latest.current.title !== undefined ? { title: latest.current.title.trim() } : {}),
    });
  const isSet = (edge: Edge) => shown[edge] !== "" && shown[edges[edge].other] !== "";
  /** Its hours, from nothing set to a day to change. */
  const begin = (edge: Edge) => {
    const { other, first } = edges[edge];
    show({ [edge]: shown[edge] || first, [other]: shown[other] || edges[other].first });
  };
  const clear = (edge: Edge) => {
    show({ [edge]: "", [edges[edge].other]: "" });
    // The handle goes with its hours, so the keyboard's place moves to the time in words.
    document.getElementById(`${id}-${edge}`)?.focus();
    settle();
  };
  const onKeyDown = (edge: Edge, event: KeyboardEvent) => {
    const by = ({ ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 } as const)[event.key];
    if (event.key === "Backspace" || event.key === "Delete") clear(edge);
    if (!by) return;
    event.preventDefault();
    if (!isSet(edge)) return begin(edge);
    const next = step(latest.current[edge], by);
    // Past the other end, never onto it: that would leave no hours.
    show({ [edge]: next === latest.current[edges[edge].other] ? step(next, by) : next });
  };
  const onDrag = (edge: Edge, event: PointerEvent<HTMLElement>) => {
    const dial = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!dial || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const x = event.clientX - dial.left - dial.width / 2;
    const y = event.clientY - dial.top - dial.height / 2;
    show({ [edge]: timeOf((Math.atan2(y, x) / Math.PI) * 12 + 6) });
  };
  const onLetGo = (edge: Edge) => {
    // Dragged onto each other, the two ends leave no hours: how a mouse takes them off again.
    if (latest.current[edge] === latest.current[edges[edge].other]) clear(edge);
    else settle();
  };

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  // Settings closed with the name still being typed: it is kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on the way out; it reads only refs.
  useEffect(() => settle, []);

  /** The handle on the dial and the time in words are one control, drawn twice. */
  const control = (edge: Edge) =>
    ({
      type: "button",
      role: "slider",
      "aria-label": edges[edge].label,
      "aria-valuemin": 0,
      "aria-valuemax": 24,
      "aria-valuenow": hourOf(shown[edge] || edges[edge].first),
      "aria-valuetext": shown[edge] || "Not set",
      "data-picked": picked === edge || undefined,
      onFocus: () => setPicked(edge),
      onBlur: () => {
        setPicked(undefined);
        settle();
      },
      onKeyDown: (event: KeyboardEvent) => onKeyDown(edge, event),
      onKeyUp: settle,
    }) as const;
  const handle = (edge: Edge) => {
    if (!isSet(edge)) return null;
    const { x, y } = place(hourOf(shown[edge]));
    return (
      <button
        key={edge}
        {...control(edge)}
        className={`day-handle ${edge.startsWith("work") ? "work" : "quiet"}`}
        style={{ left: x - 16, top: y - 16 }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          // Safari gives a pressed button no focus.
          event.currentTarget.focus();
        }}
        onPointerMove={(event) => onDrag(edge, event)}
        onPointerUp={() => onLetGo(edge)}
        onPointerCancel={() => onLetGo(edge)}
      />
    );
  };
  const time = (edge: Edge) => (
    <button
      {...control(edge)}
      id={`${id}-${edge}`}
      className="day-time"
      onClick={(event) => {
        event.currentTarget.focus();
        if (isSet(edge)) return;
        begin(edge);
        settle();
      }}
    >
      {shown[edge] || <span className="day-unset">--:--</span>}
    </button>
  );
  const clock = timeIn(shown.timeZone, now);
  const spot = place(hourOf(clock));
  const city = shown.timeZone && cityOf(shown.timeZone);
  return (
    <div className="day">
      <div className="settings-box day-face">
        <div className="day-dial">
          <svg width="340" height="340" viewBox="0 0 340 340" fill="none" aria-hidden="true">
            <circle className="day-ring" cx="170" cy="170" r="150" />
            {isSet("quietStart") && (
              <path className="day-ring quiet" d={arc(shown.quietStart, shown.quietEnd)} />
            )}
            {isSet("workStart") && (
              <path className="day-ring work" d={arc(shown.workStart, shown.workEnd)} />
            )}
            {ticks.map(({ hour, x, y }) => (
              <circle
                key={hour}
                cx={x}
                cy={y}
                r={hour % 6 ? 1.25 : 2}
                fill={hour % 6 ? "#4d4d4d" : "var(--ink-faint)"}
              />
            ))}
          </svg>
          {/* Where the canvas puts them, each centred on its tick. */}
          {(
            [
              [0, 158, 58],
              [6, 262, 162],
              [12, 158, 266],
              [18, 54, 162],
            ] as const
          ).map(([hour, left, top]) => (
            <span key={hour} className="day-hour" style={{ left, top }} aria-hidden="true">
              {hour}
            </span>
          ))}
          <Mascot character={0} state="Idle" size={124} className="day-mascot" />
          {(["quietStart", "quietEnd", "workStart", "workEnd"] as const).map(handle)}
          <img
            className="day-now"
            src={drop}
            alt={`Now, ${clock}`}
            width="28"
            height="28"
            style={{ left: spot.x - 14, top: spot.y - 14 }}
          />
        </div>
      </div>
      <div className="settings-box">
        <div className="settings-row">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            className="day-name"
            // The hub's own limit.
            maxLength={100}
            value={shown.name}
            onChange={(event) => show({ name: event.target.value })}
            onBlur={settle}
            onKeyDown={(event) => event.key === "Enter" && settle()}
          />
        </div>
        <div className="settings-row">
          <label htmlFor={`${id}-title`}>Role / Title</label>
          <input
            id={`${id}-title`}
            className="day-name"
            maxLength={100}
            placeholder="e.g. Product Design"
            value={shown.title ?? ""}
            onChange={(event) => show({ title: event.target.value })}
            onBlur={settle}
            onKeyDown={(event) => event.key === "Enter" && settle()}
          />
        </div>
        <div className="settings-row">
          <span className="day-word work">Work</span>
          <span className="day-times">
            {time("workStart")}to{time("workEnd")}
          </span>
        </div>
        <div className="settings-row">
          <span className="day-word quiet">Quiet</span>
          <span className="day-times">
            {time("quietStart")}to{time("quietEnd")}
          </span>
        </div>
        <div className="settings-row">
          <span className="day-word">Time zone</span>
          <SearchMenu
            label="Time zone"
            width={216}
            items={cities}
            value={today(shown.timeZone)}
            onPick={(timeZone) => {
              show({ timeZone });
              settle();
            }}
            trigger={
              <button
                type="button"
                className="day-zone"
                aria-label={`Time zone, ${city || "not set"}`}
              >
                {city || <span className="day-unset">Not set</span>}
                <Icon name="up-down" size={12} />
              </button>
            }
          />
        </div>
      </div>
      {failed && (
        <Notice role="alert" ref={inView} loud={{ label: "Try again", onPick: settle }}>
          Could not save.
        </Notice>
      )}
    </div>
  );
}
