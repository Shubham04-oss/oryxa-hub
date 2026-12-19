# The stack's security rules, checked against mock providers (a mocked apply): no AWS or Cloudflare
# account or credentials involved.
mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["ap-south-1a", "ap-south-1b"] }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "000000000000" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::000000000000:role/mock" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::000000000000:oidc-provider/token.actions.githubusercontent.com" }
  }
  mock_resource "aws_ecs_cluster" {
    defaults = { arn = "arn:aws:ecs:ap-south-1:000000000000:cluster/oryxa-hub-dev" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:ap-south-1:000000000000:key/mock" }
  }
  mock_resource "aws_ecr_repository" {
    defaults = {
      arn            = "arn:aws:ecr:ap-south-1:000000000000:repository/oryxa-hub-dev/hub"
      repository_url = "000000000000.dkr.ecr.ap-south-1.amazonaws.com/oryxa-hub-dev/hub"
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:ap-south-1:000000000000:log-group:/oryxa-hub-dev/mock" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-mock.fifo" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-south-1:000000000000:oryxa-hub-dev-alarms" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/mock" }
  }
}
mock_provider "awscc" {
  mock_resource "awscc_eventsv2_event_bus" {
    defaults = { event_bus_arn = "arn:aws:events:ap-south-1:000000000000:event-busv2/oryxa-hub-dev/mockmockmockmockmockmock0" }
  }
}
mock_provider "cloudflare" {
  mock_resource "cloudflare_zero_trust_tunnel_cloudflared" {
    defaults = { id = "00000000-0000-4000-8000-000000000001" }
  }
  mock_data "cloudflare_zero_trust_tunnel_cloudflared_token" {
    defaults = { token = "mock-tunnel-token" }
  }
}

# Mocks leave computed blocks empty; RDS always returns the managed secret when it manages the password.
override_resource {
  target = aws_db_instance.main
  values = {
    address            = "oryxa-hub-dev.mock.ap-south-1.rds.amazonaws.com"
    master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:rds!db-mock", kms_key_id = "arn:aws:kms:ap-south-1:000000000000:key/mock", secret_status = "active" }]
  }
}

# Every mocked role shares one ARN; the hub's task role gets its own, so the test can tell them apart.
override_resource {
  target = aws_iam_role.hub_task
  values = { arn = "arn:aws:iam::000000000000:role/oryxa-hub-dev-hub-task" }
}

variables {
  domain                = "example.com"
  cloudflare_zone_id    = "0123456789abcdef0123456789abcdef"
  cloudflare_account_id = "fedcba9876543210fedcba9876543210"
  db_engine_version     = "18.1"
  ai_gateway_url        = "https://gateway.ai.cloudflare.com/v1/acct/gw/compat"
  model_default         = "dynamic/hub-default"
  model_context_tokens  = 200000
  slack_team_id         = "T00000000"
  workos_client_id      = "client_00000000000000000000000000"
  web_origin            = "https://app.example.com"
}

run "edge_exposes_only_slack_and_health" {
  assert {
    condition = alltrue([
      for path in ["/eve/v1/slack", "/eve/v1/health"] :
      can(regex(cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[0].path, path))
    ])
    error_message = "Slack's webhook and the health check must reach the hub."
  }
  assert {
    condition = !anytrue([
      for path in [
        "/eve/v1/session", "/eve/v1/info", "/eve/v1/slack/x", "/x/eve/v1/slack",
        "/.well-known/workflow/v1/flow", "/",
      ] : can(regex(cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[0].path, path))
    ])
    error_message = "eve's session routes and its unauthenticated workflow route must stay private."
  }
  assert {
    condition     = cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[1].service == "http_status:404"
    error_message = "Anything the first rule does not match must be a 404 at Cloudflare."
  }
  assert {
    condition     = length(cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress) == 2
    error_message = "A new ingress rule is a new public route: add it to this test on purpose."
  }
}

run "database_is_private" {
  assert {
    condition     = !aws_db_instance.main.publicly_accessible && aws_db_instance.main.storage_encrypted
    error_message = "The database must be private and encrypted."
  }
  assert {
    condition     = one([for p in aws_db_parameter_group.main.parameter : p.value if p.name == "rds.force_ssl"]) == "1"
    error_message = "The database must refuse connections without TLS."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.db_from_hub.cidr_ipv4 == null
    error_message = "Only the hub's security group may reach the database, never an address range."
  }
}

run "hub_never_holds_the_master_password" {
  assert {
    condition = alltrue([
      for c in jsondecode(aws_ecs_task_definition.hub.container_definitions) :
      !strcontains(jsonencode(c), "rds!db-mock")
    ])
    error_message = "Only the migrate task may read the RDS master password."
  }
  assert {
    condition = !contains(
      jsondecode(aws_iam_role_policy.execution["hub"].policy).Statement[3].Resource,
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:rds!db-mock",
    )
    error_message = "The hub's execution role must not be able to read the RDS master password."
  }
}

