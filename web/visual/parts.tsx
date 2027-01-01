// Every part of the look, for builders and for the stand: /visual/parts.html shows them all to try out,
// and with ?board=Kit, KitArt, KitStamp, CardBack, MainEnds, HandSheet or ResSheet one of the sheets that
// are drawn, which shoot.ts measures. Names and chats here are the drawings' own samples.
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Appearance } from "../src/data/this-mac.ts";
import { followLook, pickLook, useLook } from "../src/look.ts";
import { Menu, Popover, Select } from "../src/menu.tsx";
import { actNative } from "../src/native.ts";
import { AppLogo } from "../src/own-app.tsx";
import {
  Card,
  CardRow,
  CardTop,
  FileSheet,
  FoldedNote,
  Glass,
  Post,
  Postcard,
  PostRow,
  SmallPostcard,
  Standing,
  TwoSides,
} from "../src/parts/cards.tsx";
import { COMET } from "../src/parts/comet.ts";
import {
  Progress,
  Ring,
  RingAround,
  SearchField,
  Segments,
  TabSet,
} from "../src/parts/controls.tsx";
import { DRAWINGS, Drawing, type DrawingName } from "../src/parts/drawing.tsx";
import { Face } from "../src/parts/people.tsx";
import {
  Paper,
  Postmark,
  Stamp,
  StampBack,
  StampInks,
  StampPlace,
  TurnStamp,
} from "../src/parts/stamp.tsx";
import { Tip } from "../src/parts/tip.tsx";
import { say, sayUndo, Toasts } from "../src/parts/toast.tsx";
import { Question } from "../src/question.tsx";
import {
  Button,
  CapButton,
  Empty,
  Icon,
  IconButton,
  Loading,
  Mascot,
  Notice,
  Switch,
  Unreachable,
  Wrong,
} from "../src/ui.tsx";
import { HandSheet, MainEnds } from "./jobs.tsx";
import { ResSheet } from "./results.tsx";
import "@fontsource-variable/inter/index.css";
import "../src/styles/tokens.css";
import "../src/styles/ui.css";
import "../src/styles/parts.css";
import "../src/styles/jobs.css";
import "./parts.css";

const atlas = { character: 0, main: true };
const mila = { character: 1, main: false };
const juno = { character: 2, main: false };
const asha = { character: 3, main: false };
const dev = { character: 4, main: false };
const nilo = { character: 5, main: false };

// ---- Kit: the elements

const Element = (props: { span: number; name: string; line: string; children: ReactNode }) => (
  <section style={{ gridColumn: `span ${props.span}` }}>
    <div>{props.children}</div>
    <h2>{props.name}</h2>
    <p>{props.line}</p>
  </section>
);

