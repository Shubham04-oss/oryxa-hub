// The picture beside a notification: the stamp of the agent it is about, or our own drawing for a brief and
// a reminder. The Mac takes only a file, so what the page draws is painted once more, as a PNG.
import { type ReactElement, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { type AgentView, useAgents } from "./agents.tsx";
import { drawWith, type Pictured } from "./notify.ts";
import { Drawing } from "./parts/drawing.tsx";
import { Stamp } from "./parts/stamp.tsx";

/** Across, in pixels: more than twice what a Mac shows. */
const SIDE = 160;

/** What a drawing in the page has from its stylesheets, which one that stands alone does not. */
const LOOKS = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "opacity"];

/** An SVG of the page as a picture of its own. */
function alone(svg: SVGSVGElement): HTMLImageElement {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const [from, to] = [svg, copy].map((one) => [...one.querySelectorAll<SVGElement>("*")]);
  from.forEach((part, i) => {
    const has = getComputedStyle(part);
    for (const name of LOOKS) to[i].style.setProperty(name, has.getPropertyValue(name));
  });
  // The black and the silver of the chief of staff's are once on the page, for every stamp (`StampInks`).
  const inks = document.getElementById("stamp-ink")?.closest("defs");
  if (inks) copy.prepend(inks.cloneNode(true));
  const image = new Image();
  image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
  return image;
}

/** `node`, one element with SVGs and pictures in it, as the data URL of a PNG, in the middle of a square. */
export async function paint(node: ReactElement): Promise<string> {
  const place = document.body.appendChild(document.createElement("div"));
  place.style.cssText = "position: fixed; left: -999px; display: flex";
  place.inert = true;
  const root = createRoot(place);
  try {
    flushSync(() => root.render(node));
    const all = (place.firstElementChild ?? place).getBoundingClientRect();
    const by = SIDE / Math.max(all.width, all.height);
    const canvas = document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    const on = canvas.getContext("2d");
    for (const one of place.querySelectorAll<SVGSVGElement | HTMLImageElement>("svg, img")) {
      const { x, y, width, height } = one.getBoundingClientRect();
      const image = one instanceof HTMLImageElement ? one : alone(one);
      await image.decode();
      on?.drawImage(
        image,
        (x - all.x) * by + (SIDE - all.width * by) / 2,
        (y - all.y) * by + (SIDE - all.height * by) / 2,
        ...([width * by, height * by] as const),
      );
    }
    return canvas.toDataURL("image/png");
  } finally {
    root.unmount();
    place.remove();
  }
}

/** Undefined for an agent that is not known here: another one's stamp would say something wrong. */
function nodeOf(all: readonly AgentView[], { kind, agent }: Pictured): ReactElement | undefined {
  // ponytail: in the ink of the app's own look, which a person can have picked against their Mac's.
  if (kind === "brief" || kind === "reminder")
    return <Drawing name={kind === "brief" ? "sun" : "bell"} size={28} pen={1.6} />;
  const one = all.find(({ id, name, main }) => (agent ? agent === id || agent === name : main));
  return one && <Stamp agent={one} size="m" state={kind === "needs" ? "Needs you" : "Idle"} />;
}

/** What the Mac app asks for as it tells of something itself (desktop/src/main.ts, `pictureFor`). */
type Asked = {
  kind: "done" | "question" | "attention" | "reminder";
  /** Its id; null for the main one. */
  agent: string | null;
  done(picture?: string): void;
};

/** Draws them for as long as this page knows the agents: for its own notifications, and for the Mac app's. */
export function useNoticePictures(): void {
  const { all } = useAgents();
  const known = useRef(all);
  known.current = all;
  useEffect(() => {
    const draw = async (what: Pictured) => {
      const node = nodeOf(known.current ?? [], what);
      return node && paint(node);
    };
    const asked = (event: Event) => {
      const { kind, agent, done } = (event as CustomEvent<Asked>).detail;
      const what = kind === "question" || kind === "attention" ? "needs" : kind;
      draw({ kind: what, agent: agent ?? undefined }).then(done, () => done());
    };
    drawWith(draw);
    addEventListener("oryxa-hub:notice-picture", asked);
    return () => {
      drawWith(undefined);
      removeEventListener("oryxa-hub:notice-picture", asked);
    };
  }, []);
}
