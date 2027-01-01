# The event backbone (docs/schema.md, section 5): one EventBridge Custom Event Bus (the new
# `eventsv2` bus), and for each subscriber a FIFO queue, a dead-letter queue and its alarm. The events
# task (ecs.tf) consumes the queues of `usage` and `audit`; the hub itself those of its emails (email.tf).

locals {
  # Each subscriber, and the event types it wants.
  subscribers = merge(local.rows, local.emails)
  # What becomes a row, by the events task.
  rows = {
    # What each reply used, however it ended.
    usage = ["turn.completed", "turn.failed", "turn.stopped"]
    # Every type in agent/lib/events.ts; test/subscribers.test.ts fails on one left out.
    audit = [
      "turn.completed",
      "turn.failed",
      "turn.stopped",
      "org.created",
      "person.created",
      "agent.created",
      "agent.changed",
      "agent.removed",
      "profile.changed",
      "approval.requested",
      "approval.decided",
      "question.asked",
      "connection.connected",
      "connection.disconnected",
      "conversation.started",
      "conversation.changed",
      "tool.used",
      "sandbox.wiped",
      "browser.handed",
      "computer.turned",
      "invitation.created",
      "invitation.resent",
      "invitation.revoked",
      "invitation.accepted",
      "member.role_changed",
      "member.removed",
      "member.reactivated",
      "shared_chat.started",
      "shared_chat.joined",
      "shared_chat.left",
      "org.changed",
      "ownership.transferred",
      "memory.saved",
      "memory.changed",
      "memory.deleted",
      "memory.cleared",
      "schedule.created",
      "schedule.changed",
      "schedule.removed",
      "brief.sent",
    ]
  }
  # What becomes an email, by the hub (agent/lib/mail.ts), while it sends its own. Three, as a queue is in order for
  # each person: what is held for an hour, or somebody new for a week, would hold back what the same person causes.
  emails = { for name, types in {
    mail      = ["member.role_changed", "member.removed", "ownership.transferred"]
    waits     = ["approval.requested", "question.asked"]
    newcomers = ["person.created"]
  } : name => types if var.own_email }
}

resource "awscc_eventsv2_event_bus" "main" {
  name        = local.name
  description = "Every state change in the hub, as ids and numbers"
  # Long enough to replay a week of events to a subscriber after an outage or a fix.
  storage_configuration = { retention_period_in_days = 7 }
  # Events hold ids and numbers only, so the AWS-owned key is enough.
  tags = [for k, v in local.tags : { key = k, value = v }]
}

# Holds what the subscriber could not deliver (EventBridge's failure records) and what its consumer
# could not handle (the events themselves, after five tries, or forty of `newcomers`).
resource "aws_sqs_queue" "events_dead" {
  for_each   = local.subscribers
  name       = "${local.name}-${each.key}-dead.fifo"
  fifo_queue = true
  # EventBridge writes its failure records with no deduplication id.
  content_based_deduplication = true
  message_retention_seconds   = 1209600
  sqs_managed_sse_enabled     = true
}

resource "aws_sqs_queue" "events" {
  for_each                = local.subscribers
  name                    = "${local.name}-${each.key}.fifo"
  fifo_queue              = true
  sqs_managed_sse_enabled = true
  # An email waits for WorkOS and SES (agent/lib/mail-queue.ts); the others for a row. Should WorkOS hang for longer, its
  # event comes again, and the hub's own mark keeps the email from going twice.
  visibility_timeout_seconds = contains(keys(local.emails), each.key) ? 120 : 30
  # Somebody new is held for a week and their quiet hours, twelve hours at a time: SQS counts each as a try, and would
  # forget them after the four days that it keeps what is in the others.
  message_retention_seconds = each.key == "newcomers" ? 1209600 : 345600
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.events_dead[each.key].arn
    maxReceiveCount     = each.key == "newcomers" ? 40 : 5
  })
}

# What the bus assumes to deliver: send to the subscribers' queues, nothing else.
resource "aws_iam_role" "events_delivery" {
  name = "${local.name}-events-delivery"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "events.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "events_delivery" {
  name = "send-to-subscriber-queues"
  role = aws_iam_role.events_delivery.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "sqs:SendMessage"
      Resource = concat(values(aws_sqs_queue.events)[*].arn, values(aws_sqs_queue.events_dead)[*].arn)
    }]
  })
}

resource "awscc_eventsv2_subscriber" "main" {
  for_each      = local.subscribers
  name          = "${local.name}-${each.key}"
  event_bus_arn = awscc_eventsv2_event_bus.main.event_bus_arn
  # In order within an event group, which is the person (agent/lib/events.ts).
  type = "FIFO"
  filter_configuration = {
    filters = [{
      # Fields EventBridge itself writes, so only the hub's own events of these types match.
      scope   = "SYSTEM_METADATA"
      pattern = jsonencode({ "aws:Source" = ["oryxa.hub"], "aws:DetailType" = each.value })
    }]
  }
  invoke_configuration = {
    target_arn = aws_sqs_queue.events[each.key].arn
    role_arn   = aws_iam_role.events_delivery.arn
    sqs_parameters = {
      message_group_id         = "{% $events.SystemMetadata.EventGroupId %}"
      message_deduplication_id = "{% $events.SystemMetadata.DeduplicationId %}"
    }
  }
  on_failure_configuration = { arn = aws_sqs_queue.events_dead[each.key].arn }
  tags                     = [for k, v in local.tags : { key = k, value = v }]
  depends_on               = [aws_iam_role_policy.events_delivery]
}

# The hub's own identity at run time. It may publish to the bus and search the web (web_search, by
# AgentCore Web Search), and nothing else: a new grant is a deliberate change to this policy and to
# its test.
resource "aws_iam_role" "hub_task" {
  name = "${local.name}-hub-task"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "hub_task" {
  name = "publish-events"
  role = aws_iam_role.hub_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        # The new bus keeps the classic bus's `events:` IAM namespace; `eventsv2:` grants nothing.
        Action   = "events:PutEvents"
        Resource = awscc_eventsv2_event_bus.main.event_bus_arn
      },
      {
        Effect = "Allow"
        Action = "bedrock-agentcore:InvokeWebSearch"
        # AWS's own search tool: the account in its ARN is the literal `aws`.
        Resource = "arn:aws:bedrock-agentcore:${var.web_search_region}:aws:tool/web-search.v1"
      },
    ]
  })
}

# The subscribers' identity at run time (the events task): take events off their own queues, and
# nothing else. Not the dead-letter queues: what lands there waits for a person.
resource "aws_iam_role" "events_task" {
  name = "${local.name}-events-task"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "events_task" {
  name = "consume-subscriber-queues"
  role = aws_iam_role.events_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage"]
      Resource = [for name in keys(local.rows) : aws_sqs_queue.events[name].arn]
    }]
  })
}

# Where alarms go. Its subscribers are set by the owner (docs/deploy.md), so no address is in git.
resource "aws_sns_topic" "alarms" {
  name = "${local.name}-alarms"
}

# Anything in a dead-letter queue needs a person: an event the bus could not deliver, or one its
# subscriber failed to write five times.
resource "aws_cloudwatch_metric_alarm" "events_dead" {
  for_each            = local.subscribers
  alarm_name          = "${local.name}-${each.key}-dead"
  alarm_description   = "Events wait in ${aws_sqs_queue.events_dead[each.key].name} (docs/deploy.md, Events)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.events_dead[each.key].name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  # SQS stops reporting a queue that has seen nothing for hours: an empty queue, not an alarm.
  treat_missing_data = "notBreaching"
  alarm_actions      = [aws_sns_topic.alarms.arn]
}