const Kit = () => (
  <main className="kit">
    <section className="kit-top" style={{ gridColumn: "span 4" }}>
      <h1>
        Written on
        <br />
        postcards
      </h1>
      <p className="kit-lead">What is asked, handed on or sent is a card.</p>
      <div className="kit-grounds">
        {["page", "well", "raised", "ink"].map((ground) => (
          <span key={ground}>
            <i style={{ background: `var(--${ground})` }} />
            {ground[0].toUpperCase() + ground.slice(1)}
          </span>
        ))}
      </div>
    </section>
    <Element
      span={5}
      name="Postcard"
      line="One by one, on the right. One is open, the others are a line each."
    >
      <div className="kit-post">
        <Postcard
          open
          from="Mila asks"
          title="Send the invoice reminder?"
          stamp={<Stamp agent={mila} state="Needs you" size="m" />}
          address={["Kiran Stores", "By Gmail"]}
        >
          <Button kind="do" size={36} style={{ padding: "0 18px" }}>
            Send
          </Button>
          <Button kind="quiet" size={36} style={{ padding: "0 16px" }}>
            Don’t send
          </Button>
        </Postcard>
      </div>
    </Element>
    <Element span={3} name="Stamp" line="An agent is always a stamp.">
      <div className="row" style={{ alignItems: "flex-end", gap: 12 }}>
        <Stamp agent={atlas} size="l" />
        <Stamp agent={mila} size="m" />
        <Stamp agent={juno} size="s" />
        <Paper size="xs" tint="none">
          <Mascot className="stamp-face" character={5} state="Off" size={23} whole />
        </Paper>
      </div>
    </Element>
    <Element
      span={7}
      name="Dashed, then solid"
      line="A dashed edge has not happened yet. Once it has, the edge is solid and the stamp is cancelled."
    >
      <div className="row kit-slips">
        <PostRow
          open
          title="Remind Kiran Stores"
          line="Writing to Kiran Stores"
          stamp={<Stamp agent={mila} size="s" />}
        />
        <PostRow
          open={false}
          title="Remind Kiran Stores"
          line="Sent, 10:47"
          stamp={<Stamp agent={mila} size="s" marked />}
        />
      </div>
    </Element>
    <Element
      span={5}
      name="Face"
      line="A person is always round, with their agent’s stamp on the edge."
    >
      <div className="row kit-faces">
        <Face name="Riya" size={80} tone={0} agent={atlas} />
        <Face name="Asha" size={80} tone={1} agent={asha} />
        <Face name="Dev" size={80} tone={2} agent={dev} />
        <span className="kit-place">
          <Icon name="plus" size={18} pen={2} />
        </span>
      </div>
    </Element>
    <Element
      span={6}
      name="The box"
      line="One pill. The mascot on the left; who answers and the send button on the right; a thin ring of frost."
    >
      <div className="kit-box">
        <Mascot character={0} state="Idle" size={46} />
        <Icon name="plus" size={17} pen={2} />
        <span className="kit-says">Message Atlas</span>
        <span className="kit-who">
          <AppLogo app="claude" size={16} />
          Opus 5.6
        </span>
        <span className="kit-send">
          <Icon name="send" size={16} pen={2.4} />
        </span>
      </div>
    </Element>
    <Element span={3} name="Ticket" line="A choice between trips, torn at the price.">
      <svg className="kit-ticket" viewBox="0 0 250 104" width="100%" aria-hidden="true">
        <path
          d="M19 1H163A9 9 0 0 0 181 1H231A18 18 0 0 1 249 19V85A18 18 0 0 1 231 103H181A9 9 0 0 0 163 103H19A18 18 0 0 1 1 85V19A18 18 0 0 1 19 1Z"
          strokeWidth="2"
        />
        <path d="M172 16V88" strokeWidth="2" strokeDasharray="0.1 5" strokeLinecap="round" />
        <text x="18" y="46" fontSize="26" fontWeight="700" letterSpacing="-1">
          08:10
        </text>
        <text x="18" y="68" fontSize="12.5" fontWeight="500">
          Mumbai 11:20
        </text>
        <text x="188" y="45" fontSize="13.5" fontWeight="600">
          ₹1,240
        </text>
      </svg>
    </Element>
    <Element
      span={3}
      name="Buttons"
      line="Black is the one to press. Red only for what cannot be undone."
    >
      <div className="row kit-buttons">
        <Button kind="do" size={38}>
          Send
        </Button>
        <Button kind="quiet" size={38}>
          Not now
        </Button>
        <Segments
          label="Role"
          size={38}
          options={[
            { id: "member", name: "Member" },
            { id: "admin", name: "Admin" },
          ]}
          value="member"
          onPick={() => {}}
        />
      </div>
    </Element>
  </main>
);

// ---- KitArt: our own drawings

const ArtOne = (props: { children: ReactNode; says: string; className?: string }) => (
  <div className={`art-one ${props.className ?? ""}`}>
    {props.children}
    <span>{props.says}</span>
  </div>
);

const art: [string, [DrawingName, string][]][] = [
  [
    "In the app",
    [
      ["chat", "Chats"],
      ["globe", "Browser"],
      ["screen", "Computer"],
      ["page", "Files"],
      ["clock", "Reminders and routines"],
      ["home", "Home"],
      ["inbox", "Inbox"],
      ["search", "Search"],
    ],
  ],
  [
    "What it is about",
    [
      ["bell", "Reminder"],
      ["loop", "Routine"],
      ["sun", "Morning"],
      ["phone", "Call"],
      ["plant", "Plants"],
      ["tag", "Prices"],
      ["bill", "Invoice"],
      ["receipt", "Receipt"],
      ["bed", "Trip"],
      ["mail", "Mail"],
      ["calendar", "Calendar"],
      ["spark", "Anything else"],
    ],
  ],
  [
    "Files",
    [
      ["photo", "Picture"],
      ["table", "Table"],
      ["folder", "Folder"],
      ["pencil", "Notes"],
    ],
  ],
  [
    "Settings",
    [
      ["person", "You"],
      ["scale", "Models and usage"],
      ["memory", "Memory"],
      ["key", "Account"],
      ["apps", "Apps"],
      ["mac", "This Mac"],
      ["team", "Team"],
      ["org", "Organization"],
      ["audit", "Audit"],
    ],
  ],
];

