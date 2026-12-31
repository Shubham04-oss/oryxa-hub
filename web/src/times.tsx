// Reminders and routines: what comes by itself. ponytail: only the list; the drawn tool (ToolTimes,
// ToolTimesRoutines, ToolTimesAdd), with its two tabs, switches and adding one, is for who builds the tools.
import { listSchedules, type Timed } from "./data/schedules.ts";
import { ToolSheet } from "./panel.tsx";
import { CardRow } from "./parts/cards.tsx";
import { Empty, Loaded, useFresh } from "./ui.tsx";

const whenOf = ({ days, time, on }: Timed) => (on ? `${days} at ${time}` : "Off");

export function Times(_: { timeZone?: string }) {
  const [load, retry] = useFresh(listSchedules);
  return (
    <ToolSheet title="Reminders and routines">
      <Loaded load={load} retry={retry}>
        {({ schedules }) =>
          schedules.length ? (
            <div className="card">
              {schedules.map((one) => (
                <CardRow key={one.id} name={one.text} line={whenOf(one)} />
              ))}
            </div>
          ) : (
            <Empty>Nothing comes by itself yet. Ask your agent for a reminder.</Empty>
          )
        }
      </Loaded>
    </ToolSheet>
  );
}
