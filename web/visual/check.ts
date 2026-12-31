// What a picture can't be compared for at another size: that nothing leaves its box or the window, and
// that no words are cut without a sign of it. It runs in the page, so it uses nothing of this file.
export function faults(): string[] {
  const found = new Map<string, string>();
  const nameOf = (el: Element) => {
    const kind = el.classList[0] ?? el.getAttribute("aria-label") ?? el.id;
    return `${el.localName}${kind ? `.${kind}` : ""}`;
  };
  const note = (el: Element, what: string, words = "") => {
    const line = `${what} in ${nameOf(el)}${words && `: “${words.trim().slice(0, 60)}”`}`;
    found.set(`${nameOf(el)} ${what.split(" ")[0]}`, line);
  };
  const px = (n: number) => `${Math.ceil(n)}px`;
  const [width, height] = [innerWidth, innerHeight];
  if (document.documentElement.scrollWidth > width)
    note(document.body, `scrolls ${px(document.documentElement.scrollWidth - width)} sideways`);

  /** What a box does with what is too wide or too high for it. */
  const cuts = (style: CSSStyleDeclaration, axis: "X" | "Y") => {
    const way = axis === "X" ? style.overflowX : style.overflowY;
    return way === "hidden" || way === "clip" ? "cut" : way === "visible" ? "shown" : "scrolls";
  };
  const isHidden = (el: Element) =>
    !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
    // Words for a screen reader alone.
    !!el.closest(".sr-only, [hidden], #stand-site");

  const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const el = node.parentElement;
    const said = node.textContent ?? "";
    if (!el || !said.trim() || /^(script|style|noscript)$/.test(el.localName) || isHidden(el))
      continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const at = range.getBoundingClientRect();
    if (!at.width || !at.height) continue;
    // The box of its own line, then every box around it until one that scrolls.
    let [isFirst, dots] = [true, false];
    let [scrollsX, scrollsY] = [false, false];
    for (let box: Element | null = el; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      if (style.display === "inline" || style.display === "contents") continue;
      const its = box.getBoundingClientRect();
      if (style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none") dots = true;
      const [x, y] = [cuts(style, "X"), cuts(style, "Y")];
      const wide = Math.max(at.right - its.right, its.left - at.left);
      const high = Math.max(at.bottom - its.bottom, its.top - at.top);
      const fades = style.maskImage !== "none";
      if (!scrollsX && wide > 1) {
        if (x === "cut" && !dots && !fades) note(box, `cuts ${px(wide)} of words`, said);
        else if (x === "shown" && isFirst) note(box, `words stick out ${px(wide)}`, said);
      }
      // A line's letters may be higher than the line.
      if (!scrollsY && high > at.height / 4 && y === "cut" && !dots && !fades)
        note(box, `cuts ${px(high)} of a line`, said);
      scrollsX ||= x === "scrolls" || (x === "cut" && wide > 1);
      scrollsY ||= y === "scrolls" || (y === "cut" && high > 1);
      isFirst = false;
      if (style.position === "fixed") break;
    }
    if (!scrollsX && (at.right > width + 1 || at.left < -1))
      note(el, `leaves the window by ${px(Math.max(at.right - width, -at.left))}`, said);
  }
  const PRESSED = "button, a[href], input, textarea, select, [role=button], [role=tab]";
  for (const el of document.querySelectorAll(PRESSED)) {
    if (isHidden(el)) continue;
    const at = el.getBoundingClientRect();
    if (!at.width || !at.height) continue;
    let scrolls = false;
    for (let box = el.parentElement; box; box = box.parentElement) {
      const style = getComputedStyle(box);
      scrolls ||= cuts(style, "X") !== "shown" || cuts(style, "Y") === "scrolls";
    }
    if (scrolls) continue;
    const out = Math.max(at.right - width, -at.left, at.bottom - height, -at.top);
    if (out > 1) note(el, `leaves the window by ${px(out)}`, el.textContent ?? "");
  }
  return [...found.values()];
}
