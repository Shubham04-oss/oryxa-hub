// Reminders and routines: what comes by itself, by the day it comes next. Each is a slip of paper with a
// dashed edge, as it has not happened yet; pressed, it opens to be changed where it stands.
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AgentView, useAgents } from "./agents.tsx";
import { useSession } from "./auth.tsx";
import { HubError } from "./data/auth.ts";
import {
  addSchedule,
  changeSchedule,
  DAYS,
  datesFrom,
  dayAfter,
  dayOf,
  type Every,
  listSchedules,
  onSchedulesChange,
  type Rule,
  removeSchedule,
  ruleOf,
  type ScheduleKind,
  schedulesChanged,
  soonest,
  type Timed,
  type Times as TimesNow,
  whenOf,
} from "./data/schedules.ts";
import { dateIn, loadSettings, type Profile, saveProfile, timeIn } from "./data/settings.ts";
import { keptSeat } from "./data/this-mac.ts";
import { cityOf } from "./day.tsx";
import { Select } from "./menu.tsx";
import { catchFocus, ToolSheet } from "./panel.tsx";
import { drawingFor } from "./parts/about.ts";
import { FoldedNote, Post, SmallPostcard } from "./parts/cards.tsx";
import { TabSet } from "./parts/controls.tsx";
import { say, sayUndo } from "./parts/toast.tsx";
import {
  Button,
  IconButton,
  type Load,
  Loaded,
  NotAvailable,
  Notice,
  Switch,
  Wrong,
} from "./ui.tsx";
import { useUnsent } from "./unsent.ts";

type Read = { load: Load<TimesNow>; retry(): void; show(): () => void };
const TimesContext = createContext<Read | undefined>(undefined);

/**
 * What comes by itself, once for the whole window. It is read while some part shows it: at once, by the
 * minute, as they come back to the window, and at each change. What is known stays for the next that does.
 */
