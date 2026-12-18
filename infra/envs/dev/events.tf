# The event backbone (docs/schema.md, section 5): one EventBridge Custom Event Bus (the new
# `eventsv2` bus), and for each subscriber a FIFO queue and a dead-letter queue. The hub's task may
# publish to the bus and do nothing else; the subscribers' Lambdas are a later issue.

locals {
  # Each subscriber, and the event types it wants.
  subscribers = {
    usage = ["turn.completed"]
    audit = ["turn.completed", "turn.failed", "org.created", "person.created", "agent.created"]
  }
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
# could not handle (the events themselves, after five tries).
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
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.events_dead[each.key].arn
    maxReceiveCount     = 5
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

# The hub's own identity at run time. It may publish to the bus, and nothing else: a new grant is a
# deliberate change to this policy and to its test.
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
    Statement = [{
      Effect = "Allow"
      # The new bus keeps the classic bus's `events:` IAM namespace; `eventsv2:` grants nothing.
      Action   = "events:PutEvents"
      Resource = awscc_eventsv2_event_bus.main.event_bus_arn
    }]
  })
}
