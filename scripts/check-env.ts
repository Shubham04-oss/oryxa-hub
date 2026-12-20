// Run before `eve start`: a missing setting fails the deploy here, not in the middle of a conversation.
import { missingSettings } from "#lib/env.ts";

const missing = missingSettings();
if (missing.length > 0) {
  console.error(`Missing settings: ${missing.join(", ")}`);
  process.exit(1);
}