export function TimesProvider({ children }: { children: ReactNode }) {
  const [load, setLoad] = useState<Load<TimesNow>>({ state: "loading" });
  const [shown, setShown] = useState(0);
  const isShown = shown > 0;
  const asked = useRef(0);
  const read = useCallback(() => {
    asked.current += 1;
    const mine = asked.current;
    const put = (next: Load<TimesNow>) =>
      // Only the last one asked for, and a failure takes nothing away.
      mine === asked.current &&
      setLoad((was) => (next.state === "ready" || was.state !== "ready" ? next : was));
    listSchedules().then(
      (data) => put({ state: "ready", data }),
      (error) => put({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
  }, []);
  useEffect(() => {
    if (!isShown) return;
    read();
    const again = () => void (document.hidden || read());
    const stop = onSchedulesChange(read);
    const tick = setInterval(again, 60_000);
    addEventListener("focus", again);
    return () => {
      stop();
      clearInterval(tick);
      removeEventListener("focus", again);
    };
  }, [isShown, read]);
  const show = useCallback(() => {
    setShown((n) => n + 1);
    return () => setShown((n) => n - 1);
  }, []);
  const value = useMemo<Read>(() => {
    const retry = () => {
      setLoad({ state: "loading" });
      read();
    };
    return { load, retry, show };
  }, [load, read, show]);
  return <TimesContext value={value}>{children}</TimesContext>;
}

/** `shows`: it stands on the page now. Without, it is what is known. */
export function useSchedules(shows = true): [Load<TimesNow>, () => void] {
  const times = useContext(TimesContext);
  if (!times) throw new Error("useSchedules outside TimesProvider");
  const { load, retry, show } = times;
  useEffect(() => (shows ? show() : undefined), [shows, show]);
  return [load, retry];
}

type Kind = "reminder" | "task";
/** The brief stands among the routines. */
const tabOf = (kind: ScheduleKind): Kind => (kind === "reminder" ? kind : "task");
export const nameOf = ({ kind, text }: Pick<Timed, "kind" | "text">) =>
  kind === "brief" ? "Morning brief" : text;

/** The one that shows, for as long as the app is open. */
let shown: Kind = "reminder";
/** For who opens the tool to show this one. */
export const showFirst = ({ kind }: Timed): void => {
  shown = tabOf(kind);
};

/** The paper that stands for one, with the drawing that fits its words. */
export function PaperOf(props: { kind: ScheduleKind; text: string; agent: AgentView | undefined }) {
  const { kind, text, agent } = props;
  if (kind === "reminder" || !agent) return <FoldedNote drawing={drawingFor(text, "bell")} />;
  return (
    <SmallPostcard drawing={kind === "brief" ? "sun" : drawingFor(text, "spark")} agent={agent} />
  );
}

/** Whose one is: a removed agent's goes to the main one. */
export function useWhose(): (one: Pick<Timed, "agent">) => AgentView | undefined {
  const { all } = useAgents();
  return ({ agent }) => all?.find(({ id }) => id === agent) ?? all?.find(({ main }) => main);
}

/** Nothing comes of a routine while its agent is off. A reminder comes all the same. */
export const isIdle = ({ kind }: Timed, agent: AgentView | undefined): boolean =>
  kind !== "reminder" && !!agent?.off;

/** Why one that is on does not come, in a few words; "" for one that does. */
const notComing = (one: Timed, agent: AgentView | undefined): string =>
  isIdle(one, agent)
    ? `${agent?.name} is off`
    : one.skipped === "quiet"
      ? "in your quiet hours"
      : "";

export const isHourly = (one: Timed) => ruleOf(one, "").every === "hour";
const isDue = ({ on, next }: Timed) => on && Date.parse(next ?? "") < Date.now();
/** Only what an agent does waits for the Mac. The hub says a reminder itself. */
const dueWords = ({ kind }: Timed) =>
  kind === "reminder" ? "Due now" : "Due, and waits for your Mac";
/** "Every Sunday at 10:00" */
export const whenWords = (one: Timed): string =>
  isDue(one) ? dueWords(one) : `${one.days}${isHourly(one) ? "" : ` at ${one.time}`}`;

export function Times() {
  const [load, retry] = useSchedules();
  return (
    <ToolSheet title="Reminders and routines">
      <div className="times">
        <Loaded load={load} retry={retry}>
          {(times) => <Slips {...times} />}
        </Loaded>
      </div>
    </ToolSheet>
  );
}

const TABS = [
  { id: "reminder", name: "Reminders", drawing: "bell" },
  { id: "task", name: "Routines", drawing: "loop" },
] as const;

function Slips({ clock, timeZone, schedules }: TimesNow) {
  const [tab, setTab] = useState(shown);
  const person = useSession().person?.id ?? "";
  /** The one that is being changed, or a new one: still open when the tool was closed with it. */
  const [{ open }, put] = useUnsent<{ open?: string }>(`${person} times ${tab}`, () => ({}));
  const setOpen = (open?: string) => put({ open });
  const { all, open: here } = useAgents();
  const whose = useWhose();
  const add = useRef<HTMLButtonElement>(null);
  /** Moves to another day as it is switched, and keeps the keyboard. */
  const turned = useRef<string>(undefined);
  const [quiet, setQuiet] = useState<Quiet>();
  useEffect(() => {
    let live = true;
    // Without them the hub says it when it refuses.
    loadSettings().then(
      ({ profile }) => live && setQuiet(profile),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const chief = all?.find(({ main }) => main);
  const today = dateIn(timeZone, Date.now());
  const mine = schedules.filter(({ kind }) => tabOf(kind) === tab);
  // Those that are off have no next time, and stand by the hour that they came at.
  const inOrder = [
    ...soonest(mine),
    ...mine.filter(({ on, next }) => !on || !next).toSorted((a, b) => a.time.localeCompare(b.time)),
  ];
  const can = clock && !!timeZone;
  const on = schedules.filter((one) => one.on && one.kind !== "brief");
  const why = (kind: ScheduleKind): string => {
    if (kind === "task" && on.filter((one) => one.kind === "task").length >= 10)
      return "Ten routines are on already. Switch one off first.";
    return on.length >= 20 ? "Twenty are on already. Switch one off first." : "";
  };
  const close = () => {
    setOpen(undefined);
    // To what it was opened with: its own row is there again only once this is drawn.
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-slip="${open}"]`);
      catchFocus(row ?? add.current);
    });
  };
  const slip = (one: Timed | undefined, kind: ScheduleKind) => (
    <Slip
      key={one?.id ?? "new"}
      kind={kind}
      one={one}
      // A new one is for the agent that the person is with; one that is off would not do it.
      agent={whose(one ?? { agent: (!here.off && here.id) || "" })}
      crew={all?.filter((agent) => !agent.off || agent.id === one?.agent) ?? []}
      {...{ timeZone, today, quiet, onClose: close }}
      full={one ? "" : why(kind)}
      whyNot={(error) => whyNot(error, kind, why)}
    />
  );
  return (
    <TabSet
      label="What to show"
      tabs={TABS}
      value={tab}
      onPick={(next) => {
        shown = next;
        setTab(next);
        setOpen(undefined);
      }}
      beside={
        <IconButton
          ref={add}
          label={tab === "reminder" ? "Add a reminder" : "Add a routine"}
          icon="plus"
          kind="do"
          size={44}
          iconSize={18}
          pen={2.2}
          tip="bottom"
          disabled={!can || !all}
          onClick={() => setOpen("new")}
        />
      }
    >
      {!clock && (
        <div className="times-note">
          <Notice>
            Nothing comes yet. Reminders and routines come once the clock of your hub is switched
            on, and can be set and changed from then on.
          </Notice>
        </div>
      )}
      {clock && !timeZone && <NoZone />}
      {open === "new" && (
        <section aria-label="New">
          <h3 className="times-day">New</h3>
          <ul className="times-list">{slip(undefined, tab)}</ul>
        </section>
      )}
      {DAYS.map((day) => {
        const rows = inOrder.filter((one) => dayOf(one, today, timeZone) === day);
        if (!rows.length) return null;
        return (
          <section key={day} aria-label={day}>
            <h3 className="times-day">{day}</h3>
            <ul className="times-list">
              {rows.map((one) =>
                open === one.id ? (
                  slip(one, one.kind)
                ) : (
                  <Row
                    key={one.id}
                    one={one}
                    day={day}
                    agent={whose(one)}
                    can={can}
                    turned={turned}
                    whyNot={(error) => whyNot(error, one.kind, why)}
                    onOpen={() => setOpen(one.id)}
                  />
                ),
              )}
            </ul>
          </section>
        );
      })}
      {!mine.length && can && open !== "new" && (
        <p className="times-none">
          {tab === "reminder"
            ? `No reminders. Add one here, or tell ${chief?.name ?? "your agent"}: remind me at five to call Priya.`
            : "No routines. Add one here, or tell an agent: every Monday at nine, look at my calendar."}
        </p>
      )}
    </TabSet>
  );
}

/** Nothing comes at a time before it is known where they are. */
function NoZone() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const use = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    loadSettings()
      .then(({ profile }) => saveProfile({ ...profile, timeZone: zone }))
      .then(schedulesChanged, () => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <div className="times-note">
      <Notice loud={{ label: `Use ${cityOf(zone)}`, onPick: use }}>
        Which time zone are you in? Nothing can come at a time before that is known.
      </Notice>
      {failed && <Wrong>Could not save. Try again.</Wrong>}
    </div>
  );
}

type Quiet = Pick<Profile, "quietStart" | "quietEnd">;
/** They may run past midnight. */
const isIn = (time: string, { quietStart: from, quietEnd: to }: Quiet) =>
  !!from && !!to && (from > to ? time >= from || time < to : time >= from && time < to);

/** Why the hub refused, in the person's words. */
function whyNot(error: unknown, kind: ScheduleKind, full: (kind: ScheduleKind) => string): string {
  const isReminder = kind === "reminder";
  const says: Record<string, string> = {
    no_time_zone: "Choose your time zone in Settings first.",
    in_the_past: "That time has passed.",
    invalid_schedule: "That can’t be set. Look at the words and the time again.",
    too_often: `That is too often. ${isReminder ? "A reminder comes at most once an hour." : "A routine runs at most 4 times a day."}`,
    in_quiet_hours: "That is in your quiet hours. No routine runs then.",
    too_many: full(kind) || "Too many are on already. Switch one off first.",
    clock_off: "The clock of your hub is switched off, so nothing can be changed.",
    agent_not_found: "That agent is gone. Pick another one.",
    schedule_not_found: "It is gone already.",
    schedule_unavailable: "That did not work. Try again.",
  };
  const code = error instanceof HubError && Object.hasOwn(says, error.code) && error.code;
  return code ? says[code] : "Could not save. Try again.";
}

/** The days it comes on, unless the heading has said it, and why it would not come. */
function lineOf(one: Timed, day: (typeof DAYS)[number], agent: AgentView | undefined): string {
  if (isDue(one)) return dueWords(one);
  const isSaid = !!one.at && (day === "Today" || day === "Tomorrow");
  const why = notComing(one, agent);
  // There is room for one of the two.
  const first = !why && one.kind === "brief" && one.text.trim();
  const words = [
    ...(isSaid ? [] : [one.days]),
    // A name in capitals keeps them.
    ...(first
      ? [`starts with ${first.replace(/^\p{Lu}(?!\p{Lu})/u, (l) => l.toLowerCase())}`]
      : []),
  ].join(", ");
  return [words, why].filter(Boolean).join(", but ");
}

function Row(props: {
  one: Timed;
  day: (typeof DAYS)[number];
  agent: AgentView | undefined;
  /** It can be changed. */
  can: boolean;
  turned: { current: string | undefined };
  whyNot(error: unknown): string;
  onOpen(): void;
}) {
  const { one, agent, can, turned } = props;
  /** As the person has just put the switch, until the list is there again. */
  const [want, setWant] = useState<boolean>();
  const [wrong, setWrong] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each new list.
  useEffect(() => setWant(undefined), [one]);
  const isOn = want ?? one.on;
  const name = nameOf(one);
  const line = lineOf(one, props.day, agent);
  const why = notComing(one, agent);
  const turn = (on: boolean) => {
    turned.current = one.id;
    setWant(on);
    setWrong("");
    changeSchedule(one.id, { on }).catch((error) => {
      setWant(undefined);
      setWrong(props.whyNot(error));
    });
  };
  return (
    <Post as="li" open className="slip">
      <div className="slip-row">
        <button
          type="button"
          className="slip-open"
          data-slip={one.id}
          data-idle={isOn ? why && "why" : "off"}
          aria-label={`${name}, ${one.kind === "reminder" || !agent ? "" : `${agent.name}, `}${whenWords(one)}${why && `, but ${why}`}. Change it`}
          aria-expanded={false}
          disabled={!can}
          onClick={props.onOpen}
        >
          <span className="slip-at">{isHourly(one) ? "Hourly" : one.time}</span>
          <PaperOf kind={one.kind} text={one.text} agent={agent} />
          <span className="slip-words">
            <span className="cut">{name}</span>
            {line && <span className="cut">{line}</span>}
          </span>
        </button>
        {/* One that comes once is removed, not switched off. Their agent may have done that all the same. */}
        {(one.cron || !one.on) && (
          <Switch
            label={`${name} is on`}
            on={isOn}
            disabled={!can}
            ref={turned.current === one.id ? catchFocus : undefined}
            onChange={turn}
          />
        )}
      </div>
      {wrong && (
        <div className="slip-wrong">
          <Wrong>{wrong}</Wrong>
        </div>
      )}
    </Post>
  );
}

const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Monday first. */
const IN_ORDER = [1, 2, 3, 4, 5, 6, 0];
const ends = new Intl.PluralRules("en", { type: "ordinal" });
const nth = (n: number) =>
  `${n}${{ one: "st", two: "nd", few: "rd", many: "", zero: "", other: "th" }[ends.select(n)]}`;

const EVERY: readonly { id: Every; name: string; for: readonly ScheduleKind[] }[] = [
  { id: "once", name: "Once", for: ["reminder", "task"] },
  { id: "hour", name: "Every hour", for: ["reminder"] },
  { id: "day", name: "Every day", for: ["reminder", "task", "brief"] },
  { id: "work", name: "Weekdays", for: ["reminder", "task", "brief"] },
  { id: "week", name: "Every week", for: ["reminder", "task", "brief"] },
  { id: "some", name: "Some days", for: ["reminder", "task", "brief"] },
  { id: "month", name: "Every month", for: ["reminder", "task"] },
];

type Written = { text: string; doer: string; rule: Rule };

/** The slip as it is written: what, who does it, and when. */
function Slip(props: {
  kind: ScheduleKind;
  /** Unset for a new one. */
  one?: Timed;
  agent: AgentView | undefined;
  /** Who can do a routine. */
  crew: readonly AgentView[];
  timeZone: string;
  /** The date where the person is. */
  today: string;
  quiet?: Quiet;
  /** Why there is no room for one more; "" while there is. */
  full: string;
  whyNot(error: unknown): string;
  onClose(): void;
}) {
  const { kind, one, crew, today, quiet, onClose } = props;
  const person = useSession().person?.id ?? "";
  const isReminder = kind === "reminder";
  const was = one && ruleOf(one, today);
  // By what it was as it was opened: one that somebody has changed since begins anew the next time.
  const [of] = useState(
    () =>
      `${person} ${JSON.stringify(one ? [one.id, one.text, one.agent, one.at, one.cron] : kind)}`,
  );
  const [{ text, doer, rule }, put, drop] = useUnsent<Written>(of, () => ({
    ...{ text: one?.text ?? "", doer: props.agent?.id ?? "" },
    rule: was ?? {
      ...{ every: isReminder ? "once" : "week", date: dayAfter(today, 1), days: [1], day: 1 },
      time: "09:00",
    },
  }));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
  const write = (some: Partial<Written>) => {
    setFailed("");
    put(some);
  };
  const edit = (change: Partial<Rule>) => write({ rule: { ...rule, ...change } });
  /** Sent, cancelled or removed: nothing of it is kept. Escape and a closed tool keep it. */
  const over = () => {
    drop();
    onClose();
  };
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const note = useId();

  const agent = crew.find(({ id }) => id === doer) ?? props.agent;
  const { every, days } = rule;
  const isTimed = every !== "hour" && every !== "own";
  const time = isTimed ? rule.time.trim().padStart(5, "0") : rule.time;
  const when = whenOf({ ...rule, time });
  const isRetimed = JSON.stringify(when) !== JSON.stringify(was && whenOf(was));
  const wrong = (() => {
    if (isTimed && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return "Write the time like 09:30.";
    if (every === "some" && !days.length) return "Pick a day of the week.";
    if (!isRetimed) return "";
    if (every === "once" && `${rule.date}T${time}` <= `${today}T${timeIn(props.timeZone)}`)
      return rule.date === today ? `${time} has passed today.` : "That day has passed.";
    if (!isReminder && isTimed && quiet && isIn(time, quiet))
      return `${time} is in your quiet hours, ${quiet.quietStart} to ${quiet.quietEnd}. No routine runs then.`;
    return props.full;
  })();
  const onCodex = keptSeat(person) === "codex";
  // The hub does not say on which of the two one runs that is there already.
  const plan = one ? "plan" : onCodex ? "Codex" : "Claude";
  const says = !isReminder
    ? agent?.off
      ? `${agent.name} is off now, and does it only once it is on again.`
      : `${agent?.name} does it on your own ${plan}, while this app is open. It does nothing that needs your yes, and tells you instead.`
    : isTimed && quiet && isIn(time, quiet)
      ? "It comes without a notification, as it is in your quiet hours."
      : "It only says these words to you.";
  const isReady = !wrong && !saving && (kind === "brief" || !!text.trim());

  const save = () => {
    if (!isReady) return;
    setSaving(true);
    setFailed("");
    const words = { text: text.trim(), ...(kind === "task" && doer && { agent: doer }) };
    const sent = one
      ? // A time that the page shows in round hours stays what it is, unless it was changed here.
        changeSchedule(one.id, { ...words, ...(isRetimed && when) })
      : when &&
        kind !== "brief" &&
        addSchedule({ kind, ...words, ...when }, !isReminder && onCodex);
    Promise.resolve(sent).then(over, (error) => {
      setSaving(false);
      setFailed(props.whyNot(error));
    });
  };
  const leave = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    // Nothing else closes with it.
    event.preventDefault();
    onClose();
  };
  const pick = (label: string, value: string, options: { id: string; name: string }[]) => ({
    ...{ label, value, options, align: "start" as const },
  });
  return (
    <Post as="li" open raised className="slip slip-form">
      <form
        aria-label={one ? nameOf(one) : isReminder ? "New reminder" : "New routine"}
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {kind === "brief" && <h4>Morning brief</h4>}
        <div className="slip-what">
          <PaperOf kind={kind} text={text} agent={agent} />
          <input
            ref={field}
            className="field"
            aria-label={kind === "brief" ? "What it looks at first" : "What"}
            placeholder={
              kind === "brief"
                ? "What should it look at first?"
                : isReminder
                  ? "Remind me to…"
                  : `What should ${agent?.name} do?`
            }
            maxLength={1000}
            autoComplete="off"
            spellCheck
            value={text}
            onChange={(event) => write({ text: event.target.value })}
            onKeyDown={leave}
          />
        </div>
        <div className="slip-when">
          {kind === "task" && crew.length > 1 && (
            <Select
              {...pick(
                "Who does it",
                doer,
                crew.map(({ id = "", name }) => ({ id, name })),
              )}
              width={160}
              onPick={(doer) => write({ doer })}
            />
          )}
          <Select
            {...pick("How often", every, [
              ...(was?.every === "own" && one ? [{ id: "own", name: one.days }] : []),
              ...EVERY.filter((one) => one.for.includes(kind)),
            ])}
            width={160}
            onPick={(id) => edit({ every: id as Every })}
          />
          {every === "once" && (
            <Select
              {...pick("Which day", rule.date, datesFrom(today, rule.date))}
              width={200}
              onPick={(date) => edit({ date })}
            />
          )}
          {every === "week" && (
            <Select
              {...pick(
                "Which day",
                `${days[0] ?? 1}`,
                IN_ORDER.map((day) => ({ id: `${day}`, name: WEEK[day] })),
              )}
              width={200}
              onPick={(day) => edit({ days: [Number(day)] })}
            />
          )}
          {every === "month" && (
            <Select
              {...pick(
                "Which day",
                `${rule.day}`,
                // Not every month has more.
                Array.from({ length: Math.max(28, rule.day) }, (_, i) => ({
                  id: `${i + 1}`,
                  name: `The ${nth(i + 1)}`,
                })),
              )}
              width={200}
              onPick={(day) => edit({ day: Number(day) })}
            />
          )}
          {every === "some" && (
            <fieldset className="slip-days" aria-label="Which days">
              {IN_ORDER.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-label={WEEK[day]}
                  aria-pressed={days.includes(day)}
                  onClick={() =>
                    edit({
                      days: days.includes(day) ? days.filter((d) => d !== day) : [...days, day],
                    })
                  }
                >
                  {WEEK[day].slice(0, 2)}
                </button>
              ))}
            </fieldset>
          )}
          {isTimed && (
            <input
              className="field slip-time"
              aria-label="At"
              aria-invalid={!!wrong || undefined}
              aria-describedby={note}
              placeholder="09:30"
              maxLength={5}
              autoComplete="off"
              value={rule.time}
              onChange={(event) => edit({ time: event.target.value })}
              onKeyDown={leave}
            />
          )}
        </div>
        <p
          id={note}
          className="slip-note"
          role="status"
          data-wrong={!!(failed || wrong) || undefined}
        >
          {failed || wrong || says}
        </p>
        <div className="slip-acts">
          {one && (
            <Button kind="danger-quiet" size={32} onClick={() => remove(one, over)}>
              Remove
            </Button>
          )}
          <span />
          <Button kind="quiet" size={32} onClick={over}>
            Cancel
          </Button>
          <Button type="submit" kind="do" size={32} waiting={!isReady}>
            {one ? "Save" : "Add"}
          </Button>
        </div>
      </form>
    </Post>
  );
}

const MOST_SAID = 60;
/** The hub can't bring one back, so it is told only once nobody can press Undo any more. */
function remove(one: Timed, onClose: () => void) {
  const all = nameOf(one);
  const name = all.length > MOST_SAID ? `${all.slice(0, MOST_SAID).trimEnd()}…` : all;
  let away = () => {};
  const held = removeSchedule(one.id, (going) => {
    away();
    going.catch(() => say(`Could not remove: ${name}. Try again.`));
  });
  away = sayUndo(`Removed: ${name}`, held.undo, () => void held.now().catch(() => {}));
  onClose();
}
