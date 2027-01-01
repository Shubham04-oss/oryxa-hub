// Who answers the next message, from the message box and from the agent's page beside the chat: the person's
// own Claude or Codex, or our cloud. Of their own one it has the model, how long that thinks, where it works, and what is used of the plan.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  APPS,
  type App,
  answering,
  canPickWork,
  check,
  keptPicks,
  type Like,
  type Likes,
  type Look,
  type Looks,
  likedOf,
  type Model,
  nearestEnd,
  type Own,
  onPicked,
  type Picks,
  pickFor,
  picking,
  type Seat,
  signIn,
  type ThisMac,
  type Work,
} from "./data/this-mac.ts";
import { Popover } from "./menu.tsx";
import { AppLogo, lineOf, ownApps, useLooks, useOwn } from "./own-app.tsx";
import { isKeyboardBusy } from "./panel.tsx";
import { Segments, Tile } from "./parts/controls.tsx";
import { Button, Icon } from "./ui.tsx";

const seats = { claude: "Claude", codex: "Codex", cloud: "Our cloud" };
/** What an app calls it, as it is said here; any other is said as the app does. */
const efforts: Record<string, string> = { xhigh: "Extra high" };
export const effortName = (effort: string) =>
  efforts[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
/** What stands in for a model where an app has no word for the one it takes. */
const isUnnamed = (model: Model) => /^(auto|default)/i.test(model.name);

/** A menu of the message box opens over all of it, whichever of its buttons it is. */
export const wholeBox = (button: Element | null) => button?.closest(".composer") ?? button;
/** And gives the keyboard back to its words, unless a press took that to another field meanwhile. */
export const backToWords = (button: Element | null) => {
  if (isKeyboardBusy() && !document.activeElement?.closest(".popup")) return false;
  return button?.closest(".composer")?.querySelector("textarea") ?? null;
};

type SeatPickerProps = {
  mac: ThisMac;
  /** Who answers now, which is our cloud while it stands in. */
  seat: Seat;
  work: Work;
  likes: Likes;
  onPick(seat: Seat, work: Work): void;
  onLike(app: App, like: Like): void;
  /** Our cloud answers in the place of one that is used up, until this time. */
  onLend(until: string | undefined): void;
  /** It stands on the agent's own page, and says in its button how that one answers. */
  onPage?: boolean;
};

export function SeatPicker(props: SeatPickerProps) {
  const { mac, seat, work, likes, onPage } = props;
  const looks = useLooks(mac);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // One that is not on this Mac is only looked at, and picked once it is there: they pressed it.
  const [seen, setSeen] = useState<App>();
  const came = open && seen && looks[seen].status === "ready" ? seen : undefined;
  const { onPick } = props;
  useEffect(() => {
    if (!came) return;
    setSeen(undefined);
    onPick(came, work);
  }, [came, onPick, work]);
  const shown = seen ?? seat;
  const app = seat === "cloud" ? undefined : seat;
  const { models } = useOwn(mac, app, app && looks[app], false);
  const now = app && likedOf(models, likes[app]);
  const model = now?.now && !isUnnamed(now.now) ? now.now.name : undefined;
  const says = [
    seats[seat],
    model,
    now?.effort && `${effortName(now.effort)} effort`,
    app && canPickWork() && (work === "mac" ? "on this Mac" : "on the cloud computer"),
  ];
  const label = `Who answers: ${says.filter(Boolean).join(", ")}`;
  const name = model ?? seats[seat];
  const onMac = work === "mac";
  const how = now?.effort
    ? `${effortName(now.effort)} effort`
    : now?.now?.efforts.length && "Picks its effort";
  const line = how
    ? `${how}, ${onMac ? "this Mac" : "cloud"}`
    : `Works ${onMac ? "on this Mac" : "in the cloud"}`;
  return (
    <Popover
      label="Who answers"
      width={324}
      {...(onPage
        ? { side: "bottom" }
        : {
            ...{ side: "top", align: "end", anchor: () => wholeBox(button.current), offset: 14 },
            back: () => backToWords(button.current),
          })}
      open={open}
      onOpenChange={(on) => {
        setOpen(on);
        if (on) setSeen(undefined);
      }}
      trigger={
        onPage ? (
          <Tile
            icon={<AppLogo app={seat} size={18} />}
            name={name}
            line={seat === "cloud" ? "We pick the model" : line}
            aria-label={label}
          />
        ) : (
          <button type="button" ref={button} className="composer-seat" aria-label={label}>
            <AppLogo app={seat} size={16} />
            <span className="composer-seat-name cut">{name}</span>
          </button>
        )
      }
    >
      <Segments
        label="Who answers"
        kind="lift"
        value={shown}
        options={([...APPS, "cloud"] as const).map((id) => ({
          id,
          name: id === "cloud" ? "Cloud" : seats[id],
          icon: <AppLogo app={id} size={15} />,
        }))}
        onPick={(id) => {
          if (id !== "cloud" && looks[id].status === "not_installed") return setSeen(id);
          setSeen(undefined);
          props.onPick(id, work);
        }}
      />
      {shown === "cloud" ? (
        <p className="seat-says">
          It answers only when you pick it, and never takes over by itself.
        </p>
      ) : (
        <OwnSeat {...props} key={shown} app={shown} looks={looks} onDone={() => setOpen(false)} />
      )}
    </Popover>
  );
}

/** What is picked of who answers, for a page that is no chat, and the way to pick, which an open chat hears. */
export function useKeptPicks(person: string): [Picks, (next: Picks) => void] {
  const [now, setNow] = useState(() => keptPicks(person));
  useEffect(() => onPicked(person, setNow), [person]);
  return [now, (next) => pickFor(person, next)];
}

/** The same on a page where no chat is open that has a say in it, as Agents: what is picked is kept. */
export function KeptSeatPicker({ person }: { person: string }) {
  const [now, keep] = useKeptPicks(person);
  const mac = window.thisMac;
  if (!mac) return null;
  const { work, likes } = now;
  return (
    <SeatPicker
      {...{ mac, seat: answering(now), work, likes }}
      onPick={(seat, work) => keep(picking(now, seat, work))}
      onLike={(app, like) => keep({ ...now, likes: { ...likes, [app]: like } })}
      onLend={(until) => keep({ ...now, lent: { until } })}
    />
  );
}

/** One of their own: what can be picked of it, or why it can't answer and what helps. */
function OwnSeat(props: SeatPickerProps & { app: App; looks: Looks; onDone(): void }) {
  const { mac, app, looks, work, likes } = props;
  const look = looks[app];
  const own = useOwn(mac, app, look, true);
  // What comes while it is open finds its room kept, and what has none waits until it opens again: so nothing
  // moves that is about to be pressed.
  const [had] = useState(own);
  // A word that this page does not know yet is no reason against it.
  const why = ["ready", "checking"].includes(look.status) ? undefined : lineOf(app, look, true);
  if (why)
    return (
      <>
        <p className="seat-says">{why}</p>
        <WaysOut {...props} look={look} />
      </>
    );
  const like = likes[app];
  const models = had.models?.length ? had.models : own.models;
  const { now, effort } = likedOf(models, like);
  const isLate = !!mac.models && !had.models?.length;
  const picks = models && now && (
    <>
      <Models
        {...{ models, now, isLate }}
        onPick={(model) => props.onLike(app, { ...like, model })}
      />
      {now.efforts.length > 0 && (
        <Effort
          efforts={now.efforts}
          now={effort}
          onPick={(effort) => props.onLike(app, { ...like, effort })}
        />
      )}
    </>
  );
  return (
    <>
      {isLate ? <div className="seat-late">{picks || <NoModels asked={!!models} />}</div> : picks}
      {canPickWork() && (
        <div className="seat-part seat-work">
          <span>Works on</span>
          <Segments
            label="Works on"
            value={work}
            options={[
              { id: "cloud", name: "Cloud" },
              { id: "mac", name: "This Mac" },
            ]}
            onPick={(work) => props.onPick(app, work)}
          />
        </div>
      )}
      {mac.usage && (had.use === undefined || nearestEnd(had.use, now)) && (
        <Used own={own} model={now} onDone={props.onDone} />
      )}
    </>
  );
}

/** Its models are on their way, drawn as the list that is most likely to come, or it does not say them. */
function NoModels({ asked }: { asked: boolean }) {
  if (asked)
    return (
      <p className="seat-says">It does not say which models it has. It takes its usual one.</p>
    );
  return (
    <>
      <div className="seat-models">
        <p className="seat-model" role="status">
          Looking for its models
          <Icon name="spinner" size={15} />
        </p>
        {["48%", "36%", "42%"].map((width) => (
          <p key={width} className="seat-model" aria-hidden="true">
            <span className="seat-quiet" style={{ width }} />
          </p>
        ))}
      </div>
      <div className="seat-part" aria-hidden="true">
        <p className="seat-effort">Effort</p>
        <p className="seat-steps">
          <span className="seat-quiet" />
        </p>
      </div>
    </>
  );
}

function WaysOut(props: SeatPickerProps & { app: App; look: Look; looks: Looks; onDone(): void }) {
  const { mac, app, look, looks, work } = props;
  const again = (
    <Button kind="quiet" size={32} waiting={look.again} onClick={() => void check(mac, app, true)}>
      Check again
    </Button>
  );
  const others = APPS.filter((one) => one !== app && looks[one].status === "ready");
  const ways = {
    signing: <Icon name="spinner" size={20} />,
    signed_out: (
      <Button kind="do" size={32} onClick={() => void signIn(mac, app)}>
        Sign in
      </Button>
    ),
    not_installed: (
      <>
        <a className="btn do" data-size={32} href={ownApps[app].get}>
          {`Get ${ownApps[app].name}`}
        </a>
        {again}
      </>
    ),
    too_old: again,
    no_answer: again,
    limit: look.status === "limit" && (
      <>
        <Button
          kind="do"
          size={32}
          onClick={() => {
            props.onLend(look.until);
            props.onDone();
          }}
        >
          Go on in our cloud
        </Button>
        {others.map((one) => (
          <Button key={one} kind="quiet" size={32} onClick={() => props.onPick(one, work)}>
            {`Go on with ${ownApps[one].name}`}
          </Button>
        ))}
      </>
    ),
    ready: undefined,
    checking: undefined,
  };
  return <div className="seat-ways">{ways[look.status]}</div>;
}

/** How many of a long list stand there at once. An app gives its usual ones first. */
const FEW = 4;

function Models(props: {
  models: readonly Model[];
  now: Model;
  /** They came while the menu was open, which has room for so many rows, and "More" is one. */
  isLate: boolean;
  onPick(id: string): void;
}) {
  const { models, now, isLate } = props;
  const [all, setAll] = useState(false);
  const most = isLate ? FEW - 1 : FEW;
  // One more is no more than the row that would open it.
  const few = models.length > most + 1 && !all;
  const shown = few ? models.slice(0, most) : models;
  // The picked one is in sight, wherever it stands.
  const rows = shown.includes(now) ? shown : [...(isLate ? shown.slice(0, -1) : shown), now];
  return (
    <div className="seat-models" data-all={all || undefined}>
      <RadioGroup
        aria-label="Model"
        value={now.id}
        onValueChange={(id) => props.onPick(String(id))}
      >
        {rows.map(({ id, name }) => (
          <Radio.Root
            key={id}
            value={id}
            nativeButton
            render={<button type="button" />}
            className="seat-model"
          >
            <span className="cut">{name}</span>
            {id === now.id && <Icon name="check" size={15} pen={2.6} />}
          </Radio.Root>
        ))}
      </RadioGroup>
      {few && (
        <button type="button" className="seat-model" onClick={() => setAll(true)}>
          <span>More</span>
          <Icon name="chevron" size={13} />
        </button>
      )}
    </div>
  );
}

function Effort(props: {
  efforts: readonly string[];
  /** Unset, the app decides. */
  now?: string;
  onPick(effort: string | undefined): void;
}) {
  return (
    <div className="seat-part">
      <p className="seat-effort">
        <span>Effort</span>
        <span>{props.now ? effortName(props.now) : "It decides"}</span>
      </p>
      <EffortSteps {...props} />
    </div>
  );
}

/** How long it thinks: as it decides itself, or one of the app's own steps. */
export function EffortSteps({ efforts, now, onPick }: Parameters<typeof Effort>[0]) {
  const level = now ? efforts.indexOf(now) : -1;
  const radio = { nativeButton: true, render: <button type="button" /> };
  return (
    <RadioGroup
      aria-label="Effort"
      className="seat-steps"
      value={now ?? ""}
      onValueChange={(effort) => onPick(String(effort) || undefined)}
    >
      <Radio.Root {...radio} value="" className="seat-auto">
        Auto
      </Radio.Root>
      {efforts.map((effort, index) => (
        <Radio.Root
          {...radio}
          key={effort}
          value={effort}
          aria-label={effortName(effort)}
          data-on={index <= level || undefined}
          className="seat-step"
        />
      ))}
    </RadioGroup>
  );
}

/** What is used of the plan, by the part that ends first, and the way to all of it. */
function Used({ own, model, onDone }: { own: Own; model?: Model; onDone(): void }) {
  const navigate = useNavigate();
  const part = nearestEnd(own.use, model);
  if (!part)
    return (
      <p className="seat-used" aria-hidden="true">
        {own.use === undefined && <span className="seat-quiet" />}
      </p>
    );
  const used = Math.round(Math.max(0, Math.min(100, part.used)));
  const says = `${part.name} ${used}% used`;
  return (
    <button
      type="button"
      className="seat-used"
      aria-label={`${says}. Open Models and usage`}
      onClick={() => {
        onDone();
        void navigate({ to: "/settings", search: { tab: "models" } });
      }}
    >
      {/* The words say it: a bar of its own would be a control in a control. */}
      <span className="progress thin" aria-hidden="true">
        <span className="progress-done" style={{ width: `${used}%` }} />
      </span>
      <span>{says}</span>
    </button>
  );
}
