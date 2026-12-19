import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Auth } from "./auth.tsx";
import { router } from "./router.tsx";
import "./tokens.css";

// The Mac app's window adds " OryxaHubMac/<version>" to the user agent and hides its title bar:
// tokens.css then leaves room for the window buttons and lets the header drag the window.
if (navigator.userAgent.includes("OryxaHubMac/")) document.documentElement.classList.add("mac-app");

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <Auth>
      <RouterProvider router={router} />
    </Auth>
  </StrictMode>,
);
