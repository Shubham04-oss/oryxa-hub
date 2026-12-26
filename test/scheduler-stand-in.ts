// In-memory stand-in for AWS EventBridge Scheduler + SQS FIFO (ORY-364).
// Validates AWS 6-field cron / at(...) expressions, SqsParameters.MessageGroupId, SHA-256
// content-based FIFO deduplication, and DLQ redrive after 5 failed receives. No test calls AWS.
import { createHash, randomUUID } from "node:crypto";
import type {
  CreateScheduleCommandInput,
  DeleteScheduleCommandInput,
  GetScheduleCommandInput,
  UpdateScheduleCommandInput,
} from "@aws-sdk/client-scheduler";
import type { DeleteMessageCommandInput, ReceiveMessageCommandInput } from "@aws-sdk/client-sqs";
import type { SchedulerSdkClient, SchedulerSettings, SqsSdkClient } from "#lib/scheduler.ts";

export type StoredAwsSchedule = {
  Name: string;
  GroupName: string;
  ScheduleExpression: string;
  ScheduleExpressionTimezone: string;
  State: "ENABLED" | "DISABLED";
  FlexibleTimeWindow: { Mode: "OFF" | "FLEXIBLE"; MaximumWindowInMinutes?: number };
  ActionAfterCompletion?: "NONE" | "DELETE";
  Description?: string;
  StartDate?: Date;
  EndDate?: Date;
  KmsKeyArn?: string;
  Target: {
    Arn: string;
    RoleArn: string;
    Input?: string;
    SqsParameters?: { MessageGroupId?: string };
  };
};

export type StandInSqsMessage = {
  messageId: string;
  body: string;
  groupId: string;
  dedupId: string;
  receiveCount: number;
  inFlight: boolean;
  receiptHandle: string | null;
};

const AWS_AT = /^at\((\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\)$/;
const AWS_CRON = /^cron\(([^)]+)\)$/;

function validateAwsCronField(field: string, min: number, max: number, label: string): void {
  if (!field) throw awsError("ValidationException", `Empty AWS cron ${label}`);
  for (const part of field.split(",")) {
    const slash = part.split("/");
    if (slash.length > 2) throw awsError("ValidationException", `Bad AWS cron ${label}: ${part}`);
    const [base, stepRaw] = slash;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw) || Number(stepRaw) < 1) {
        throw awsError("ValidationException", `Bad AWS cron ${label} step: ${stepRaw}`);
      }
    }
    if (base === "*") continue;
    const dash = (base ?? "").split("-");
    if (dash.length > 2) throw awsError("ValidationException", `Bad AWS cron ${label}: ${part}`);
    const values = dash.map((token) => {
      if (!/^\d+$/.test(token)) {
        throw awsError("ValidationException", `Non-numeric AWS cron ${label}: ${token}`);
      }
      const n = Number(token);
      if (n < min || n > max) {
        throw awsError("ValidationException", `Out-of-range AWS cron ${label}: ${token}`);
      }
      return n;
    });
    if (values.length === 2 && (values[0] as number) > (values[1] as number)) {
      throw awsError("ValidationException", `Inverted AWS cron ${label}: ${base}`);
    }
  }
}

/** Validates an AWS EventBridge Scheduler expression (6-field cron with `?` rule, or `at(...)`). */
export function validateAwsScheduleExpression(expression: string | undefined): void {
  if (!expression) throw awsError("ValidationException", "ScheduleExpression is required");
  if (AWS_AT.test(expression)) return;
  const cronMatch = AWS_CRON.exec(expression);
  if (!cronMatch?.[1]) {
    throw awsError("ValidationException", `Unsupported ScheduleExpression: ${expression}`);
  }
  const fields = cronMatch[1].trim().split(/\s+/);
  if (fields.length !== 6) {
    throw awsError(
      "ValidationException",
      `AWS EventBridge Scheduler cron must have 6 fields; got ${fields.length}`,
    );
  }
  const [minute, hour, dom, month, dow, year] = fields as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  // AWS strictly requires exactly one of day-of-month or day-of-week to be `?`.
  if ((dom === "?") === (dow === "?")) {
    throw awsError(
      "ValidationException",
      "AWS EventBridge Scheduler cron requires '?' in exactly one of day-of-month or day-of-week",
    );
  }
  validateAwsCronField(minute, 0, 59, "minute");
  validateAwsCronField(hour, 0, 23, "hour");
  if (dom !== "?") validateAwsCronField(dom, 1, 31, "day-of-month");
  validateAwsCronField(month, 1, 12, "month");
  // AWS EventBridge Scheduler uses 1=SUN..7=SAT.
  if (dow !== "?") validateAwsCronField(dow, 1, 7, "day-of-week");
  if (year !== "*") validateAwsCronField(year, 1970, 2199, "year");
}