const KitArt = () => (
  <main className="board-page low art">
    <header>
      <div style={{ flex: 1 }}>
        <h2>Printed like a stamp</h2>
        <p>
          One pen and one spot of color, a little beside the line. The same drawing is small beside
          a word and large on a card.
        </p>
      </div>
      <ArtOne says="The line">
        <Drawing name="mail" size={84} pen={1.35} plain />
      </ArtOne>
      <ArtOne says="The spot" className="art-only-spot">
        <Drawing name="mail" size={84} />
      </ArtOne>
      <ArtOne says="A little beside">
        <Drawing name="mail" size={84} pen={1.35} />
      </ArtOne>
      <ArtOne says="As small as 20">
        <div>
          <Drawing name="mail" size={20} pen={2.2} />
        </div>
      </ArtOne>
    </header>
    {art.map(([name, all]) => (
      <section key={name}>
        <h3>{name}</h3>
        <div>
          {all.map(([drawing, says]) => (
            <ArtOne key={drawing} says={says}>
              <Drawing name={drawing} size={52} />
            </ArtOne>
          ))}
        </div>
      </section>
    ))}
  </main>
);

// ---- KitStamp: the two sides of a stamp

const Why = (props: { name: string; line: string; children: ReactNode }) => (
  <div>
    <div>{props.children}</div>
    <h3>{props.name}</h3>
    <p>{props.line}</p>
  </div>
);

const week = (days: string) => [...days].map((day) => day === "1");

const KitStamp = () => (
  <main className="board-page low two">
    <h2>
      Black for the chief of staff.{" "}
      <span className="quiet-words">The first postage stamp was black.</span>
    </h2>
    <div className="two-large">
      <div>
        <Stamp agent={atlas} size="l" framed />
      </div>
      <div>
        <StampBack agent={atlas} number={1} days={week("1111011")} />
      </div>
      <i />
      <div>
        <Stamp agent={mila} state="Needs you" size="l" />
      </div>
      <div>
        <StampBack agent={mila} number={2} days={week("1100110")} />
      </div>
    </div>
    <div className="two-why">
      <Why
        name="It goes with the job"
        line="If another agent becomes chief of staff, it gets the black stamp, and Atlas its blue one back."
      >
        {[atlas, mila, juno, nilo].map((agent) => (
          <Stamp key={agent.character} agent={agent} size="s" />
        ))}
      </Why>
      <Why
        name="Whose post it is"
        line="Our Comet lies in the paper, as a watermark. On the black one it is silver."
      >
        <svg width="46" height="46" viewBox="0 0 100 100" aria-hidden="true">
          <path d={COMET} fillRule="evenodd" fill="currentColor" />
        </svg>
      </Why>
      <Why
        name="Which one it is"
        line="They are numbered as you made them. Number one is the first."
      >
        <b>No. 1</b>
      </Why>
      <Why
        name="How much it worked"
        line="Seven rings for the last seven days. A full one is a day it worked."
      >
        <svg width="150" height="20" viewBox="0 0 150 20" aria-hidden="true">
          {week("1100111").map((worked, day) => (
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: a day has no other name than its place.
              key={day}
              cx={9 + day * 21}
              cy="10"
              r="7"
              stroke="currentColor"
              strokeWidth="1.8"
              fill={worked ? "currentColor" : "none"}
            />
          ))}
        </svg>
      </Why>
    </div>
  </main>
);

// ---- CardBack: the two sides of a card

const turn = (deg: number) => ({ "--deg": `${deg}deg` }) as object;
const Reminder = () => (
  <Postcard
    open
    from="Mila asks"
    title="Send the reminder to Kiran Stores?"
    stamp={<Stamp agent={mila} state="Needs you" size="s" />}
  >
    <Button kind="do">Send</Button>
  </Postcard>
);

