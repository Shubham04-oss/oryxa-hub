import { activeTurn, openInteractions, turn } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";
import { type Person, personOf } from "#lib/auth-person.ts";
import {
  answersJob,
  endJob,
  endOf,
  endOfRest,
  handOverSoon,
  heardOf,
  isOfJob,
  isPosted,
  isStopped,
  JOB,
  jobAsks,
  jobBegan,
  LOST,
  lastOf,
  moveOnSoon,
  pausedHandOver,
  planOf,
  restCame,
  settleHandOver,
  TAKES,
} from "#lib/job.ts";
import { HANDS_OVER } from "#lib/permission.ts";
import { isLateAnswer } from "#lib/session-view.ts";

/** As its person. A hook that throws fails the turn; what is missing here `checkJobs` finds. Ids only. */
async function keep(ctx: HookContext, work: (person: Person, session: string) => Promise<unknown>) {
  try {
    const person = personOf(ctx.session.auth.current);
    if (person) await work(person, ctx.session.id);
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.error("job not kept", { session: ctx.session.id, error: name });
  }
}

/**
 * When each session was last written down as heard of: a turn can have many events at once. `*` gets none
 * for single words, which is right here: the hub's own sign that it still waits for the Mac is one.
 */
// ponytail: in memory, one short entry for each session until the hub restarts.
const heard = new Map<string, number>();
const HEARD_MS = 60_000;

const asks = (ctx: HookContext) =>
  keep(ctx, async (person, session) => {
    const waits = openInteractions(ctx.view).some(({ answer }) => answer === undefined);
    const now = await jobAsks(person, session, waits);
    if (waits && now.length) moveOnSoon(person);
  });

// How a job stands, as eve says it, and what the chat that asked for it is told (agent/lib/job.ts).
export default defineHook({
  events: {
    "turn.started": ({ data: { turnId } }, ctx) =>
      keep(ctx, async (person, session) => {
        const { view } = ctx;
        if (isLateAnswer(view, turnId) || isPosted(view, turnId)) return;
        const given = turn(view, turnId)?.metadata;
        if (given?.[JOB] !== undefined) {
          const isTimed = ctx.session.schedule !== undefined;
          const began = await jobBegan(person, session, isTimed, given[TAKES]);
          // Stopped after it was sent, and before eve took it up.
          // ponytail: when it was told to go on by then too, this step runs to its end, and the new one after
          // it: eve joins the two only while both wait.
          if (!began.length && (await isStopped(person, session))) ctx.cancel("stopped");
          return;
        }
        // Kept on the turn, so that its end is known for the job's after a restart too.
        if (await answersJob(person, session)) ctx.emitData(JOB, true);
      }),
    "interaction.opened": (_event, ctx) => asks(ctx),
    "interaction.settled": (_event, ctx) => asks(ctx),
    "response.admitted": (_event, ctx) => asks(ctx),
    "turn.settled": ({ data: { turnId } }, ctx) =>
      keep(ctx, async (person, session) => {
        const { view } = ctx;
        const over = turn(view, turnId);
        if (!over || isLateAnswer(view, turnId)) return;
        const end = endOf(view, turnId);
        const batch = over.metadata?.[HANDS_OVER];
        const auth = ctx.session.auth.current;
        const restFor = auth?.attributes.mac_rest_for;
        /** The plan that has just answered them, which can also tell what was tried before. */
        let theirs: ReturnType<typeof planOf>;
        if (isPosted(view, turnId)) {
          // One that came too late was dropped, and is nobody's rest.
          if (typeof restFor === "string" && end.state !== "stopped") {
            const words = lastOf(view, turnId);
            const paused = await pausedHandOver(person, session);
            if (paused) await settleHandOver(person, paused, endOfRest(words));
            await restCame(person, session, restFor, words);
          }
        } else if (typeof batch === "string") await settleHandOver(person, batch, end);
        else if (isOfJob(view, over)) await endJob(person, session, turnId, end);
        else {
          // They went on without the rest of a reply that told them, which is dropped for that.
          const paused = await pausedHandOver(person, session);
          if (paused) await settleHandOver(person, paused, LOST);
          if (end.state === "done") theirs = planOf(auth);
        }
        handOverSoon(person, session, theirs);
      }),
    "*": (_event, ctx) => {
      const now = Date.now();
      if (now - (heard.get(ctx.session.id) ?? 0) < HEARD_MS) return;
      heard.set(ctx.session.id, now);
      return keep(ctx, async (person, session) => {
        if ((await heardOf(person, session)).length) return;
        // A hub that went down in the middle of a stop had not told eve, which goes on with it.
        const going = activeTurn(ctx.view);
        if (going && isOfJob(ctx.view, going) && (await isStopped(person, session)))
          ctx.cancel("stopped");
      });
    },
  },
});