function awsError(name: string, message: string, httpStatusCode = 400): Error {
  return Object.assign(new Error(message), { name, $metadata: { httpStatusCode } });
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * In-memory stand-in implementing AWS EventBridge Scheduler + SQS FIFO semantics:
 * - Strict 6-field AWS cron / `at(...)` validation
 * - Mandatory `SqsParameters.MessageGroupId` for `.fifo` queues
 * - SHA-256 content-based deduplication on SQS FIFO enqueue
 * - Visibility release + DLQ redrive after `maxReceiveCount` (default 5) failed receives
 */
export class SchedulerStandIn {
  readonly settings: SchedulerSettings;
  readonly maxReceiveCount: number;
  readonly schedules = new Map<string, StoredAwsSchedule>();
  readonly queue: StandInSqsMessage[] = [];
  readonly dlq: StandInSqsMessage[] = [];
  readonly seenDedup = new Set<string>();
  readonly calls: string[] = [];

  constructor(options?: {
    groupName?: string;
    region?: string;
    maxReceiveCount?: number;
  }) {
    const region = options?.region ?? "ap-south-1";
    const groupName = options?.groupName ?? "oryxa-hub-test";
    this.maxReceiveCount = options?.maxReceiveCount ?? 5;
    this.settings = {
      groupName,
      region,
      queueArn: `arn:aws:sqs:${region}:000000000000:${groupName}-schedules.fifo`,
      queueUrl: `https://sqs.${region}.amazonaws.com/000000000000/${groupName}-schedules.fifo`,
      roleArn: `arn:aws:iam::000000000000:role/${groupName}-scheduler-delivery`,
    };
  }

  private key(groupName: string | undefined, name: string | undefined): string {
    const group = groupName ?? "default";
    if (!name) throw awsError("ValidationException", "Name is required");
    if (group !== this.settings.groupName) {
      throw awsError("ResourceNotFoundException", `Group ${group} not found`, 404);
    }
    return `${group}:${name}`;
  }

  private validateScheduleInput(
    input: CreateScheduleCommandInput | UpdateScheduleCommandInput,
  ): StoredAwsSchedule {
    if (!input.Name || input.Name.length > 64) {
      throw awsError("ValidationException", "Name must be 1..64 characters");
    }
    validateAwsScheduleExpression(input.ScheduleExpression);
    if (!input.FlexibleTimeWindow?.Mode) {
      throw awsError("ValidationException", "FlexibleTimeWindow is required");
    }
    if (
      input.FlexibleTimeWindow.Mode === "FLEXIBLE" &&
      (!input.FlexibleTimeWindow.MaximumWindowInMinutes ||
        input.FlexibleTimeWindow.MaximumWindowInMinutes < 1 ||
        input.FlexibleTimeWindow.MaximumWindowInMinutes > 15)
    ) {
      throw awsError("ValidationException", "MaximumWindowInMinutes must be 1..15");
    }
    const target = input.Target;
    if (!target?.Arn || !target.RoleArn) {
      throw awsError("ValidationException", "Target.Arn and Target.RoleArn are required");
    }
    if (target.Arn !== this.settings.queueArn) {
      throw awsError("ValidationException", `Unexpected Target.Arn: ${target.Arn}`);
    }
    if (target.RoleArn !== this.settings.roleArn) {
      throw awsError("ValidationException", `Unexpected Target.RoleArn: ${target.RoleArn}`);
    }
    if (target.Arn.endsWith(".fifo") && !target.SqsParameters?.MessageGroupId) {
      throw awsError(
        "ValidationException",
        "FIFO queue target requires SqsParameters.MessageGroupId",
      );
    }
    return {
      Name: input.Name,
      GroupName: input.GroupName ?? "default",
      ScheduleExpression: input.ScheduleExpression as string,
      ScheduleExpressionTimezone: input.ScheduleExpressionTimezone ?? "UTC",
      State: input.State === "DISABLED" ? "DISABLED" : "ENABLED",
      FlexibleTimeWindow: {
        Mode: input.FlexibleTimeWindow.Mode === "FLEXIBLE" ? "FLEXIBLE" : "OFF",
        ...(input.FlexibleTimeWindow.MaximumWindowInMinutes !== undefined
          ? { MaximumWindowInMinutes: input.FlexibleTimeWindow.MaximumWindowInMinutes }
          : {}),
      },
      ...(input.ActionAfterCompletion
        ? { ActionAfterCompletion: input.ActionAfterCompletion }
        : {}),
      ...(input.Description ? { Description: input.Description } : {}),
      ...(input.StartDate ? { StartDate: input.StartDate } : {}),
      ...(input.EndDate ? { EndDate: input.EndDate } : {}),
      ...(input.KmsKeyArn ? { KmsKeyArn: input.KmsKeyArn } : {}),
      Target: {
        Arn: target.Arn,
        RoleArn: target.RoleArn,
        ...(target.Input !== undefined ? { Input: target.Input } : {}),
        ...(target.SqsParameters ? { SqsParameters: { ...target.SqsParameters } } : {}),
      },
    };
  }

  /** EventBridge Scheduler SDK stand-in client. */
  readonly schedulerClient: SchedulerSdkClient = {
    send: (async (command: { constructor: { name: string }; input: unknown }) => {
      const cmd = command.constructor.name;
      this.calls.push(cmd);
      if (cmd === "CreateScheduleCommand") {
        const input = command.input as CreateScheduleCommandInput;
        const k = this.key(input.GroupName, input.Name);
        if (this.schedules.has(k)) {
          throw awsError("ConflictException", `Schedule ${input.Name} already exists`, 409);
        }
        const stored = this.validateScheduleInput(input);
        this.schedules.set(k, stored);
        return {
          ScheduleArn: `arn:aws:scheduler:${this.settings.region}:000000000000:schedule/${stored.GroupName}/${stored.Name}`,
        };
      }
      if (cmd === "GetScheduleCommand") {
        const input = command.input as GetScheduleCommandInput;
        const stored = this.schedules.get(this.key(input.GroupName, input.Name));
        if (!stored) {
          throw awsError("ResourceNotFoundException", `Schedule ${input.Name} not found`, 404);
        }
        return {
          ...stored,
          Arn: `arn:aws:scheduler:${this.settings.region}:000000000000:schedule/${stored.GroupName}/${stored.Name}`,
        };
      }
      if (cmd === "UpdateScheduleCommand") {
        const input = command.input as UpdateScheduleCommandInput;
        const k = this.key(input.GroupName, input.Name);
        if (!this.schedules.has(k)) {
          throw awsError("ResourceNotFoundException", `Schedule ${input.Name} not found`, 404);
        }
        const stored = this.validateScheduleInput(input);
        this.schedules.set(k, stored);
        return {
          ScheduleArn: `arn:aws:scheduler:${this.settings.region}:000000000000:schedule/${stored.GroupName}/${stored.Name}`,
        };
      }
      if (cmd === "DeleteScheduleCommand") {
        const input = command.input as DeleteScheduleCommandInput;
        const k = this.key(input.GroupName, input.Name);
        if (!this.schedules.delete(k)) {
          throw awsError("ResourceNotFoundException", `Schedule ${input.Name} not found`, 404);
        }
        return {};
      }
      throw awsError("UnknownCommand", `Unsupported scheduler command: ${cmd}`);
    }) as SchedulerSdkClient["send"],
  };

  /** SQS FIFO SDK stand-in client. */
  readonly sqsClient: SqsSdkClient = {
    send: (async (command: { constructor: { name: string }; input: unknown }) => {
      const cmd = command.constructor.name;
      this.calls.push(cmd);
      if (cmd === "ReceiveMessageCommand") {
        const input = command.input as ReceiveMessageCommandInput;
        if (input.QueueUrl !== this.settings.queueUrl) {
          throw awsError("QueueDoesNotExist", `Unknown queue ${input.QueueUrl}`, 400);
        }
        const max = input.MaxNumberOfMessages ?? 1;
        const out = [];
        for (const msg of this.queue) {
          if (out.length >= max) break;
          if (msg.inFlight) continue;
          msg.inFlight = true;
          msg.receiveCount += 1;
          msg.receiptHandle = `rh_${randomUUID()}`;
          out.push({
            MessageId: msg.messageId,
            ReceiptHandle: msg.receiptHandle,
            Body: msg.body,
          });
        }
        return { Messages: out };
      }
      if (cmd === "DeleteMessageCommand") {
        const input = command.input as DeleteMessageCommandInput;
        if (input.QueueUrl !== this.settings.queueUrl) {
          throw awsError("QueueDoesNotExist", `Unknown queue ${input.QueueUrl}`, 400);
        }
        const idx = this.queue.findIndex((m) => m.receiptHandle === input.ReceiptHandle);
        if (idx >= 0) this.queue.splice(idx, 1);
        return {};
      }
      throw awsError("UnknownCommand", `Unsupported SQS command: ${cmd}`);
    }) as SqsSdkClient["send"],
  };

  /**
   * Simulates AWS EventBridge Scheduler firing `clockName` at `scheduledAt`, applying template
   * substitutions and SQS FIFO SHA-256 content-based deduplication. Returns `true` if a new SQS
   * message was enqueued, `false` if disabled or deduplicated by SQS FIFO.
   */
  fire(clockName: string, scheduledAt: string): boolean {
    const k = `${this.settings.groupName}:${clockName}`;
    const stored = this.schedules.get(k);
    if (stored?.State !== "ENABLED") return false;
    const body = (stored.Target.Input ?? "")
      .replaceAll("<aws.scheduler.scheduled-time>", scheduledAt)
      .replaceAll("<aws.scheduler.execution-id>", randomUUID());
    const groupId = stored.Target.SqsParameters?.MessageGroupId ?? "";
    const enqueued = this.enqueueFifo(body, groupId);
    if (stored.ActionAfterCompletion === "DELETE" && AWS_AT.test(stored.ScheduleExpression)) {
      this.schedules.delete(k);
    }
    return enqueued;
  }

  /** Enqueues a message with SQS FIFO SHA-256 content-based deduplication. */
  enqueueFifo(body: string, groupId: string): boolean {
    const dedupId = sha256(body);
    if (this.seenDedup.has(dedupId)) return false;
    this.seenDedup.add(dedupId);
    this.queue.push({
      messageId: `msg_${randomUUID()}`,
      body,
      groupId,
      dedupId,
      receiveCount: 0,
      inFlight: false,
      receiptHandle: null,
    });
    return true;
  }

  /** Enqueues a raw message bypassing FIFO dedup (simulates redelivery / multi-poller overlap). */
  enqueueRaw(body: string, groupId: string): void {
    this.queue.push({
      messageId: `msg_${randomUUID()}`,
      body,
      groupId,
      dedupId: sha256(body),
      receiveCount: 0,
      inFlight: false,
      receiptHandle: null,
    });
  }

  /**
   * Simulates SQS visibility timeout expiration: un-deleted in-flight messages either return to the
   * queue or redrive to `dlq` once `receiveCount >= maxReceiveCount`.
   */
  expireVisibility(): void {
    const remaining: StandInSqsMessage[] = [];
    for (const msg of this.queue) {
      if (!msg.inFlight) {
        remaining.push(msg);
        continue;
      }
      msg.inFlight = false;
      msg.receiptHandle = null;
      if (msg.receiveCount >= this.maxReceiveCount) {
        this.dlq.push(msg);
      } else {
        remaining.push(msg);
      }
    }
    this.queue.length = 0;
    this.queue.push(...remaining);
  }
}