const CardBack = () => (
  <main className="board-page sides">
    <h1>
      Two sides. <span className="quiet-words">Face up it asks, face down it is glass.</span>
    </h1>
    <div className="sides-large">
      <div>
        <Glass />
      </div>
    </div>
    <div className="sides-four">
      {[0, 58].map((deg) => (
        <div key={deg} className="two-sides" data-down="false" style={turn(deg)}>
          <div className="side-up">
            <Reminder />
          </div>
        </div>
      ))}
      {[-58, 0].map((deg) => (
        <div key={deg} className="two-sides" data-down="true" style={turn(deg)}>
          <div className="side-down">
            <Glass />
          </div>
        </div>
      ))}
    </div>
    <div className="sides-three">
      {[
        ["Face up", "Something waits for you, or somebody has news."],
        ["Face down", "You have answered it, or nothing needs you."],
        ["No words on the back", "Only the mark, cut into the glass. It says whose post it is."],
      ].map(([name, line]) => (
        <div key={name}>
          <h2>{name}</h2>
          <p>{line}</p>
        </div>
      ))}
    </div>
  </main>
);

// ---- All of them, to try out

const Try = (props: { name: string; children: ReactNode }) => (
  <section>
    <h2>{props.name}</h2>
    {props.children}
  </section>
);

const zones = [
  "Kolkata",
  "Dubai",
  "London",
  "New York",
  "Singapore",
  "Berlin",
  "Lisbon",
  "Nairobi",
];

