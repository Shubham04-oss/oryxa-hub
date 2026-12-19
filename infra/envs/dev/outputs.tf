# Values the runbook (docs/deploy.md) and the deploy workflow's repository variables need.
output "deploy_role_arn" {
  description = "Value for the AWS_DEPLOY_ROLE_ARN repository variable"
  value       = aws_iam_role.deploy.arn
}

# The one-off task runs like the service: public subnets and a public IP, no NAT.
output "task_network_configuration" {
  description = "Value for the HUB_TASK_NETWORK repository variable"
  value = jsonencode({
    awsvpcConfiguration = {
      subnets        = aws_subnet.public[*].id
      securityGroups = [aws_security_group.hub.id]
      assignPublicIp = "ENABLED"
    }
  })
}

output "ecr_repository" {
  value = aws_ecr_repository.hub.repository_url
}

# Host only (no port): the runbook builds the URL with :5432.
output "database_endpoint" {
  value = aws_db_instance.main.address
}

output "secret_names" {
  value = { for k, s in aws_secretsmanager_secret.hub : k => s.name }
}

output "hub_url" {
  value = "https://${local.hub_host}"
}

# Subscribe to it once (docs/deploy.md, Events), so a dead-letter queue's alarm reaches someone.
output "alarm_topic_arn" {
  value = aws_sns_topic.alarms.arn
}
