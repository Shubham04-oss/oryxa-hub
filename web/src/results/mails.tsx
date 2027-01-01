// What in the person's mail needs them: a card for each, with whom it is from and what it wants, and under
// them how many can wait. The agent writes it as a `mail` block in its reply (data/mails.ts).
import { useContext, useId, useState } from "react";
import { type Mail, mailsIn, saysOf } from "../data/mails.ts";
import type { TeamMember } from "../data/team.ts";
import { initial } from "../parts/people.tsx";
import { Paper } from "../parts/stamp.tsx";
import { useShared } from "../shared.tsx";
import { Button, Icon } from "../ui.tsx";
import { AroundIt } from "./result.tsx";

/** Whoever writes picks the name that it is from, so only the address says that it is a teammate. */
const mateOf = ({ address }: Mail, team: readonly TeamMember[]) =>
  address && team.find(({ email }) => email?.toLowerCase() === address.toLowerCase());

/** From a stranger who is called as one of the team is: then the address stands there. */
const passesFor = (mail: Mail, team: readonly TeamMember[]) => {
  const its = mail.from.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return (
    !!mail.address &&
    !mateOf(mail, team) &&
    team.some(({ displayName }) => its.includes(displayName.toLowerCase().split(/\s/, 1)[0]))
  );
};

export function Mails({ raw, coming }: { raw: string; coming?: boolean }) {
  const { write } = useContext(AroundIt);
  const { team = [] } = useShared();
  const [open, setOpen] = useState(false);
  const moreId = useId();
  const found = mailsIn(raw);
  // While it is still being written there is nothing to read yet, and nothing jumps once there is.
  if (!found && coming) return <div className="mails-coming" aria-hidden="true" />;
  if (!found) return <pre>{raw}</pre>;
  const { mails, rest } = found;
  return (
    <section aria-label="Mail that needs you">
      <ul className="mails">
        {mails.map((mail, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two mails can say the same.
          <li key={index} className="mail">
            <header>
              <div>
                <p className="mail-from cut">{mail.from}</p>
                {passesFor(mail, team) && <p className="mail-address">{mail.address}</p>}
                {mail.at && <p className="mail-at">{mail.at}</p>}
              </div>
              <Paper size="s" tint={mateOf(mail, team) ? 1 : "none"}>
                <span className="stamp-inner mail-letter">{initial(mail.from)}</span>
              </Paper>
            </header>
            <p className="mail-needs selectable">{mail.needs}</p>
            {(write || mail.by) && (
              <footer>
                {write && (
                  <Button
                    kind={index ? "quiet" : "do"}
                    size={34}
                    aria-label={`${mail.act === "answer" ? "Answer" : "Look at the mail from"} ${mail.from}`}
                    onClick={() => write(saysOf(mail))}
                  >
                    {mail.act === "answer" ? "Answer" : "Look"}
                  </Button>
                )}
                {mail.by && <span className="mail-by cut">{mail.by}</span>}
              </footer>
            )}
          </li>
        ))}
      </ul>
      {rest && (
        <div className="mails-rest">
          {rest.what ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={moreId}
              onClick={() => setOpen(!open)}
            >
              <span>{rest.count} more can wait</span>
              <Icon name="chevron" size={14} pen={2.2} />
            </button>
          ) : (
            <p className="mails-count">{rest.count} more can wait</p>
          )}
          {open && (
            <p id={moreId} className="mails-what">
              {rest.what}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