function All() {
  const { look } = useLook("parts");
  const [on, setOn] = useState(true);
  const [turned, setTurned] = useState(false);
  const [down, setDown] = useState(false);
  const [role, setRole] = useState("member");
  const [who, setWho] = useState("claude");
  const [tab, setTab] = useState("remind");
  const [zone, setZone] = useState("Kolkata");
  const [found, setFound] = useState("");
  const [asks, setAsks] = useState(false);
  const [picked, setPicked] = useState("pencil");
  return (
    <div className="all">
      <header>
        <h1>Parts</h1>
        <Segments
          label="Appearance"
          options={[
            { id: "light", name: "Light" },
            { id: "dark", name: "Dark" },
            { id: "mac", name: "As the Mac" },
          ]}
          value={look}
          onPick={(next: Appearance) => pickLook("parts", next)}
        />
      </header>
      <main>
        <Try name="Button">
          <div className="try">
            <Button kind="do">Send</Button>
            <Button>Leave it</Button>
            <Button kind="quiet">Not now</Button>
            <Button kind="bare">Stop</Button>
            <Button kind="danger">Remove</Button>
            <Button kind="danger-quiet">Revoke</Button>
            <Button kind="do" waiting>
              Send
            </Button>
          </div>
          <div className="try">
            {([28, 32, 34, 36, 40, 48] as const).map((size) => (
              <Button key={size} kind="quiet" size={size}>
                {size}
              </Button>
            ))}
          </div>
          <div className="try on-frost">
            <Button kind="frost">Today</Button>
            <IconButton kind="frost" label="New chat" icon="plus" iconSize={16} pen={2} />
          </div>
          <div className="try">
            <CapButton>Go on</CapButton>
            <CapButton quiet icon="arrow">
              Later
            </CapButton>
          </div>
        </Try>
        <Try name="IconButton, Tip">
          <div className="try">
            <IconButton label="Fill the window" icon="expand" />
            <IconButton label="Attach a file" icon="plus" size={36} iconSize={18} />
            <IconButton label="Send" icon="send" kind="do" size={40} iconSize={16} pen={2.4} />
            <IconButton label="Settings" icon="settings" kind="quiet" tip="left" size={32} />
            <Tip says="A word for it" side="bottom">
              <Button>Point at it</Button>
            </Tip>
          </div>
        </Try>
        <Try name="Switch, Segments, TabSet">
          <div className="try">
            <Switch label="Morning brief" on={on} onChange={setOn} />
            <Switch label="Atlas is on" on={on} onChange={setOn} large />
            <Segments
              label="Role"
              options={[
                { id: "member", name: "Member" },
                { id: "admin", name: "Admin" },
              ]}
              value={role}
              onPick={setRole}
              size={38}
            />
          </div>
          <div className="try">
            <Segments
              kind="lift"
              label="Who answers"
              options={[
                { id: "claude", name: "Claude", icon: <AppLogo app="claude" size={15} /> },
                { id: "codex", name: "Codex", icon: <AppLogo app="codex" size={15} /> },
                { id: "cloud", name: "Cloud", icon: <AppLogo app="cloud" size={15} /> },
              ]}
              value={who}
              onPick={setWho}
            />
          </div>
          <TabSet
            label="What to show"
            tabs={[
              { id: "remind", name: "Reminders", drawing: "bell" },
              { id: "routine", name: "Routines", drawing: "loop" },
            ]}
            value={tab}
            onPick={setTab}
            beside={
              <IconButton label="Add" icon="plus" kind="do" size={44} iconSize={18} pen={2.2} />
            }
          >
            <Empty>No {tab === "remind" ? "reminders" : "routines"}. Add one here.</Empty>
          </TabSet>
        </Try>
        <Try name="Select, Menu, Popover">
          <div className="try">
            <Select
              label="Role"
              value={role}
              options={[
                { id: "member", name: "Member" },
                { id: "admin", name: "Admin" },
              ]}
              onPick={setRole}
            />
            <Select
              label="Time zone"
              value={zone}
              options={zones.map((name) => ({ id: name, name, more: "12:47" }))}
              onPick={setZone}
              find
            />
            <Menu
              label="Atlas"
              width={200}
              trigger={<IconButton label="More" icon="more" />}
              items={[
                { id: "pin", name: "Rename", icon: "pen", onPick: () => {} },
                { id: "stop", name: "Stop", more: "⌘.", ruleAbove: true, onPick: () => {} },
              ]}
            />
            <Popover label="Before it acts" width={300} trigger={<Button>Asks you first</Button>}>
              Before it sends or changes anything it waits for your yes.
            </Popover>
          </div>
        </Try>
        <Try name="Field, SearchField">
          <div className="try">
            <SearchField
              label="Find a setting"
              value={found}
              onChange={(event) => setFound(event.target.value)}
            />
            <input className="field" aria-label="Name" defaultValue="Riya" />
            <textarea className="field" aria-label="How it works" rows={3} placeholder="How" />
          </div>
          <div className="try on-frost">
            <SearchField label="Find a setting" frost />
          </div>
        </Try>
        <Try name="Stamp, TurnStamp, StampPlace, Postmark, Paper">
          <div className="try">
            {[atlas, mila, juno, asha, dev, nilo].map((agent) => (
              <Stamp key={agent.character} agent={agent} size="s" marked={agent === juno} />
            ))}
            <Stamp agent={nilo} state="Off" size="s" />
          </div>
          <div className="try">
            <TurnStamp
              agent={atlas}
              number={1}
              days={week("1111011")}
              turned={turned}
              label={turned ? "Turn the stamp to its front" : "Turn the stamp over"}
              onTurn={setTurned}
            />
            <StampPlace>
              <Icon name="person-add" size={20} />
            </StampPlace>
            <Paper size="m" fill="var(--well)">
              <span className="stamp-inner">31</span>
            </Paper>
            <Postmark />
          </div>
        </Try>
        <Try name="Face">
          <div className="try">
            <Face name="Riya" size={52} tone={0} />
            <Face name="Asha" tone={1} />
            <Face name="Dev" size={62} tone={2} agent={dev} />
            <Face name="Meera" tone={3} />
            <Face name="Ada" tone={4} />
            <Face name="Sam" size={52} open />
          </div>
        </Try>
        <Try name="Postcard, PostRow, TwoSides">
          <div className="try">
            <TwoSides down={down}>
              <Postcard
                open
                from="Mila asks"
                title="Send the reminder to Kiran Stores?"
                line="Nothing is sent before your yes."
                stamp={<Stamp agent={mila} state="Needs you" size="m" />}
              >
                <Button kind="do" size={34} onClick={() => setDown(true)}>
                  Send
                </Button>
                <Button kind="quiet" size={34}>
                  Not now
                </Button>
              </Postcard>
            </TwoSides>
            <Button onClick={() => setDown(!down)}>Turn it over</Button>
            <PostRow
              open
              working
              title="Three hotels in Lisbon"
              line="Reading prices, two of three"
              stamp={<Stamp agent={atlas} state="Working" size="s" />}
            >
              <Button kind="bare" size={34}>
                Stop
              </Button>
              <Button size={34}>Open</Button>
            </PostRow>
            <PostRow
              slim
              open={false}
              title="October for the accountant"
              line="Done, 11:04"
              stamp={<Stamp agent={juno} size="xs" />}
            >
              <span className="dot" />
            </PostRow>
          </div>
        </Try>
        <Try name="Card, CardRow, CardTop, Standing">
          <div className="try">
            <Card title="Your day" beside={<Button kind="quiet">Reset</Button>}>
              <CardRow name="Name">
                <input className="field" aria-label="Name" defaultValue="Riya" />
              </CardRow>
              <CardRow name="Quiet" line="Nothing rings then">
                <Switch label="Quiet" on={on} onChange={setOn} />
              </CardRow>
            </Card>
            <Post open={false} style={{ padding: "16px 16px 16px 18px" }}>
              <CardTop drawing="globe" title="Corner Café did not open" line="cornercafe.example">
                <Standing icon="alert">Did not work</Standing>
              </CardTop>
            </Post>
          </div>
        </Try>
        <Try name="FoldedNote, SmallPostcard, FileSheet">
          <div className="try">
            <FoldedNote drawing="phone" />
            <SmallPostcard drawing="sun" agent={atlas} />
            <SmallPostcard drawing="bill" agent={mila} />
          </div>
          <div className="try" style={{ gap: 24 }}>
            {(["pencil", "photo"] as const).map((drawing) => (
              <FileSheet
                key={drawing}
                drawing={drawing}
                name={drawing === "photo" ? "Whiteboard.jpg" : "Design review notes.pdf"}
                line="1 page, 62 KB"
                picked={picked === drawing}
                onPick={() => setPicked(drawing)}
              />
            ))}
          </div>
        </Try>
        <Try name="Progress, Ring, RingAround">
          <div className="try">
            <div className="progress-full">
              <Progress label="Week" value={61} />
            </div>
            <div className="progress-full">
              <Progress label="Session" value={24} thin />
            </div>
            <Ring />
            <Ring size={12} />
            <span style={{ position: "relative", width: 36, height: 36 }}>
              <RingAround />
            </span>
          </div>
        </Try>
        <Try name="Question, toast">
          <div className="try">
            <Button onClick={() => setAsks(true)}>Remove Asha…</Button>
            <Button onClick={() => sayUndo("Forgotten.", () => say("It is back."))}>Forget</Button>
            <Button onClick={() => say("Copied.")}>Copy</Button>
          </div>
          {asks && (
            <Question
              title="Remove Asha?"
              line="Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays."
              no="Keep them"
              yes="Remove"
              danger
              onNo={() => setAsks(false)}
              onYes={() => setAsks(false)}
            />
          )}
        </Try>
        <Try name="Notice, Empty, Loading, Unreachable, and words to copy">
          <p className="selectable">
            Only this can be selected, with a <a href="https://example.com/">link to a site</a> in
            it.
          </p>
          <div className="try">
            <Notice icon="alert" loud={{ label: "Sign in", onPick: () => {} }}>
              Codex signed you out.
            </Notice>
            <Unreachable onRetry={() => {}} />
            <Loading />
            <Empty>Nothing has run yet.</Empty>
            <Wrong>That code is not right, or it has expired.</Wrong>
          </div>
        </Try>
        <Try name="Drawing">
          <div className="try">
            {DRAWINGS.map((name) => (
              <Drawing key={name} name={name} size={30} />
            ))}
          </div>
        </Try>
      </main>
    </div>
  );
}

const boards: Record<string, () => ReactNode> = {
  ...{ Kit, KitArt, KitStamp, CardBack },
  ...{ MainEnds, HandSheet, ResSheet },
};
const Board = boards[new URLSearchParams(location.search).get("board") ?? ""];

followLook();
actNative();
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <>
      <StampInks />
      {Board ? (
        <div className="board">
          <Board />
        </div>
      ) : (
        <All />
      )}
      <Toasts />
    </>,
  );
