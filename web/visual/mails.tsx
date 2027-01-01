// What goes along with a mail (agent/lib/email-pictures.ts), which mail-pictures.ts takes its pictures of: the
// stamps, and for each letter a piece of the app that lies on it, in both looks.
import type { CSSProperties, ReactNode } from "react";
import type { Look, PictureName, Scene } from "../../agent/lib/email-html.ts";
import { Paper, Postmark, Stamp } from "../src/parts/stamp.tsx";
import { Icon, Mascot } from "../src/ui.tsx";
import "./mails.css";

/** Where the drawing has it, in pixels, and how far it is turned. */
const at = (x: number, y: number, w?: number, turn = 0, h?: number) =>
  ({
    "--x": `${x}px`,
    "--y": `${y}px`,
    "--w": w && `${w}px`,
    "--h": h && `${h}px`,
    "--turn": `${turn}deg`,
  }) as CSSProperties;

const Agent = (props: { look: Look; x: number; y: number; w: number; turn?: number }) => (
  <span className="at" style={at(props.x, props.y, props.w, props.turn)}>
    <Mascot character={props.look} state="Idle" size={props.w} whole />
  </span>
);
const SmallStamp = (props: { look: Look; main?: boolean; x: number; y: number; zoom: number }) => (
  <span className="at" style={at(props.x, props.y, undefined, 6)}>
    <span style={{ display: "block", zoom: props.zoom }}>
      <Stamp agent={{ character: props.look, main: props.main ?? false }} size="m" />
    </span>
  </span>
);
/** Somebody, whoever it is. */
const Face = (props: { x: number; y: number; w: number; tone: [string, string] }) => (
  <svg
    className="at mail-face"
    style={at(props.x, props.y, props.w)}
    viewBox="0 0 100 100"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id={`face-${props.tone[1]}`} x2="1" y2="1">
        <stop stopColor={`#${props.tone[0]}`} />
        <stop offset="1" stopColor={`#${props.tone[1]}`} />
      </linearGradient>
    </defs>
    <path fill={`url(#face-${props.tone[1]})`} d="M0 0h100v100H0z" />
    <path
      fill="#fffffff0"
      d="M50 24a16 16 0 1 0 0 32 16 16 0 0 0 0-32zM18 104V92c0-20 14-31 32-31s32 11 32 31v12z"
    />
  </svg>
);
const coral: [string, string] = ["ffb7a5", "f0806b"];
const lilac: [string, string] = ["d5c6ff", "a58ce8"];

const Place = ({ roles, on }: { roles: string[]; on: string }) => (
  <>
    <div className="at mail-card mail-place" style={at(84, 72, 472, 0, 118)}>
      You
      <span>
        {roles.map((role) => (
          <i key={role} data-on={role === on || undefined}>
            {role}
          </i>
        ))}
      </span>
    </div>
    <Face x={108} y={96} w={70} tone={coral} />
    <SmallStamp look={0} main x={158} y={134} zoom={0.49} />
  </>
);

