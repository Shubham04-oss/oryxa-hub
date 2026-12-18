import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Auth } from "./auth.tsx";
import { router } from "./router.tsx";
import "./tokens.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");

createRoot(root).render(
  <StrictMode>
    <Auth>
      <RouterProvider router={router} />
    </Auth>
  </StrictMode>,
);
