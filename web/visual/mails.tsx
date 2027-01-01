// What goes along with a mail (agent/lib/email-pictures.ts), which mail-pictures.ts takes its pictures of.
import type { ReactNode } from "react";
import type { Look, PictureName } from "../../agent/lib/email-html.ts";
import { COMET } from "../src/parts/comet.ts";
import { Paper, Stamp } from "../src/parts/stamp.tsx";

const Comet = ({ fill, className }: { fill: string; className?: string }) => (
  <svg className={className} viewBox="0 0 100 100" aria-hidden="true">
    <path d={COMET} fill={fill} fillRule="evenodd" />
  </svg>
);

const LOOKS: readonly Look[] = [0, 1, 2, 3, 4, 5];
const pictures: [PictureName, ReactNode][] = [
  ["comet", <Comet key="comet" fill="#66666c" />],
  ["atlas", <Stamp key="atlas" agent={{ character: 0, main: true }} size="m" marked />],
  [
    "oryxa",
    <Paper key="oryxa" size="m" tint="boss" marked>
      <Comet className="mail-comet" fill="url(#stamp-foil)" />
    </Paper>,
  ],
  ...LOOKS.flatMap((character): [PictureName, ReactNode][] =>
    [false, true].map((main) => [
      main ? `waits-main-${character}` : `waits-${character}`,
      <Stamp key={`${character}${main}`} agent={{ character, main }} size="m" state="Needs you" />,
    ]),
  ),
];

/** Each on a clear ground, with room for its shadow. */
export const MailPictures = () => (
  <main className="mail-pictures">
    {pictures.map(([name, picture]) => (
      <div key={name} className="mail-picture" data-picture={name}>
        {picture}
      </div>
    ))}
  </main>
);
