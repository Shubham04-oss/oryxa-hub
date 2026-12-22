import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Auth } from "./auth.tsx";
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

// The Mac app's menu sends this (desktop/src/main.ts). Opening the page through the router's own
// history keeps Back, and closing Settings, returning to the page the person was on.
addEventListener("oryxa-hub:navigate", (event) => {
  const to = (event as CustomEvent<unknown>).detail;
  if (isAppPath(to)) router.history.push(to);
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
