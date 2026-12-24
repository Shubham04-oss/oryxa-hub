data "aws_caller_identity" "current" {}

locals {
  account_id           = data.aws_caller_identity.current.account_id
  db_master_secret_arn = one(aws_db_instance.main.master_user_secret[*].secret_arn)
  # What each task's execution role may inject. The hub never sees the master password or the
  # consumers' URL; migrate sees only that password and the URLs whose passwords it sets; the event
  # subscribers see only their own URL.
  execution_secrets = {
    hub = concat(
      values(aws_secretsmanager_secret.hub)[*].arn,
      [aws_secretsmanager_secret.tunnel_token.arn],
      var.composio_apps ? [aws_secretsmanager_secret.composio_api_key.arn] : [],
      var.cloudflare_sandbox ? [aws_secretsmanager_secret.sandbox_secret[0].arn] : [],
    )
    migrate = [
      local.db_master_secret_arn,
      aws_secretsmanager_secret.hub["database-url"].arn,
      aws_secretsmanager_secret.hub["hub-database-url"].arn,
      aws_secretsmanager_secret.events_database_url.arn,
    ]
    events = [aws_secretsmanager_secret.events_database_url.arn]
  }
}

resource "aws_iam_role" "execution" {
  for_each = toset(["hub", "migrate", "events"])
  name     = "${local.name}-${each.key}-execution"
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

# Pull the one image, write one log group, read the task's own secrets; nothing else.
resource "aws_iam_role_policy" "execution" {
  for_each = toset(["hub", "migrate", "events"])
  name     = "execution"
  role     = aws_iam_role.execution[each.key].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:BatchCheckLayerAvailability"]
        Resource = aws_ecr_repository.hub.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.this[each.key].arn}:*"
      },
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = local.execution_secrets[each.key]
      },
      {
        Effect    = "Allow"
        Action    = "kms:Decrypt"
        Resource  = aws_kms_key.main.arn
        Condition = { StringEquals = { "kms:ViaService" = "secretsmanager.${var.region}.amazonaws.com" } }
      },
    ]
  })
}
