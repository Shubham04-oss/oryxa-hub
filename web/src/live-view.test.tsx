// The live picture's connection to Amazon's player (web/src/live-view.tsx), with the player faked:
// it can only draw in a real page.
import { describe, expect, it, vi } from "vitest";

type Callbacks = { error: () => void; success: (auth: unknown, sessions: unknown[]) => void };
const player = vi.hoisted(() => ({
  signIn: (_callbacks: Callbacks) => {},
  connected: vi.fn(),
}));
vi.mock("dcv", () => ({
  default: {
    LogLevel: { WARN: 3 },
    setLogLevel: () => {},
    authenticate: (_url: string, callbacks: Callbacks) => player.signIn(callbacks),
    connect: () => {
      player.connected();
      return Promise.resolve({ disconnect: () => {}, requestDisplayLayout: () => undefined });
    },
  },
}));
const { play } = await import("./live-view.tsx");

const URL_ = "https://bedrock-agentcore.ap-south-1.amazonaws.com/live-view?X-Amz-Signature=s";
const session = { sessionId: "s1", authToken: "t1" };

describe("the live picture", () => {
  it("stays when the player reports its sign-in closing after it signed in, as AWS's does", async () => {
    // What the real player did against AWS on 22 Dec: success, then error 10.
    player.signIn = ({ success, error }) => {
      success(undefined, [session]);
      error();
    };
    const lost = vi.fn();
    play(URL_, "https://hub.example", lost);
    await Promise.resolve();
    expect(player.connected).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
  });

  it("is lost when signing in fails", () => {
    player.signIn = ({ error }) => error();
    const lost = vi.fn();
    play(URL_, "https://hub.example", lost);
    expect(lost).toHaveBeenCalledOnce();
  });
});
