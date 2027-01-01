// The drawn sheet about what comes of a tool, made of the app's own parts: the four ways that each can
// stand, from a dashed edge to a solid one. In the app these are the cards of src/results.
import { Post } from "../src/parts/cards.tsx";
import { RingAround } from "../src/parts/controls.tsx";
import { Sign } from "../src/parts/sign.tsx";
import { Button, Icon, type IconName } from "../src/ui.tsx";

/** What it says in two lines, and the buttons under them or how it went. */
type Said = readonly [title: string, line: string, ...under: string[]];
const KINDS: readonly { icon: IconName; asks: Said; works: Said; done: Said; failed: Said }[] = [
  {
    icon: "mail",
    asks: ["Send an email?", "To Kiran Stores", "Don’t send", "Send"],
    works: ["Sending an email", "To Kiran Stores"],
    done: ["Sent an email", "To Kiran Stores, 09:04", "From your own Gmail"],
    failed: ["Couldn’t send it", "Gmail signed you out", "Sign in"],
  },
  {
    icon: "calendar",
    asks: ["Move the review?", "From 11:30 to 15:00", "Not now", "Move it"],
    works: ["Moving the review", "From 11:30 to 15:00"],
    done: ["Moved the review", "Today at 15:00", "Asha got a mail about it"],
    failed: ["Couldn’t move it", "Only Asha can change it", "Ask Asha"],
  },
  {
    icon: "terminal",
    asks: ["Run this command?", "curl -T October.zip", "Don’t run", "Run it"],
    works: ["Uploading October", "3 s so far"],
    done: ["Uploaded October", "5.1 MB in 6 s", "201 Created"],
    failed: ["The upload stopped", "Their server said no", "Try again"],
  },
  {
    icon: "globe",
    asks: ["Open a new site?", "cornercafe.example", "Don’t open", "Open it"],
    works: ["Reading a page", "cornercafe.example"],
    done: ["Read a page", "cornercafe.example", "Tables for lunch"],
    failed: ["It did not open", "Tried three times", "Try again"],
  },
  {
    icon: "slack",
    asks: ["Post in #review?", "Design review notes", "Don’t post", "Post"],
    works: ["Posting in #review", "Design review notes"],
    done: ["Posted in #review", "Design review notes", "Asha and Dev can see it"],
    failed: ["Couldn’t post it", "Slack signed you out", "Sign in"],
  },
];
const WAYS = {
  asks: "It asks first",
  works: "It works on it",
  done: "It is done",
  failed: "It did not work",
} as const;

function One({ icon, is, said }: { icon: IconName; is: keyof typeof WAYS; said: Said }) {
  const [title, line, ...under] = said;
  return (
    <Post open={is === "asks"} className="stand-card">
      <div className="card-top">
        <span className="round-place">
          <Sign name={icon} size={18} pen={1.8} />
          {is === "works" && <RingAround />}
          {is === "done" && (
            <span className="stand-mark" data-done>
              <Icon name="check" size={10} pen={4} />
            </span>
          )}
          {is === "failed" && (
            <span className="stand-mark">
              <Icon name="alert" size={17} pen={2.4} />
            </span>
          )}
        </span>
        <div className="card-top-says">
          <h3 className="cut">{title}</h3>
          <p className="cut">{line}</p>
        </div>
      </div>
      {is === "done" && <p className="cut">{under}</p>}
      {(is === "asks" || is === "failed") && (
        <div className="stand-acts">
          {under.map((label) => (
            <Button key={label} size={30} kind={label === under.at(-1) ? "do" : "other"}>
              {label}
            </Button>
          ))}
        </div>
      )}
    </Post>
  );
}

export const ResSheet = () => (
  <main className="job-sheet stand-sheet">
    <header>
      <h2>Dashed until it happens</h2>
      <p>
        Every result has the same four states, whatever it is. A dashed edge means nothing has
        happened yet. A solid one means it is done.
      </p>
    </header>
    <div>
      {Object.values(WAYS).map((way) => (
        <h3 key={way}>{way}</h3>
      ))}
      {KINDS.flatMap((kind) =>
        (Object.keys(WAYS) as (keyof typeof WAYS)[]).map((is) => (
          <One key={`${kind.icon} ${is}`} icon={kind.icon} is={is} said={kind[is]} />
        )),
      )}
    </div>
  </main>
);
