// A person is always round, in the colour they have everywhere, with their agent's stamp on the edge.
import type { AgentState } from "../ui.tsx";
import { Stamp, type StampOf } from "./stamp.tsx";

/** What stands in someone's face: the first of their name, whole where that is an emoji. */
export const initial = (name: string) =>
  [...new Intl.Segmenter().segment(name)][0]?.segment.toUpperCase();

/**
 * How a teammate's agent looks when they have not picked one: each its own one, by the colour of its person,
 * so that it is never taken for one's own.
 */
export const agentOf = (tone = 1): StampOf => ({
  character: [2, 3, 4, 5, 1][tone % 5],
  main: false,
});

/** Their name stands beside it, so this says nothing to a screen reader. */
export function Face(props: {
  name: string;
  /** Across. */
  size?: number;
  /** Which of the five colours, by when they joined (`tones` in pages/team.tsx). Grey where nobody says. */
  tone?: number;
  /** Invited and not here yet, or a place to fill: only an edge. */
  open?: boolean;
  /** Their own agent, small and a little askew on the edge. For a face of 52 and larger. */
  agent?: StampOf;
  /** How their agent stands, for the stamp's pose. */
  agentState?: AgentState;
}) {
  const { name, size = 34 } = props;
  return (
    <span
      className="person"
      data-tone={props.open ? undefined : props.tone}
      data-open={props.open || undefined}
      style={{ "--size": `${size}px` } as object}
      aria-hidden="true"
    >
      <span className="person-face">{initial(name)}</span>
      {props.agent && (
        <Stamp agent={props.agent} size="xs" state={props.agentState} className="person-agent" />
      )}
    </span>
  );
}
