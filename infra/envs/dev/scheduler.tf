# EventBridge Scheduler + SQS FIFO dynamic schedules (ORY-364). Off by default (`scheduler = false`)
# until the owner applies infrastructure. Carries IDs only on the wire — never user prose or secrets.

locals {
  scheduler_schedule_arn = "arn:aws:scheduler:${var.region}:${local.account_id}:schedule/${local.name}/*"
}

resource "aws_scheduler_schedule_group" "main" {
  count = var.scheduler ? 1 : 0
  name  = local.name
}

resource "aws_sqs_queue" "schedules_dead" {
  count                       = var.scheduler ? 1 : 0
  name                        = "${local.name}-schedules-dead.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  message_retention_seconds   = 1209600
  sqs_managed_sse_enabled     = true
}

resource "aws_sqs_queue" "schedules" {
  count                       = var.scheduler ? 1 : 0
  name                        = "${local.name}-schedules.fifo"
  fifo_queue                  = true
  content_based_deduplication = true
  visibility_timeout_seconds  = 120
  # Longer than a hub that is down over a weekend, which `schedules_waiting` tells of. The hub itself drops
  # a brief whose day is over; what is due whenever it comes, as a reminder will be, must not be lost here.
  message_retention_seconds = 345600
  sqs_managed_sse_enabled   = true
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.schedules_dead[0].arn
    maxReceiveCount     = 5
  })
}

# Assumed by AWS EventBridge Scheduler to enqueue IDs-only ticks to the schedules FIFO queue.
resource "aws_iam_role" "scheduler_delivery" {
  count = var.scheduler ? 1 : 0
  name  = "${local.name}-scheduler-delivery"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        # Scheduler presents its schedule group here, never a schedule; it refuses the role otherwise.
        StringEquals = {
          "aws:SourceAccount" = local.account_id
          "aws:SourceArn"     = "arn:aws:scheduler:${var.region}:${local.account_id}:schedule-group/${local.name}"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler_delivery" {
  count = var.scheduler ? 1 : 0
  name  = "send-to-schedules"
  role  = aws_iam_role.scheduler_delivery[0].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "sqs:SendMessage"
      Resource = aws_sqs_queue.schedules[0].arn
    }]
  })
}

# Least-privilege grant on the hub task: manage clocks in its own group, pass only the delivery role
# to EventBridge Scheduler, and consume only the primary schedules FIFO queue (never the DLQ).
resource "aws_iam_role_policy" "hub_scheduler" {
  count = var.scheduler ? 1 : 0
  name  = "eventbridge-scheduler"
  role  = aws_iam_role.hub_task.name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "scheduler:CreateSchedule",
          "scheduler:GetSchedule",
          "scheduler:UpdateSchedule",
          "scheduler:DeleteSchedule",
        ]
        Resource = local.scheduler_schedule_arn
      },
      {
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = aws_iam_role.scheduler_delivery[0].arn
        Condition = { StringEquals = { "iam:PassedToService" = "scheduler.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage"]
        Resource = aws_sqs_queue.schedules[0].arn
      },
    ]
  })
}

resource "aws_cloudwatch_metric_alarm" "schedules_dead" {
  count               = var.scheduler ? 1 : 0
  alarm_name          = "${local.name}-schedules-dead"
  alarm_description   = "Scheduled ticks wait in ${aws_sqs_queue.schedules_dead[0].name} (docs/deploy.md, Schedules)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateNumberOfMessagesVisible"
  dimensions          = { QueueName = aws_sqs_queue.schedules_dead[0].name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
}

resource "aws_cloudwatch_metric_alarm" "schedules_waiting" {
  count               = var.scheduler ? 1 : 0
  alarm_name          = "${local.name}-schedules-waiting"
  alarm_description   = "Scheduled ticks have waited 15 minutes in ${aws_sqs_queue.schedules[0].name} (docs/deploy.md, Schedules)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = aws_sqs_queue.schedules[0].name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = 900
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}