const scenes: Record<Scene, [height: number, ReactNode]> = {
  start: [
    298,
    <>
      <div className="at mail-card mail-ask" style={at(52, 78, 536, 0, 82)}>
        <span>
          Help me plan my day
          <span className="mail-caret" />
        </span>
        <i>
          <Icon name="send" size={20} />
        </i>
      </div>
      <Agent look={0} x={38} y={54} w={124} />
      <div className="at mail-other" style={{ ...at(155, 180, 330), opacity: 0.85 }}>
        Find me a free hour on Friday
      </div>
      <div className="at mail-other" style={{ ...at(195, 238, 250), opacity: 0.5 }}>
        What needs me today?
      </div>
    </>,
  ],
  week: [
    332,
    <>
      <Agent look={1} x={112} y={62} w={112} turn={-9} />
      <Agent look={2} x={370} y={66} w={110} turn={8} />
      <Agent look={0} x={228} y={32} w={146} />
      <div className="at mail-card mail-answer" data-waits="" style={at(70, 144, 500, -2, 250)}>
        <div>
          Dear Shubham,
          <p>
            <span className="mail-caret" />
            what I miss most
            <br />
            in Oryxa is…
          </p>
        </div>
        <i />
        <span>
          your
          <br />
          stamp
        </span>
      </div>
    </>,
  ],
  hello: [
    304,
    <>
      <svg className="mail-steps" width="640" height="304" aria-hidden="true">
        <path d="M-2 306V268a14 14 0 0 1 14-14H172V224a14 14 0 0 1 14-14H350V180a14 14 0 0 1 14-14H642V306Z" />
      </svg>
      <Agent look={1} x={32} y={144} w={122} />
      <Agent look={2} x={204} y={94} w={126} />
      <Agent look={0} x={400} y={-2} w={180} />
    </>,
  ],
  // The agents who wait look over its edge: they stand above it in the mail, as it is any one or two of them.
  yes: [
    180,
    <div
      key="yes"
      className="at mail-card"
      data-waits=""
      style={{ ...at(84, 0, 472, 0, 240), padding: "32px 34px" }}
    >
      <div className="mail-bar" />
      <div className="mail-bar" />
      <span className="mail-chip">
        <i />
        Waits for your yes
      </span>
    </div>,
  ],
  invite: [
    282,
    <>
      <div className="at mail-way" style={at(150, 147, 340)} />
      <Face x={56} y={98} w={104} tone={coral} />
      <SmallStamp look={1} x={130} y={154} zoom={0.75} />
      <Face x={470} y={98} w={104} tone={lilac} />
      <SmallStamp look={4} x={544} y={154} zoom={0.75} />
      <div className="at mail-card mail-you" data-waits="" style={at(232, 62, 176, 0, 176)}>
        You
      </div>
      <SmallStamp look={0} main x={366} y={168} zoom={1.26} />
    </>,
  ],
  admin: [232, <Place key="admin" roles={["Member", "Admin"]} on="Admin" />],
  member: [232, <Place key="member" roles={["Member", "Admin"]} on="Member" />],
  owner: [232, <Place key="owner" roles={["Admin", "Owner"]} on="Owner" />],
};

/** A letter's stamp, a little askew, with its postmark where it is from somebody who waits for nothing. */
const Franked = ({ children, marked }: { children: ReactNode; marked?: boolean }) => (
  <>
    <span className="at" style={at(marked ? 146 : 14, 14, undefined, 4)}>
      <span className="mail-stamp" style={{ display: "block" }}>
        {children}
      </span>
    </span>
    {marked && (
      <span className="at mail-stamp" style={at(6, 24, undefined, -6)}>
        <Postmark />
      </span>
    )}
  </>
);

const LOOKS: readonly Look[] = [0, 1, 2, 3, 4, 5];
type Picture = [PictureName, width: number, height: number, ReactNode];
const pictures: Picture[] = [
  ["logo", 38, 38, <img key="logo" className="mail-logo" src="/logo.svg" alt="" />],
  [
    "oryxa",
    280,
    174,
    <Franked key="oryxa" marked>
      <Paper size="l" fill="#fffdf8">
        <img className="mail-day" src="/logo.svg" alt="" />
      </Paper>
    </Franked>,
  ],
  [
    "atlas",
    280,
    174,
    <Franked key="atlas" marked>
      <Stamp agent={{ character: 0, main: true }} size="l" framed />
    </Franked>,
  ],
  ...LOOKS.flatMap((character): Picture[] => [
    ...[false, true].map(
      (main): Picture => [
        main ? `waits-main-${character}` : `waits-${character}`,
        148,
        174,
        <Franked key={`${character}${main}`}>
          <Stamp agent={{ character, main }} size="l" framed={main} />
        </Franked>,
      ],
    ),
    // Cut where the edge of the card is, over which it looks.
    [
      `agent-${character}`,
      138,
      120,
      <Agent key={character} look={character} x={0} y={0} w={138} />,
    ],
  ]),
];

/** Each on a clear ground, with room for its shadow. What is the same in the dark is there in the light alone. */
export const MailPictures = () => (
  <main className="mail-pictures">
    {pictures.map(([name, width, height, picture]) => (
      <div key={name} className="mail-picture" data-picture={name} style={{ width, height }}>
        {picture}
      </div>
    ))}
    {Object.entries(scenes).map(([name, [height, scene]]) => (
      <div key={name} className="mail-picture" data-picture={name} data-scene="" style={{ height }}>
        {scene}
      </div>
    ))}
  </main>
);
