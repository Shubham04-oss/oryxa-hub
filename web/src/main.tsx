import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Auth } from "./auth.tsx";
import { renew } from "./data/hub.ts";
import { isAppPath, router } from "./router.tsx";
import "@fontsource-variable/inter/index.css";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/frame.css";
import "./styles/chat.css";
import "./styles/settings.css";
import "./styles/sign-in.css";
import "./styles/pages.css";

// The Mac app's window adds " OryxaHubMac/<version>" to the user agent and hides its title bar:
// frame.css then leaves room for the window buttons and lets the header drag the window.
if (navigator.userAgent.includes("OryxaHubMac/")) document.documentElement.classList.add("mac-app");

// The Mac app's menu and its oryxa:// links send this (desktop/src/main.ts). Opening the page through
// the router's own history keeps Back, and closing Settings, returning to the page the person was on.
addEventListener("oryxa-hub:navigate", (event) => {
  const to = (event as CustomEvent<unknown>).detail;
  if (isAppPath(to)) router.history.push(to);
});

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
    <Auth>
      <RouterProvider router={router} />
    </Auth>
  </StrictMode>,
);
