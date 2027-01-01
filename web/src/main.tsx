import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Auth } from "./auth.tsx";
import { renew } from "./data/hub.ts";
import { isMacApp, isOldMac } from "./data/this-mac.ts";
import { followLook } from "./look.ts";
import { actNative } from "./native.ts";
import { StampInks } from "./parts/stamp.tsx";
import { Toasts } from "./parts/toast.tsx";
import { openAppPath, router } from "./router.tsx";
import "@fontsource-variable/inter/index.css";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/parts.css";
import "./styles/frame.css";
import "./styles/tools.css";
import "./styles/agent.css";
import "./styles/times.css";
import "./styles/chat.css";
import "./styles/code.css";
import "./styles/jobs.css";
import "./styles/box.css";
import "./styles/results.css";
import "./styles/asked.css";
import "./styles/shared.css";
import "./styles/settings.css";
import "./styles/settings-team.css";
import "./styles/sign-in.css";
import "./styles/people.css";
import "./styles/home.css";
import "./styles/find.css";
import "./styles/menu-bar.css";

// The Mac app's window adds " OryxaHubMac/<version>" to the user agent and hides its title bar:
// frame.css then lets the strip along the top drag the window, and the page leaves room for the window buttons.
if (navigator.userAgent.includes("OryxaHubMac/")) document.documentElement.classList.add("mac-app");
if (isOldMac()) document.documentElement.classList.add("mac-old");

followLook();
if (isMacApp()) actNative();

// The Mac app's menu and its oryxa:// links send this (desktop/src/main.ts).
addEventListener("oryxa-hub:navigate", (event) =>
  openAppPath((event as CustomEvent<unknown>).detail),
);

// The Mac app reads the hub with this page's sign-in, and asks here when that needs renewing, so
// there is never a second renewal at once.
addEventListener("oryxa-hub:renew", (event) => {
  const { detail: done } = event as CustomEvent<(renewed: boolean) => void>;
  renew().then(done, () => done(false));
});

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <StampInks />
    <Auth>
      <RouterProvider router={router} />
    </Auth>
    <Toasts />
  </StrictMode>,
);
