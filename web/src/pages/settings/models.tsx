// Settings → Models and usage: who answers, which is the same pick as in the message box, what is used of
// their own plan and of our cloud, and how the one that is picked works. An app that says less of itself
// has the less of it here.
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useEffect, useReducer, useState } from "react";
import {
  APPS,
  type App,
  answering,
  canPickWork,
  checkBoth,
  type Look,
  type Looks,
  learnOwn,
  likedOf,
  type Model,
  type Own,
  type PlanPart,
  picking,
  type Seat,
  type Spent,
  startsAgain,
  type ThisMac,
  usedUntil,
} from "../../data/this-mac.ts";
import { loadMyUsage } from "../../data/usage.ts";
import { Select } from "../../menu.tsx";
import { AppLogo, ownApps, useLooks, useOwn, WayOut } from "../../own-app.tsx";
import { Progress, Segments } from "../../parts/controls.tsx";
import { EffortSteps, effortName, useKeptPicks } from "../../seat.tsx";
import { Icon, type Load, NotSaved, useLoad, useSave } from "../../ui.tsx";
import { useWorkspace } from "./mac.tsx";
import { Block, Page, Row, useMark, Value } from "./parts.tsx";

const nameOf = (seat: Seat) => (seat === "cloud" ? "Our cloud" : ownApps[seat].name);

