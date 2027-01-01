// What opens from a button and floats, on frost: a short list of things to do, a long list to find and
// pick one in, the button that says what is picked, and a pop-over with more in it. Nothing dims.
import { Combobox } from "@base-ui/react/combobox";
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { Menu as BaseMenu } from "@base-ui/react/menu";
import { Popover as BasePopover } from "@base-ui/react/popover";
import {
  type ComponentProps,
  cloneElement,
  Fragment,
  type ReactElement,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import type { Side } from "./parts/tip.tsx";
import { useEdges } from "./room.ts";
import { Icon, type IconName } from "./ui.tsx";

export type MenuItem = {
  id: string;
  name: string;
  /** Under its name: what an agent does. Its row is as high as both. */
  line?: string;
  /** Said quietly at the row's end: a shortcut, a time. */
  more?: string;
  /** One of ours, or an app's own logo. */
  icon?: IconName | ReactElement;
  ruleAbove?: boolean;
  /** Set on every row of a menu that picks one: whether it is this one now. */
  picked?: boolean;
  onPick(): void;
};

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
      <span className="menu-name">
        {item.name}
        {item.line && <span className="menu-line cut">{item.line}</span>}
      </span>
      {item.more && <span className="menu-more">{item.more}</span>}
      {item.picked && <Icon name="check" pen={2.6} />}
    </BaseMenu.Item>
  </Fragment>
);

/** `trigger` is the button that opens it: pass a button element, and Base UI adds the rest. */
export function Menu(props: {
  label: string;
  trigger: ReactElement;
  items: readonly MenuItem[];
  /** A second pick under the first, with its own name above it. */
  also?: { name: string; items: readonly MenuItem[] };
  width: number;
  side?: Side;
  align?: "start" | "end";
  /** What it opens beside, where that is more than its button, and how far from it. */
  anchor?: () => Element | null;
  offset?: number;
  /** What has the keyboard once it is closed, if not its button; false for what has it then. */
  back?: () => HTMLElement | null | false;
  /** It picks one of many, so it scrolls after eight rows, as the long list does. */
  list?: boolean;
}) {
  const edges = useEdges(5);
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
          anchor={props.anchor}
          sideOffset={props.offset ?? 6}
          collisionPadding={edges}
        >
          <BaseMenu.Popup
            className="menu"
            data-list={props.list || undefined}
            finalFocus={props.back}
            style={{ width: props.width }}
            aria-label={props.label}
          >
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

/** The Mac’s own menu, at that place of the page, and what is picked in it. */
async function macMenu(items: readonly MenuItem[], at: { x: number; y: number }) {
  const rows = items.flatMap(({ id, name, ruleAbove }) => [
    ...(ruleAbove ? [{ separator: true } as const] : []),
    { id, label: name },
  ]);
  const picked = await window.thisMac?.menu?.(rows, at);
  items.find(({ id }) => id === picked)?.onPick();
}

/**
 * What can be done with a thing, by the right button on it. `trigger` is the thing itself. The Mac app from
 * 0.7.0 on shows the Mac's own menu, and everywhere else it is ours.
 */
export function ContextMenu(props: {
  label: string;
  trigger: ReactElement;
  items: readonly MenuItem[];
  width: number;
}) {
  if (window.thisMac?.menu)
    return cloneElement(props.trigger as ReactElement<ComponentProps<"button">>, {
      onContextMenu: (event) => {
        event.preventDefault();
        void macMenu(props.items, { x: event.clientX, y: event.clientY }).catch(() => undefined);
      },
    });
  return (
    <BaseContextMenu.Root>
      <BaseContextMenu.Trigger render={props.trigger} />
      <BaseMenu.Portal>
        <BaseContextMenu.Positioner className="popup">
          <BaseMenu.Popup className="menu" style={{ width: props.width }} aria-label={props.label}>
            {props.items.map(row)}
          </BaseMenu.Popup>
        </BaseContextMenu.Positioner>
      </BaseMenu.Portal>
    </BaseContextMenu.Root>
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
  // Nothing was pointed at, by the keys or the pointer, since it opened or more was typed.
  const [still, setStill] = useState(true);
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
      onItemHighlighted={(_, { reason }) => {
        setByKeys(reason === "keyboard");
        if (reason !== "none") setStill(false);
      }}
      onOpenChange={() => setStill(true)}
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
              <Combobox.Input
                aria-label="Find in the list"
                placeholder="Find"
                onInput={() => setStill(true)}
              />
            </div>
            <Combobox.Empty className="menu-none">Nothing found</Combobox.Empty>
            <Combobox.List
              className="menu-list"
              data-keys={byKeys || undefined}
              data-still={still || undefined}
            >
              {(item: (typeof props.items)[number]) => (
                <Combobox.Item key={item.id} value={item.id} className="menu-row">
                  <span className="menu-name">{item.name}</span>
                  {item.more && <span className="menu-more">{item.more}</span>}
                  {/* Kept on every row, so the times stand in one column. */}
                  <span className="menu-tick">
                    <Combobox.ItemIndicator>
                      <Icon name="check" pen={2.6} />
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

/** The button that says what is picked, with the menu to pick another. `find` for a long list. */
export function Select(props: {
  /** What is picked here: "Time zone". */
  label: string;
  value: string;
  options: readonly { id: string; name: string; more?: string }[];
  onPick(id: string): void;
  /** What it says while nothing is picked; its label where that is all there is to say. */
  none?: string;
  find?: boolean;
  width?: number;
  side?: "top" | "bottom";
  /** The edge that the menu shares with the button. */
  align?: "start" | "end";
  disabled?: boolean;
}) {
  const { label, value, options, onPick, width = 220, side = "bottom", align = "end" } = props;
  const name = options.find((option) => option.id === value)?.name ?? props.none ?? "";
  const trigger = (
    <button
      type="button"
      className="pick"
      aria-label={name ? `${label}: ${name}` : label}
      disabled={props.disabled}
    >
      <span className="cut">{name || label}</span>
      <Icon name="up-down" size={12} />
    </button>
  );
  if (props.find)
    return (
      <SearchMenu {...{ label, trigger, value, onPick, width, side, align }} items={options} />
    );
  return (
    <Menu
      {...{ label, trigger, width, side, align }}
      list
      items={options.map((option) => ({
        ...option,
        picked: option.id === value,
        onPick: () => onPick(option.id),
      }))}
    />
  );
}

/** A frosted pop-over with anything in it, for settings that are changed where they stand. */
export function Popover(props: {
  label: string;
  trigger: ReactElement;
  children: ReactNode;
  width: number;
  side?: Side;
  align?: "start" | "center" | "end";
  /** As a menu's. */
  anchor?: () => Element | null;
  offset?: number;
  back?: () => HTMLElement | null | false;
  /** For who opens it from elsewhere too; otherwise it opens itself. */
  open?: boolean;
  onOpenChange?(open: boolean): void;
}) {
  const edges = useEdges(8);
  return (
    <BasePopover.Root open={props.open} onOpenChange={props.onOpenChange}>
      <BasePopover.Trigger render={props.trigger} />
      <BasePopover.Portal>
        <BasePopover.Positioner
          className="popup"
          side={props.side ?? "bottom"}
          align={props.align ?? "start"}
          anchor={props.anchor}
          sideOffset={props.offset ?? 8}
          collisionPadding={edges}
        >
          <BasePopover.Popup
            className="pop"
            finalFocus={props.back}
            style={{ width: props.width }}
            aria-label={props.label}
          >
            {props.children}
          </BasePopover.Popup>
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  );
}
