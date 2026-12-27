// What the agent can use of its own on this hub, by the names the hub gives them (`builtIn` in
// agent/lib/hub-routes.ts).
import { hub } from "./hub.ts";

export const listTools = () =>
  hub<{ tools: readonly string[] }>("GET", "tools").then(({ tools }) => tools);
