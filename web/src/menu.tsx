// The app's two menus, as the design canvas draws them (Menu): a short list of things to do, and a
// long list to search and pick one from. Each opens from what was pressed, and nothing dims.
import { Combobox } from "@base-ui/react/combobox";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Fragment, type ReactElement, useMemo, useState } from "react";
import { Icon, type IconName } from "./ui.tsx";

export type MenuItem = {
  id: string;
  name: string;
  /** Said quietly at the row's end: a shortcut, a time. */
  more?: string;
  /** One of ours, or an app's own logo. */
  icon?: IconName | ReactElement;
  ruleAbove?: boolean;
  /** Set on every row of a menu that picks one: whether it is this one now. */
  picked?: boolean;
  onPick(): void;
};

/** `trigger` is the button that opens it: pass a button element, and Base UI adds the rest. */
export function Menu(props: {
  label: string;
  trigger: ReactElement;
  items: readonly MenuItem[];
  /** A second pick under the first, with its own name above it. */
  also?: { name: string; items: readonly MenuItem[] };
  width: number;
  side?: "top" | "bottom" | "right";
  align?: "start" | "end";
}) {
  const row = (item: MenuItem) => (
    <Fragment key={item.id}>
      {item.ruleAbove && <BaseMenu.Separator className="menu-rule" />}
      <BaseMenu.Item
        className="menu-row"
        label={item.name}
        onClick={item.onPick}
        {...(item.picked !== undefined && {
          role: "menuitemradio",
          "aria-checked": item.picked,
        })}
      >
        {typeof item.icon === "string" ? <Icon name={item.icon} /> : item.icon}
        <span className="menu-name">{item.name}</span>
        {item.more && <span className="menu-more">{item.more}</span>}
        {item.picked && <Icon name="check" size={13} />}
      </BaseMenu.Item>
    </Fragment>
  );
  return (
    <BaseMenu.Root
      modal={false}
      // Opened by a key, one that picks starts on what is picked, as the long list does: a second
      // Enter then changes nothing.
      onItemHighlighted={(row, { reason }) => {
        if (reason !== "none") return;
        row?.closest("[role=menu]")?.querySelector<HTMLElement>("[aria-checked=true]")?.focus();
      }}
    >
      <BaseMenu.Trigger render={props.trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner
          className="popup"
          side={props.side}
          align={props.align ?? "end"}
          sideOffset={4}
        >
          <BaseMenu.Popup className="menu" style={{ width: props.width }} aria-label={props.label}>
            {props.items.map(row)}
            {props.also && (
              <>
                <BaseMenu.Separator className="menu-rule" />
                <BaseMenu.Group>
                  <BaseMenu.GroupLabel className="menu-heading">
                    {props.also.name}
                  </BaseMenu.GroupLabel>
                  {props.also.items.map(row)}
                </BaseMenu.Group>
              </>
            )}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  );
}

/** `value` is the id of the picked one; "" when nothing is picked yet. */
export function SearchMenu(props: {
  label: string;
  trigger: ReactElement;
  items: readonly { id: string; name: string; more?: string }[];
  value: string;
  onPick(id: string): void;
  width: number;
  side?: "top" | "bottom";
  align?: "start" | "end";
}) {
  const [byKeys, setByKeys] = useState(false);
  const items = useMemo(
    () =>
      Combobox.createItems(props.items, {
        getValue: (item) => item.id,
        getLabel: (item) => item.name,
      }),
    [props.items],
  );
  return (
    <Combobox.Root
      items={items}
      value={props.value || null}
      onValueChange={(id) => id && props.onPick(id)}
      onItemHighlighted={(_, { reason }) => setByKeys(reason === "keyboard")}
      autoHighlight
    >
      <Combobox.Trigger render={props.trigger} />
      <Combobox.Portal>
        <Combobox.Positioner
          className="popup"
          side={props.side ?? "top"}
          align={props.align ?? "end"}
          sideOffset={6}
        >
          <Combobox.Popup className="menu" style={{ width: props.width }} aria-label={props.label}>
            <div className="menu-search">
              <Icon name="search" />
              <Combobox.Input aria-label="Search" placeholder="Search" />
            </div>
            <div className="menu-rule" />
            <Combobox.Empty className="menu-none">Nothing found</Combobox.Empty>
            <Combobox.List className="menu-list" data-keys={byKeys || undefined}>
              {(item: (typeof props.items)[number]) => (
                <Combobox.Item key={item.id} value={item.id} className="menu-row">
                  <span className="menu-name">{item.name}</span>
                  {item.more && <span className="menu-more">{item.more}</span>}
                  {/* Kept on every row, so the times stand in one column. */}
                  <span className="menu-tick">
                    <Combobox.ItemIndicator>
                      <Icon name="check" size={13} />
                    </Combobox.ItemIndicator>
                  </span>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
