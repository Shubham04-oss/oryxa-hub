# What tells the owner the hub has stopped (docs/deploy.md, Alarms). All of it goes to the topic in
# events.tf, beside the dead-letter queues' own alarms, and each says so when it is over.

# No running task. ECS reports a Fargate service's CPU every minute, for free, and only a running
# task has any to report; Container Insights, which counts the tasks themselves, is paid.
# ponytail: a task that keeps starting and dying may report often enough to stay quiet; a check of
# the health route from outside would catch it.
resource "aws_cloudwatch_metric_alarm" "service_down" {
  for_each          = { hub = aws_ecs_service.hub.name, events = aws_ecs_service.events.name }
  alarm_name        = "${local.name}-${each.key}-down"
  alarm_description = "No ${each.value} task has run for five minutes (docs/deploy.md, Alarms)"
  namespace         = "AWS/ECS"
  metric_name       = "CPUUtilization"
  dimensions        = { ClusterName = aws_ecs_cluster.main.name, ServiceName = each.value }
  statistic         = "SampleCount"
  period            = 60
  # A deploy leaves the hub without a task for about a minute.
  evaluation_periods  = 5
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  # A stopped service reports nothing at all.
  treat_missing_data = "breaching"
  alarm_actions      = [aws_sns_topic.alarms.arn]
  ok_actions         = [aws_sns_topic.alarms.arn]
}

# A queue that is not moving. A failing event is gone to its dead-letter queue after five tries, ten
# minutes at most, so one that has waited fifteen is not only being retried. Two hold events on purpose: `waits` for an
# hour, and `newcomers` for a week, and then both for quiet hours of up to a day.
locals {
  waits_for = {
    waits     = { seconds = 93600, words = "26 hours" }
    newcomers = { seconds = 777600, words = "9 days" }
  }
}
resource "aws_cloudwatch_metric_alarm" "events_waiting" {
  for_each            = aws_sqs_queue.events
  alarm_name          = "${local.name}-${each.key}-waiting"
  alarm_description   = "Events have waited ${try(local.waits_for[each.key].words, "15 minutes")} in ${each.value.name} (docs/deploy.md, Alarms)"
  namespace           = "AWS/SQS"
  metric_name         = "ApproximateAgeOfOldestMessage"
  dimensions          = { QueueName = each.value.name }
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = try(local.waits_for[each.key].seconds, 900)
  # SQS stops reporting a queue that has seen nothing for hours: an empty queue, not an alarm.
  treat_missing_data = "notBreaching"
  alarm_actions      = [aws_sns_topic.alarms.arn]
  ok_actions         = [aws_sns_topic.alarms.arn]
}

# Under 5% free. RDS grows the volume by itself at 10%, up to max_allocated_storage, so this means it
# did not.
resource "aws_cloudwatch_metric_alarm" "database_storage" {
  alarm_name          = "${local.name}-database-storage"
  alarm_description   = "The database has under 5% of its storage free (docs/deploy.md, Alarms)"
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main.identifier }
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 2
  comparison_operator = "LessThanThreshold"
  threshold           = aws_db_instance.main.allocated_storage * 0.05 * 1024 * 1024 * 1024
  alarm_actions       = [aws_sns_topic.alarms.arn]
  ok_actions          = [aws_sns_topic.alarms.arn]
}