export function ModelsPage({ mac, person }: { mac: ThisMac; person: string }) {
  const looks = useLooks(mac);
  const [picks, keep] = useKeptPicks(person);
  const seat = answering(picks);
  // One that is not on this Mac is only looked at, and picked once it is there: they pressed it.
  const [seen, setSeen] = useState<App>();
  const came = seen && looks[seen].status === "ready" ? seen : undefined;
  useEffect(() => {
    if (!came) return;
    setSeen(undefined);
    keep(picking(picks, came, picks.work));
  });
  const shown = seen ?? seat;
  const app = shown === "cloud" ? undefined : shown;
  const look = app && looks[app];
  const own = useOwn(mac, app, look, true);
  // A plan can be used up since, and an app signed out: as this opens, and as they come back to the window.
  useEffect(() => checkBoth(mac, true), [mac]);
  useEffect(() => {
    const again = () => {
      checkBoth(mac, true);
      if (app) void learnOwn(mac, app, true);
    };
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [mac, app]);
  const [usage] = useLoad(loadMyUsage);
  const answers = !!look && ["ready", "limit", "checking"].includes(look.status);
  return (
    <Page
      drawing="scale"
      title="Models and usage"
      line="Who answers you in a new chat, and how much of it you have used."
    >
      <Block label="Who answers" bare>
        <RadioGroup
          className="set-tiles"
          aria-label="Who answers"
          value={shown}
          onValueChange={(id) => {
            const next = id as Seat;
            if (next !== "cloud" && looks[next].status === "not_installed") return setSeen(next);
            setSeen(undefined);
            keep(picking(picks, next, picks.work));
          }}
        >
          {([...APPS, "cloud"] as const).map((one) => (
            <Tile key={one} seat={one} picked={one === seat} look={looks} />
          ))}
        </RadioGroup>
      </Block>
      <Used app={app} own={answers ? own : undefined} usage={usage} />
      {!app ? (
        <Block
          head="Our cloud"
          foot="It answers only when you pick it, and never takes over by itself."
        >
          <Row name="Model">
            <Value>We pick it</Value>
          </Row>
          <Row name="Commands and files">
            <Value>Cloud computer</Value>
          </Row>
        </Block>
      ) : look && answers ? (
        <Block head={nameOf(app)} foot="Your logins stay with your own apps. We never read them.">
          <OwnRows {...{ mac, app, own, looks, picks, keep }} />
        </Block>
      ) : (
        look && (
          <Block head={nameOf(app)}>
            <CantAnswer {...{ mac, app, look }} />
          </Block>
        )
      )}
    </Page>
  );
}

function Tile({ seat, picked, look }: { seat: Seat; picked: boolean; look: Looks }) {
  const name = nameOf(seat);
  return (
    <Radio.Root
      value={seat}
      nativeButton
      render={<button type="button" />}
      className="set-tile"
      {...useMark(name)}
    >
      <span className="set-tile-top">
        <AppLogo app={seat} size={26} />
        {picked && <Icon name="check" size={18} pen={2.6} />}
      </span>
      <span className="set-tile-name">{name}</span>
      <span className="set-tile-line cut" role="status">
        {seat === "cloud" ? "When you pick it" : stands(look[seat])}
      </span>
    </Radio.Root>
  );
}

/** How it stands, in the few words that a tile has room for. */
function stands(look: Look): string {
  if (look.again) return "Checking";
  switch (look.status) {
    case "ready":
      return "Ready, on your own plan";
    case "not_installed":
      return "Not on this Mac";
    case "too_old":
      return "Too old";
    case "signed_out":
      return "You’re signed out";
    case "signing":
      return "Finish in your browser";
    case "no_answer":
      return "Could not check";
    case "checking":
      return "Checking";
    case "limit": {
      const until = usedUntil(look.until);
      return until ? `Used up until ${until}` : "Used up";
    }
  }
}

/** A part of their plan, or what our cloud has answered. Nothing stands here that nobody says. */
function Used({
  app,
  own,
  usage,
}: {
  app?: App;
  own?: Own;
  usage: Load<{ cloudReplies: number }>;
}) {
  // "A minute ago" is another word a minute later.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const tick = setInterval(redraw, 30_000);
    return () => clearInterval(tick);
  }, []);
  const { use } = own ?? {};
  const parts: (PlanPart & { name: string })[] = [
    ...(use?.session ? [{ ...use.session, name: "Session" }] : []),
    ...(use?.week ? [{ ...use.week, name: "Week" }] : []),
    ...(use?.models ?? []).map((one) => ({ ...one, name: `Week, ${one.name}` })),
  ];
  const replies = usage.state === "ready" ? usage.data.cloudReplies : undefined;
  // An older hub does not count them.
  const counts =
    usage.state !== "not-available" && (usage.state !== "ready" || replies !== undefined);
  // Until the app has said what it can answer with, nobody knows whether it says this.
  const isMute = app && own?.models && !parts.length;
  if (!parts.length && !counts) return null;
  return (
    <Block
      head="Used so far"
      bare
      foot={
        parts.length && use && app
          ? `From ${nameOf(app)} itself, ${ago(use.at)}.`
          : isMute && `${nameOf(app)} doesn’t say how much is used.`
      }
    >
      <UsedCard>
        {parts.map(({ name, used, until }) => {
          const share = Math.round(Math.max(0, Math.min(100, used)));
          const again = startsAgain(until, undefined, true);
          return (
            <div key={name} className="set-used">
              <p className="cut">{name}</p>
              <p className="set-used-much">{share}%</p>
              <Progress label={name} value={share} />
              <p>
                {share >= 100 && "Used up. "}
                {again && `Starts again ${again}`}
              </p>
            </div>
          );
        })}
        {counts && (
          <div className="set-used">
            <p className="cut">Our cloud</p>
            {usage.state === "unreachable" ? (
              <p>Cannot reach the hub.</p>
            ) : (
              <>
                {/* A place that is kept, so nothing moves as the number comes. */}
                <p className="set-used-much">{replies?.toLocaleString("en-GB") ?? "\u00a0"}</p>
                <p>{replies === 1 ? "reply" : "replies"} this month</p>
              </>
            )}
          </div>
        )}
      </UsedCard>
    </Block>
  );
}

const UsedCard = ({ children }: { children: React.ReactNode }) => (
  <div className="set-card set-useds" {...useMark("Used so far")}>
    {children}
  </div>
);

/** "a minute ago", of what an app said of itself. */
function ago(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  if (minutes === 1) return "a minute ago";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? "an hour ago" : `${hours} hours ago`;
}

type OwnProps = {
  mac: ThisMac;
  app: App;
  own: Own;
  looks: Looks;
  picks: ReturnType<typeof useKeptPicks>[0];
  keep: ReturnType<typeof useKeptPicks>[1];
};

