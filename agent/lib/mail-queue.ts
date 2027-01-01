// The queues that bring the events which become emails (docs/schema.md, section 5): one is read at once, one holds what
// waits for a yes for an hour, and one holds somebody new for a week, for what they are written in it.
import { type WorkosSettings, workosClient } from "#lib/auth.ts";
import { transaction } from "#lib/db.ts";
import { HubEvent } from "#lib/events.ts";
import { heldUntil, type Mailer, mailFor, nextFor } from "#lib/mail.ts";
import {
  errorName,
  type PollerOptions,
  queueRegion,
  type SchedulePollerHandle,
  startPoller,
} from "#lib/scheduler.ts";

/** Null unless the hub sends its own email and has its queues (`own_email`, docs/deploy.md). */
export function mailQueuesFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { urls: string[]; region: string } | null {
  const [mail, waits] = [env.HUB_MAIL_QUEUE_URL, env.HUB_WAITS_QUEUE_URL];
  if (!env.HUB_EMAIL_FROM || !mail || !waits) return null;
  const newcomers = env.HUB_NEWCOMERS_QUEUE_URL;
  const urls = [mail, waits, ...(newcomers ? [newcomers] : [])];
  return { urls, region: queueRegion(mail, env) };
}

// SQS holds a message for 12 hours from when it was taken, and refuses a second more: less the two minutes that
// the queue gives each try (infra/envs/dev/events.tf).
const LONGEST_S = 12 * 60 * 60 - 120;

const eventIn = (body = ""): HubEvent | undefined => {
  try {
    return HubEvent.safeParse(JSON.parse(body).detail).data;
  } catch {
    return undefined;
  }
};

/** Takes at most one event. Returns how many it is done with: one that is held, failed, or has more, comes again. */
export async function pollMailQueueOnce(
  {
    queueUrl,
    mailer,
    sqsClient,
    region,
    waitTimeSeconds = 20,
  }: Omit<PollerOptions, "provider"> & { mailer: Mailer },
  signal?: AbortSignal,
): Promise<number> {
  const {
    ChangeMessageVisibilityCommand,
    DeleteMessageCommand,
    ReceiveMessageCommand,
    SQSClient: Client,
  } = await import("@aws-sdk/client-sqs");
  const sqs = sqsClient ?? new Client({ region });
  // Throws while the database is away: an event taken then would lose one of its five tries.
  await transaction({ orgId: null, personId: null }, (query) => query("select 1"));
  const { Messages: [message] = [] } = await sqs.send(
    new ReceiveMessageCommand({
      ...{ QueueUrl: queueUrl, MaxNumberOfMessages: 1, WaitTimeSeconds: waitTimeSeconds },
    }),
    { abortSignal: signal },
  );
  if (!message) return 0;
  const event = eventIn(message.Body);
  if (!event) {
    // Left where it is: after its tries it is in the dead-letter queue, which has an alarm.
    console.error("mail: malformed event", { id: message.MessageId });
    return 0;
  }
  const its = { QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle };
  // Of its own, so that it is done also when the hub stops meanwhile.
  const soon = () => ({ abortSignal: AbortSignal.timeout(5_000) });
  try {
    // One time for all of it: a later one, once the email has gone, could be past what was still to come.
    const at = mailer.now?.() ?? new Date();
    const still = { ...mailer, now: () => at };
    const held = await heldUntil(event, still);
    if (!held) await mailFor(event, still);
    const until = held ?? nextFor(event, still);
    if (until) {
      const seconds = Math.ceil((until.getTime() - at.getTime()) / 1000);
      const VisibilityTimeout = Math.min(seconds, LONGEST_S);
      await sqs.send(new ChangeMessageVisibilityCommand({ ...its, VisibilityTimeout }), soon());
      return 0;
    }
    await sqs.send(new DeleteMessageCommand(its), soon());
    return 1;
  } catch (error) {
    console.error("mail: not sent", { id: event.id, error: errorName(error) });
    return 0;
  }
}

/** Reads them until it is stopped, one event at a time each. */
export function startMailPollers(
  { urls, region }: NonNullable<ReturnType<typeof mailQueuesFromEnv>>,
  settings: WorkosSettings,
): SchedulePollerHandle {
  const { webOrigin: origin, sessionSecret: secret } = settings;
  const mailer = { workos: workosClient(settings), origin, secret };
  const loops = urls.map((queueUrl) =>
    startPoller(
      { region },
      (sqsClient, signal) => pollMailQueueOnce({ queueUrl, region, mailer, sqsClient }, signal),
      (error) => console.error("mail: poll failed:", { error }),
    ),
  );
  return {
    async stop() {
      await Promise.all(loops.map((loop) => loop.stop()));
    },
  };
}
