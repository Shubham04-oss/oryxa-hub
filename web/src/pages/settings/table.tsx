// The tables of Settings: they sort by the head that is pressed, and in a narrow page each row is two lines.
import { type ReactNode, type Ref, useState } from "react";
import { Face } from "../../parts/people.tsx";

export type Column<Row> = {
  /** Its head; "" over buttons. */
  name: string;
  /** What it sorts by. Without it the head is only a word. */
  by?: (row: Row) => string | number;
  /** It stands at the end, and the largest comes first. */
  isNumber?: boolean;
  cell(row: Row): ReactNode;
};

export function Table<Row extends { id: string }>(props: {
  label: string;
  /** Which one it is: its columns are as wide as `settings-team.css` says. */
  of: "members" | "invitations" | "removed" | "log" | "days" | "used";
  columns: readonly Column<NoInfer<Row>>[];
  rows: readonly Row[];
  /** What it says where there are none. */
  none?: string;
  ref?: Ref<HTMLTableElement>;
}) {
  const { columns, rows } = props;
  const [sort, setSort] = useState<{ column: string; up: boolean }>();
  const by = columns.find(({ name }) => name === sort?.column)?.by;
  const shown =
    by && sort
      ? rows.toSorted((a, b) => {
          const [x, y] = [by(a), by(b)];
          const order =
            typeof x === "number" && typeof y === "number"
              ? x - y
              : String(x).localeCompare(String(y));
          return sort.up ? order : -order;
        })
      : rows;
  return (
    <>
      <table className="set-table" data-of={props.of} aria-label={props.label} ref={props.ref}>
        <thead>
          <tr>
            {columns.map(({ name, by, isNumber }) => {
              const up = sort?.column === name ? sort.up : undefined;
              return (
                <th
                  key={name}
                  scope="col"
                  data-number={isNumber || undefined}
                  aria-sort={up === undefined ? undefined : up ? "ascending" : "descending"}
                >
                  {by ? (
                    <button
                      type="button"
                      className="set-sort"
                      onClick={() =>
                        setSort({ column: name, up: up === undefined ? !isNumber : !up })
                      }
                    >
                      {name}
                      {up !== undefined && <span aria-hidden="true">{up ? " ↑" : " ↓"}</span>}
                    </button>
                  ) : (
                    name
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            // So that the keyboard can go on at the first of those that were loaded.
            <tr key={row.id} tabIndex={-1}>
              {columns.map(({ name, isNumber, cell }) => (
                <td key={name} data-number={isNumber || undefined}>
                  {cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && props.none && <p className="set-table-none">{props.none}</p>}
    </>
  );
}

/** Someone in a table: their face, their name, and a line about them. */
export function Who(props: {
  name: string;
  line?: string;
  tone?: number;
  /** Not here yet, or not any more. */
  away?: boolean;
}) {
  return (
    <span className="set-who">
      <Face name={props.name} size={30} tone={props.tone} open={props.away} />
      <span className="set-who-words selectable">
        {props.name}
        {props.line && <span className="set-who-line">{props.line}</span>}
      </span>
    </span>
  );
}