/** How the one that is shown works. A Mac app that can't say one of these leaves it out. */
function OwnRows({ mac, app, own, looks, picks, keep }: OwnProps) {
  const [folder] = useWorkspace(mac);
  const { work, likes, spent } = picks;
  const like = likes[app];
  const { now, effort } = likedOf(own.models, like);
  const set = (change: typeof like) => keep({ ...picks, likes: { ...likes, [app]: change } });
  const others = APPS.filter((one) => one !== app && looks[one].status !== "not_installed");
  // One that is gone since, or this one itself, can't go on for it.
  const then: Spent = spent === "wait" || others.some((one) => one === spent) ? spent : "ask";
  return (
    <>
      {now && own.models && (
        <Row name="Model">
          <Select
            label="Model"
            width={180}
            side="top"
            value={now.id}
            options={own.models}
            find={own.models.length > 12}
            onPick={(model) => set({ ...like, model })}
          />
        </Row>
      )}
      {now && now.efforts.length > 0 && (
        <Row name="Effort" line="More thinks longer, and uses more of your plan" wide>
          <span className="set-value">{effort ? effortName(effort) : "It decides"}</span>
          <EffortSteps
            efforts={now.efforts}
            now={effort}
            onPick={(effort) => set({ ...like, effort })}
          />
        </Row>
      )}
      {own.models && mac.smallModel && (
        // Another app's is never shown as this one's while it is looked up.
        <SmallModel key={app} {...{ mac, app }} models={own.models} />
      )}
      {canPickWork() && (
        <Row
          name="Commands and files"
          line={work === "mac" ? folder && `In ${folder}` : "On the cloud computer"}
          wide
        >
          <Segments
            label="Commands and files"
            value={work}
            options={[
              { id: "cloud", name: "Cloud" },
              { id: "mac", name: "This Mac" },
            ]}
            onPick={(work) => keep({ ...picks, work })}
          />
        </Row>
      )}
      <Row name="When the plan is used up" line="Our cloud never takes over by itself">
        <Select
          label="When the plan is used up"
          side="top"
          value={then}
          options={[
            { id: "ask", name: "Ask me" },
            ...others.map((one) => ({ id: one, name: `Go on with ${nameOf(one)}` })),
            { id: "wait", name: "Wait until it is back" },
          ]}
          onPick={(id) => keep({ ...picks, spent: id as Spent })}
        />
      </Row>
    </>
  );
}

/** Which model names their tasks. The Mac keeps it, as the hub also asks after a job, when no page is open. */
function SmallModel({ mac, app, models }: { mac: ThisMac; app: App; models: readonly Model[] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [failed, save] = useSave();
  useEffect(() => {
    mac.smallModel?.(app).then(setPicked, () => undefined);
  }, [mac, app]);
  const options = [
    { id: "", name: "Automatic" },
    ...models.map(({ id, name }) => ({ id, name })),
    { id: "off", name: "Off" },
  ];
  return (
    <Row
      name="Small model"
      line="Names your tasks after each reply, on your own plan"
      wrong={failed && <NotSaved />}
    >
      <Select
        label="Small model"
        width={180}
        side="top"
        // The app goes by its own small one for a model that is gone.
        value={options.some(({ id }) => id === picked) ? (picked ?? "") : ""}
        options={options}
        find={options.length > 12}
        onPick={(id) =>
          void save(async () => {
            await mac.setSmallModel?.(app, id || null);
            setPicked(id || null);
          })
        }
      />
    </Row>
  );
}

/** Why it can't answer now, and what helps. */
function CantAnswer({ mac, app, look }: { mac: ThisMac; app: App; look: Look }) {
  const { name, program } = ownApps[app];
  const notChecked = [`Could not check ${name}`, "The Mac app did not answer."];
  const why: Partial<Record<Look["status"], string[]>> = {
    not_installed: [`${program} isn’t on this Mac`, "It works here as soon as it is."],
    too_old: [`${program} is too old`, "It works here once you have updated it."],
    signed_out: [`You’re signed out of ${name}`, "It answers on your own plan."],
    signing: ["Finish in your browser", `Then you are signed in to ${name} here.`],
  };
  const [says, line] = why[look.status] ?? notChecked;
  return (
    <Row name={says} line={line} wide={look.status !== "signing"}>
      <WayOut {...{ mac, app, look }} size={32} />
    </Row>
  );
}
