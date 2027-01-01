// A line icon in a round place or beside a word: our own drawing without its spot where there is one of
// it, else the icon of that name.
import { Icon, type IconName } from "../ui.tsx";
import { Drawing, type DrawingName } from "./drawing.tsx";

const DRAWN: Partial<Record<IconName, DrawingName>> = {
  calendar: "calendar",
  globe: "globe",
  mail: "mail",
  memory: "memory",
  page: "page",
};

/** `pen` is on the grid of 24, as `Icon` has it. */
export function Sign({ name, size, pen }: { name: IconName; size: number; pen: number }) {
  const drawn = DRAWN[name];
  if (!drawn) return <Icon name={name} size={size} pen={pen} />;
  return <Drawing name={drawn} size={size} pen={(pen * 32) / 24} plain />;
}
