/**
 * What the Mac apps 0.5.1 and 0.6.0 run in this app's page for a new chat, from the menu bar, the Dock and
 * Quick ask, letter by letter (desktop/src/tray.ts at cc4b6b0). They are on people's Macs as they are, so the
 * page has to have what this looks for. `opened`: in a window that was not there before.
 */
export const oldNewChat = (origin: string, opened = false) => `(() => {
  if (location.origin !== ${JSON.stringify(origin)}) throw new Error("not the web app");
  const box = () => location.pathname.startsWith("/chat/") &&
    document.querySelector(".chat[data-new] .composer textarea:enabled");
  if (!${opened} && !box()) dispatchEvent(new CustomEvent("oryxa-hub:navigate", { detail: "/" }));
  let tries = 0;
  const focus = () => {
    if (box()) box().focus();
    else if (tries++ < 100) setTimeout(focus, 50);
  };
  focus();
})()`;
