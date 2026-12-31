// The two drawn sheets about jobs, made of the app's own parts and words: every way one can stand, and a
// card that is handed on. Names and times are the drawings' own samples.
import type { Job } from "../src/data/jobs.ts";
import { CardTo, JobRow, lineOf } from "../src/job-card.tsx";
import { Post } from "../src/parts/cards.tsx";
import { Stamp, StampPlace } from "../src/parts/stamp.tsx";
import { Button, Mascot } from "../src/ui.tsx";
import { at } from "./events.ts";

const atlas = { character: 0, main: true };
const mila = { character: 1, main: false };
const juno = { character: 2, main: false };

type Shown = {
  title: string;
  agent: typeof atlas;
  state: Job["state"];
  why?: Job["why"];
  ended?: string;
  does?: string;
};
const job = (one: Shown): Job => ({
  ...{ id: one.title, title: one.title, agent: "", state: one.state, why: one.why },
  ...{ session: null, askedSession: null, askedTurn: null, since: at("10:31"), documents: [] },
  ended: one.ended && at(one.ended),
});
const three = [1, 2, 3].map((n) => job({ title: `${n}`, agent: atlas, state: "working" }));

function Row(one: Shown) {
  const { title, agent, state, does } = one;
  const isOpen = !one.ended && !one.why;
  return (
    <Post as="section" className="job-card" open={isOpen} aria-label={title}>
      <JobRow {...{ title, agent, state }} line={lineOf(job(one), { does }, three, "Asia/Kolkata")}>
        <div className="job-acts">
          {isOpen && (
            <Button kind="bare" size={34}>
              Stop
            </Button>
          )}
          <Button size={34}>Open</Button>
        </div>
      </JobRow>
    </Post>
  );
}

const Rules = ({ rules }: { rules: readonly (readonly [string, string])[] }) => (
  <div className="job-rules">
    {rules.map(([name, line]) => (
      <div key={name}>
        <h3>{name}</h3>
        <p>{line}</p>
      </div>
    ))}
  </div>
);

const [hotels, kiran, october, flights] = [
  { title: "Three hotels in Lisbon", agent: atlas },
  { title: "Remind Kiran Stores", agent: mila },
  { title: "October for the accountant", agent: juno },
  { title: "Flights to Lisbon", agent: atlas },
];

export const MainEnds = () => (
  <main className="job-sheet">
    <header>
      <h2>A job never goes quiet</h2>
      <p style={{ maxWidth: 500 }}>
        The edge is dashed while it is open, and solid once it has ended. The last line always says
        why, and a finished one has its stamp cancelled.
      </p>
    </header>
    <div className="job-stands">
      <h3>While it is open</h3>
      <h3>When it has ended</h3>
      <Row {...hotels} state="in_line" />
      <Row {...kiran} state="done" ended="10:47" />
      <Row {...hotels} state="working" does="Reading prices, two of three" />
      <Row {...october} state="stopped" ended="10:58" />
      <Row {...hotels} state="asking" />
      <Row {...flights} state="failed" why="limit" />
      <Row {...october} state="paused" />
      <Row {...flights} state="failed" why="mac_closed" />
    </div>
    <Rules
      rules={[
        ["Three at once", "More wait in line and say so. Only one of them has the browser."],
        ["Stop means stop", "One from its card, or all of them when you write “stop”."],
        ["You go first", "What you write is answered before a finished job is told."],
      ]}
    />
  </main>
);

const WORDS = "Remind Kiran Stores about the invoice from 22 December, in your usual tone.";
const Handed = ({ isWritten }: { isWritten?: boolean }) => (
  <article className="hand" data-big>
    <CardTo
      from={
        <>
          <Mascot character={0} size={24} whole className="card-to-agent" />
          <span>Atlas to Mila</span>
        </>
      }
      words={
        isWritten ? (
          WORDS
        ) : (
          <>
            Remind Kiran Stores about the invoice
            <span className="caret" />
          </>
        )
      }
      note={isWritten ? "Mila gets it" : "Atlas writes it"}
      to={["Mila", "Invoices"]}
      stamp={isWritten ? <Stamp agent={mila} size="m" /> : <StampPlace />}
    />
  </article>
);

export const HandSheet = () => (
  <main className="job-sheet hands-sheet">
    <header>
      <h2>One card, handed on</h2>
      <p style={{ maxWidth: 520 }}>
        The stamp says who has it. It is the same card all the way: written by Atlas, stamped for
        Mila, at work, and back with a postmark.
      </p>
    </header>
    <div className="hand-steps">
      <section>
        <h3>Atlas writes a card</h3>
        <p>It comes up from the message box, with your words and an empty place for a stamp.</p>
        <Handed />
      </section>
      <section>
        <h3>Mila’s stamp goes on</h3>
        <p>It drops on and settles. From here it is Mila’s, and the left side says so.</p>
        <Handed isWritten />
      </section>
      <section>
        <h3>The card becomes the job</h3>
        <p>It folds up around the stamp, and says what Mila does. You go on talking.</p>
        <Row {...kiran} state="working" does="Writing to Kiran Stores" />
      </section>
      <section>
        <h3>It comes back</h3>
        <p>The edge closes, the stamp is cancelled, and Atlas tells you in one line.</p>
        <p className="told">Mila’s reminder to Kiran Stores went out at 10:47.</p>
        <Row {...kiran} state="done" ended="10:47" />
      </section>
    </div>
    <Rules
      rules={[
        ["Only long work gets a card", "Atlas answers quick things itself, at once."],
        ["Each agent keeps its own rules", "Mila still asks you before anything is sent."],
        ["You are asked first", "When the other agent may do more by itself than Atlas may."],
      ]}
    />
  </main>
);
