// Settings → You: who they are to their agents, the hours those work around, and the look of the app.
import { DayBand, type Edits, HoursPick, NotKept, ZonePick } from "../../day.tsx";
import { useLook } from "../../look.ts";
import { Segments } from "../../parts/controls.tsx";
import type { Load } from "../../ui.tsx";
import { Loaded } from "../../ui.tsx";
import { Block, Page, Row, RowField } from "./parts.tsx";

/** The hub's own limit. */
const LONGEST = 100;

export function YouPage(props: {
  person: string;
  load: Load<unknown>;
  retry(): void;
  edits: Edits;
}) {
  const { shown, show, settle } = props.edits;
  const { look, pick } = useLook(props.person);
  /** Leaving it saves it, and so does Enter. */
  const field = (key: "name" | "title", label: string) =>
    ({
      ...{ label, maxLength: LONGEST, value: shown?.[key] ?? "" },
      onChange: ({ target }: { target: HTMLInputElement }) => show({ [key]: target.value }),
      onBlur: settle,
      onKeyDown: ({ key }: { key: string }) => key === "Enter" && settle(),
    }) as const;
  return (
    <Page drawing="person" title="You" line="Who you are, and the hours your agents work around.">
      <Loaded load={props.load} retry={props.retry}>
        {() => {
          if (!shown) return null;
          const edits = { ...props.edits, shown };
          return (
            <>
              <Block head="Profile">
                <Row name="Name">
                  <RowField {...field("name", "Name")} />
                </Row>
                {/* An older hub has no place for it. */}
                {shown.title !== undefined && (
                  <Row name="What you do">
                    <RowField
                      {...field("title", "What you do")}
                      placeholder="Product design, for example"
                    />
                  </Row>
                )}
              </Block>
              <Block head="Your day">
                <DayBand edits={edits} />
                <Row name="Work" line="Your agents plan around these hours" wide>
                  <HoursPick edits={edits} of="work" />
                </Row>
                <Row name="Quiet" line="Nothing rings then" wide>
                  <HoursPick edits={edits} of="quiet" side="top" />
                </Row>
                <Row name="Time zone">
                  <ZonePick edits={edits} />
                </Row>
              </Block>
            </>
          );
        }}
      </Loaded>
      {pick && (
        <Block head="Look">
          <Row name="Appearance" wide>
            <Segments
              label="Appearance"
              value={look}
              options={[
                { id: "light", name: "Light" },
                { id: "dark", name: "Dark" },
                { id: "mac", name: "As the Mac" },
              ]}
              onPick={pick}
            />
          </Row>
        </Block>
      )}
      <NotKept edits={props.edits} />
    </Page>
  );
}
