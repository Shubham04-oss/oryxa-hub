// What a Mac app never does and a page in a window would: zoom, open a file that is dropped on it, take
// all its words into one selection. tokens.css has what CSS can settle.

const editable = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable=true]") !== null;

/** A pinch comes as a wheel with Ctrl, as the zoom of a mouse does. */
const noZoom = (event: WheelEvent) => event.ctrlKey && event.preventDefault();

/** What nobody here takes would open in place of the app. Only words may land in a field. */
const noStrangers = (event: DragEvent) => {
  if (event.defaultPrevented) return;
  if (editable(event.target) && !event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
};

/** ⌘A takes the message or the document that has the selection, never all that is on the screen. */
const selectOne = (event: KeyboardEvent) => {
  const plain = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
  if (!plain || event.key.toLowerCase() !== "a" || event.defaultPrevented) return;
  if (editable(event.target)) return;
  event.preventDefault();
  const selection = getSelection();
  const from = selection?.anchorNode;
  const words = (from instanceof Element ? from : from?.parentElement)?.closest(".selectable");
  if (words) selection?.selectAllChildren(words);
};

/** A press anywhere else lets a selection go, also where nothing can be selected. */
const letGo = (event: MouseEvent) => {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (!event.target.closest(".selectable, button, a, input, textarea")) {
    getSelection()?.removeAllRanges();
  }
};

/** There are no tabs here: with a key held or the wheel's button, a link of the app is still one. */
const sameWindow = (event: MouseEvent) => {
  const link =
    event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]");
  if (!link || link.origin !== location.origin || link.hasAttribute("download")) return;
  if (event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.button === 0) link.click();
};

/** What lies on the frost steps back while another window is in front, as the Mac's own does. */
const behind = () => document.documentElement.toggleAttribute("data-behind", !document.hasFocus());

/** Once, inside the Mac app only: a browser keeps its own ways. */
export function actNative(): () => void {
  const on = new AbortController();
  const { signal } = on;
  addEventListener("wheel", noZoom, { passive: false, signal });
  addEventListener("dragover", noStrangers, { signal });
  addEventListener("drop", noStrangers, { signal });
  addEventListener("keydown", selectOne, { signal });
  addEventListener("mousedown", letGo, { signal });
  // Before the router's own, which would leave such a press to the browser.
  addEventListener("click", sameWindow, { capture: true, signal });
  addEventListener("auxclick", sameWindow, { capture: true, signal });
  addEventListener("focus", behind, { signal });
  addEventListener("blur", behind, { signal });
  behind();
  return () => on.abort();
}
