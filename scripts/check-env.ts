// Run before `eve start`: a missing setting fails the deploy here, not in the middle of a conversation.
import { REQUIRED_ENV } from "#lib/env.ts";

const missing = REQUIRED_ENV.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Missing settings: ${missing.join(", ")}`);
  process.exit(1);
}
