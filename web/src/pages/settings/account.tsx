// Settings → Account: who they are to their team, the way out, and what the app has of theirs in one file.
import type { Person } from "../../auth.tsx";
import { Face } from "../../parts/people.tsx";
import { Button, type Load, Loaded } from "../../ui.tsx";
import { roleLabel } from "../team.tsx";
import { Block, Page, Row, RowWrong, Value } from "./parts.tsx";

export function AccountPage(props: {
  person?: Person;
  name: string;
  load: Load<unknown>;
  retry(): void;
  signOutFailed?: boolean;
  onSignOut(): void;
  onExport(): void;
}) {
  const { person, name } = props;
  const email = person?.email ?? "Stand-in person";
  return (
    <Page drawing="key" title="Account" line="Who you are to your team.">
      <Block label="You">
        <Row
          finds="Sign out"
          lead={<Face name={name || email} size={30} tone={0} />}
          name={name || email}
          line={name && <span className="selectable">{email}</span>}
          wrong={props.signOutFailed && <RowWrong>Could not sign out. Try again.</RowWrong>}
        >
          <Button kind="quiet" size={32} onClick={props.onSignOut}>
            Sign out
          </Button>
        </Row>
        <Row name="Team">
          <Value>{person?.organizationName}</Value>
        </Row>
        <Row name="Your role">
          <Value>{person?.role && roleLabel(person.role)}</Value>
        </Row>
      </Block>
      <Loaded load={props.load} retry={props.retry}>
        {() => (
          <Block head="Your data">
            {/* ponytail: only what this window holds, until the hub can export the rest (ORY-377). */}
            <Row name="Export" line="Your settings, in one file.">
              <Button kind="quiet" size={32} onClick={props.onExport}>
                Export
              </Button>
            </Row>
          </Block>
        )}
      </Loaded>
    </Page>
  );
}