run "hub_never_holds_the_consumers_database_role" {
  override_resource {
    target = aws_secretsmanager_secret.events_database_url
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url" }
  }
  assert {
    condition = !strcontains(aws_ecs_task_definition.hub.container_definitions, "events/database-url") && !contains(
      jsondecode(aws_iam_role_policy.execution["hub"].policy).Statement[3].Resource,
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url",
    )
    error_message = "Only the migrate task and the consumers may read hub_events' database URL."
  }
  assert {
    condition = contains(
      jsondecode(aws_iam_role_policy.execution["migrate"].policy).Statement[3].Resource,
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url",
    )
    error_message = "The migrate task sets hub_events' password, so it must read its URL."
  }
}

run "deploy_role_trusts_only_the_deploy_workflow_on_main" {
  assert {
    condition = jsondecode(aws_iam_role.deploy.assume_role_policy).Statement[0].Condition.StringEquals == {
      "token.actions.githubusercontent.com:aud"              = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub"              = "repo:Shubham04-oss@218535561/oryxa-hub@1500382550:environment:dev"
      "token.actions.githubusercontent.com:job_workflow_ref" = "Shubham04-oss/oryxa-hub/.github/workflows/deploy.yml@refs/heads/main"
    }
    error_message = "The deploy role must trust only deploy.yml on main, in the dev environment."
  }
}

run "hub_task_may_only_publish_to_its_bus" {
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_task.policy).Statement == [{
      Effect   = "Allow"
      Action   = "events:PutEvents"
      Resource = "arn:aws:events:ap-south-1:000000000000:event-busv2/oryxa-hub-dev/mockmockmockmockmockmock0"
    }]
    error_message = "The hub's task may publish to its one bus and do nothing else."
  }
  assert {
    condition     = aws_ecs_task_definition.hub.task_role_arn == "arn:aws:iam::000000000000:role/oryxa-hub-dev-hub-task"
    error_message = "The hub's task must run as that role."
  }
  assert {
    condition = aws_ecs_task_definition.migrate.task_role_arn == null && (
      aws_ecs_task_definition.events.task_role_arn != aws_ecs_task_definition.hub.task_role_arn
    )
    error_message = "Only the hub's task may publish events."
  }
}

run "events_task_holds_only_its_own_database_role" {
  override_resource {
    target = aws_secretsmanager_secret.events_database_url
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url" }
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.execution["events"].policy).Statement[3].Resource == [
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url",
    ]
    error_message = "The events task's execution role may read hub_events' database URL and no other secret."
  }
  assert {
    condition = jsondecode(aws_ecs_task_definition.events.container_definitions)[0].secrets == [{
      name      = "EVENTS_DATABASE_URL"
      valueFrom = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/events/database-url"
    }]
    error_message = "The events task gets its database URL and no other secret."
  }
}

run "events_task_may_only_take_from_its_own_queues" {
  override_resource {
    target = aws_sqs_queue.events["usage"]
    values = { arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-usage.fifo" }
  }
  override_resource {
    target = aws_sqs_queue.events["audit"]
    values = { arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-audit.fifo" }
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.events_task.policy).Statement == [{
      Effect = "Allow"
      Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage"]
      Resource = [
        "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-audit.fifo",
        "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-usage.fifo",
      ]
    }]
    error_message = "The events task may take events off its two queues and do nothing else."
  }
}

run "every_dead_letter_queue_raises_an_alarm" {
  assert {
    condition = keys(aws_cloudwatch_metric_alarm.events_dead) == keys(aws_sqs_queue.events_dead) && alltrue([
      for k, q in aws_sqs_queue.events_dead : (
        aws_cloudwatch_metric_alarm.events_dead[k].dimensions.QueueName == q.name &&
        aws_cloudwatch_metric_alarm.events_dead[k].threshold == 0 &&
        aws_cloudwatch_metric_alarm.events_dead[k].comparison_operator == "GreaterThanThreshold" &&
        aws_cloudwatch_metric_alarm.events_dead[k].alarm_actions == toset([aws_sns_topic.alarms.arn])
      )
    ])
    error_message = "One event in any dead-letter queue must raise its alarm, sent to the alarms topic."
  }
}

run "sign_in_secrets_reach_only_the_hub" {
  override_resource {
    target = aws_secretsmanager_secret.hub["workos-api-key"]
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/workos-api-key" }
  }
  override_resource {
    target = aws_secretsmanager_secret.hub["session-secret"]
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/session-secret" }
  }
  assert {
    condition = alltrue([
      for name in ["WORKOS_API_KEY", "HUB_SESSION_SECRET"] :
      contains([for s in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].secrets : s.name], name)
    ])
    error_message = "The hub reads the WorkOS API key and the session secret from Secrets Manager."
  }
  assert {
    condition = !anytrue([
      for arn in [
        "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/workos-api-key",
        "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/session-secret",
      ] : contains(jsondecode(aws_iam_role_policy.execution["migrate"].policy).Statement[3].Resource, arn)
      || strcontains(jsonencode(jsondecode(aws_ecs_task_definition.hub.container_definitions)[1]), arn)
    ])
    error_message = "Only the hub container may read the WorkOS API key and the session secret."
  }
}
