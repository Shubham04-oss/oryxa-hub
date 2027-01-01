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
    defaults = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-mock.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-mock.fifo"
    }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-south-1:000000000000:oryxa-hub-dev-alarms" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/mock" }
  }
  mock_resource "aws_bedrockagentcore_memory" {
    defaults = {
      id  = "oryxa_hub_dev-mockmemory01"
      arn = "arn:aws:bedrock-agentcore:ap-south-1:000000000000:memory/oryxa_hub_dev-mockmemory01"
    }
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
  workos_client_id      = "client_00000000000000000000000000"
  signup_allow          = "someone@example.com, example.com"
}

run "telemetry_is_off_until_a_project_token_is_set" {
  assert {
    condition     = local.hub_environment.HUB_POSTHOG_KEY == ""
    error_message = "With no posthog_key the hub must send nothing."
  }
}

run "telemetry_takes_the_project_token" {
  variables {
    posthog_key = "phc_0123456789abcdef"
  }
  assert {
    condition     = local.hub_environment.HUB_POSTHOG_KEY == "phc_0123456789abcdef"
    error_message = "The hub must get posthog_key as HUB_POSTHOG_KEY."
  }
}

# It is a plain setting, so a key that can read the account must never be accepted as one.
run "a_personal_posthog_key_is_refused" {
  command = plan
  variables {
    posthog_key = "phx_0123456789abcdef"
  }
  expect_failures = [var.posthog_key]
}

run "nobody_has_shared_chats_until_an_organization_is_named" {
  assert {
    condition     = !contains(keys(local.hub_environment), "HUB_SHARED_CHAT_ORGS")
    error_message = "With no shared_chat_orgs the hub must not get HUB_SHARED_CHAT_ORGS."
  }
}

run "shared_chats_are_for_the_named_organizations" {
  variables {
    shared_chat_orgs = ["0193f000-0000-7000-8000-000000000001", "0193f000-0000-7000-8000-000000000002"]
  }
  assert {
    condition     = local.hub_environment.HUB_SHARED_CHAT_ORGS == "0193f000-0000-7000-8000-000000000001,0193f000-0000-7000-8000-000000000002"
    error_message = "The hub must get shared_chat_orgs as HUB_SHARED_CHAT_ORGS, separated by commas."
  }
}

# The hub does not start with an entry that is no id, so none may reach it.
run "an_organization_that_is_no_id_is_refused" {
  command = plan
  variables {
    shared_chat_orgs = ["0193f000-0000-7000-8000-000000000001", "Acme"]
  }
  expect_failures = [var.shared_chat_orgs]
}

# The edge is the hub's only way in. Changed on purpose by ORY-380: the web app's routes are public,
# Slack's webhook is not (postponed), and eve's workflow route never is.
run "edge_forwards_only_the_web_apps_routes" {
  assert {
    condition     = cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[0].hostname == "hub.example.com"
    error_message = "The tunnel must answer only for the hub's address."
  }
  assert {
    condition = alltrue([
      for path in [
        "/eve/v1/health",
        "/eve/v1/session", "/eve/v1/session/ses_0abc", "/eve/v1/session/ses_0abc/stream",
        "/eve/v1/session/ses_0abc/cancel", "/eve/v1/session/ses_0abc/descendants/stream",
        "/eve/v1/auth/code/start", "/eve/v1/auth/code/verify", "/eve/v1/auth/me", "/eve/v1/auth/sign-out",
        "/eve/v1/hub/frame", "/eve/v1/hub/agents/0193c5a2-0000-7000-8000-000000000001", "/eve/v1/hub/profile",
        "/eve/v1/hub/connections", "/eve/v1/hub/connections/gmail", "/eve/v1/hub/connections/complete",
        "/eve/v1/hub/memories", "/eve/v1/hub/memories/mem_01", "/eve/v1/hub/letters/off",
      ] : can(regex(cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[0].path, path))
    ])
    error_message = "The web app's routes must reach the hub: health, conversations, sign-in and data."
  }
  assert {
    condition = !anytrue([
      for path in [
        "/", "/index.html", "/eve/v1/info", "/eve/v1/slack", "/eve/v1/callback/x",
        "/eve/v1/internal/schedules/warm",
        "/eve/v1/connections/x/callback/y", "/.well-known/workflow/v1/flow",
        "/.well-known/workflow/v1/webhook/x", "/x/eve/v1/health", "/eve/v1/health/x",
        "/eve/v1/sessions", "/eve/v1/auth", "/eve/v1/auth/", "/eve/v1/hub", "/eve/v1/hub/",
        "/eve/v1/hub/../../../.well-known/workflow/v1/flow",
        "/eve/v1/hub/%2e%2e/%2e%2e/%2e%2e/.well-known/workflow/v1/flow",
        "/eve/v1/session/ses_0/../../info", "/eve/v1/auth/%2E%2E/info",
      ] : can(regex(cloudflare_zero_trust_tunnel_cloudflared_config.hub.config.ingress[0].path, path))
    ])
    error_message = "eve's info, callback and unauthenticated workflow routes, and Slack's webhook, must stay private, even through a dot segment."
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

# The session cookie is host-only and SameSite=Strict, and the hub refuses changes from any other
# origin: the web app must be served from the hub's own address.
run "web_app_and_hub_share_one_address" {
  assert {
    condition = (
      cloudflare_workers_route.web.pattern == "hub.example.com/*" &&
      cloudflare_workers_route.web.script == cloudflare_workers_script.web.script_name
    )
    error_message = "The web app's Worker must serve the hub's address."
  }
  assert {
    condition     = cloudflare_workers_route.hub.pattern == "hub.example.com/eve/v1/*" && cloudflare_workers_route.hub.script == null
    error_message = "/eve/v1/* must bypass the web app's Worker and go on to the tunnel."
  }
  assert {
    condition = one([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_WEB_ORIGIN"
    ]) == "https://hub.example.com"
    error_message = "The hub must accept changes only from the web app's own origin."
  }
}

# EC2 refuses a security group whose description has any other character (an apostrophe failed the
# first apply), and only at apply time: a mocked plan would not notice.
run "security_group_descriptions_are_ones_ec2_accepts" {
  assert {
    condition = alltrue([
      for d in [aws_security_group.db.description, aws_security_group.hub.description] :
      can(regex("^[a-zA-Z0-9. _:/()#,@\\[\\]+=&;{}!$*-]{0,255}$", d))
    ])
    error_message = "A security group description may use only EC2's allowed characters, under 256."
  }
}

# The zone's one rate-limit ruleset may be another stack's, so the edge rule is off unless asked for.
run "no_edge_rate_rule_by_default" {
  assert {
    condition     = length(cloudflare_ruleset.rate_limit) == 0
    error_message = "The edge rate rule must stay off unless edge_rate_limit is set."
  }
}

run "sign_in_is_rate_limited_at_the_edge" {
  variables {
    edge_rate_limit = true
  }
  assert {
    condition = (
      cloudflare_ruleset.rate_limit[0].phase == "http_ratelimit" &&
      length(cloudflare_ruleset.rate_limit[0].rules) == 1 &&
      cloudflare_ruleset.rate_limit[0].rules[0].expression == "starts_with(http.request.uri.path, \"/eve/v1/auth/\")" &&
      cloudflare_ruleset.rate_limit[0].rules[0].action == "block" &&
      cloudflare_ruleset.rate_limit[0].rules[0].ratelimit.characteristics == tolist(["cf.colo.id", "ip.src"]) &&
      cloudflare_ruleset.rate_limit[0].rules[0].ratelimit.period == 10 &&
      cloudflare_ruleset.rate_limit[0].rules[0].ratelimit.requests_per_period == 10 &&
      cloudflare_ruleset.rate_limit[0].rules[0].ratelimit.mitigation_timeout == 10
    )
    error_message = "Every sign-in route must be counted per address at the edge, and blocked past the limit."
  }
}

# ECS refuses to start a task whose secret holds no value, and Slack's are never set while it is
# postponed; HUB_SIGNUP_ALLOW is the owner's list (ORY-378), not a secret.
run "hub_starts_without_slack" {
  assert {
    condition = !anytrue([
      for s in concat(
        jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].secrets,
        jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment,
      ) : startswith(s.name, "SLACK_")
    ])
    error_message = "The hub must start without any Slack setting."
  }
  assert {
    condition = one([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SIGNUP_ALLOW"
    ]) == "someone@example.com, example.com"
    error_message = "The hub must get the sign-up list from signup_allow."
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

run "hub_task_may_only_publish_to_its_bus_and_search_the_web" {
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_task.policy).Statement == [
      {
        Effect   = "Allow"
        Action   = "events:PutEvents"
        Resource = "arn:aws:events:ap-south-1:000000000000:event-busv2/oryxa-hub-dev/mockmockmockmockmockmock0"
      },
      {
        Effect   = "Allow"
        Action   = "bedrock-agentcore:InvokeWebSearch"
        Resource = "arn:aws:bedrock-agentcore:ap-northeast-1:aws:tool/web-search.v1"
      },
    ]
    error_message = "The hub's task may publish to its one bus and call AWS's web search, with no AgentCore Browser IAM grants."
  }
  assert {
    condition = !anytrue([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.name == "HUB_BROWSER_REGION"
    ])
    error_message = "HUB_BROWSER_REGION must be removed after cutting over to Cloudflare VMs."
  }
  assert {
    condition = one([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_WEB_SEARCH_REGION"
    ]) == "ap-northeast-1"
    error_message = "The hub must call web search in the region its grant names."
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

run "workos_sends_the_codes_until_own_email_is_on" {
  assert {
    condition = (
      length(aws_sesv2_configuration_set.main) == 0 && length(aws_iam_role_policy.hub_email) == 0 &&
      local.hub_environment.HUB_EMAIL_FROM == "" && local.hub_environment.HUB_EMAIL_SET_ARN == "" &&
      local.hub_environment.HUB_EMAIL_REPLY_TO == ""
    )
    error_message = "With own_email off the hub must neither send email nor be allowed to."
  }
  assert {
    condition = (
      keys(aws_sqs_queue.events) == ["audit", "usage"] && length(aws_iam_role_policy.hub_mail_queues) == 0 &&
      !contains(keys(local.hub_environment), "HUB_MAIL_QUEUE_URL")
    )
    error_message = "With own_email off nothing may gather events for emails that nobody sends."
  }
}

run "the_hub_takes_only_the_events_that_become_emails" {
  variables {
    own_email = true
  }
  override_resource {
    target = aws_sqs_queue.events["usage"]
    values = { arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-usage.fifo" }
  }
  override_resource {
    target = aws_sqs_queue.events["audit"]
    values = { arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-audit.fifo" }
  }
  override_resource {
    target = aws_sqs_queue.events["mail"]
    values = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-mail.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-mail.fifo"
    }
  }
  override_resource {
    target = aws_sqs_queue.events["waits"]
    values = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-waits.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-waits.fifo"
    }
  }
  override_resource {
    target = aws_sqs_queue.events["newcomers"]
    values = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-newcomers.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-newcomers.fifo"
    }
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_mail_queues[0].policy).Statement == [{
      Effect = "Allow"
      Action = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"]
      Resource = [
        "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-mail.fifo",
        "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-newcomers.fifo",
        "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-waits.fifo",
      ]
    }]
    error_message = "The hub's task may take, hold and delete what is in its three email queues, and nothing else."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.events_task.policy).Statement[0].Resource == [
      "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-audit.fifo",
      "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-usage.fifo",
    ]
    error_message = "The events task must not take the events that become emails."
  }
  assert {
    condition = (
      local.hub_environment.HUB_MAIL_QUEUE_URL == aws_sqs_queue.events["mail"].url &&
      local.hub_environment.HUB_WAITS_QUEUE_URL == aws_sqs_queue.events["waits"].url &&
      local.hub_environment.HUB_NEWCOMERS_QUEUE_URL == aws_sqs_queue.events["newcomers"].url
    )
    error_message = "The hub must know all three of its email queues."
  }
  assert {
    # A week of twelve hours at a time is fourteen tries, and quiet hours and failures need some more.
    condition = (
      aws_sqs_queue.events["newcomers"].message_retention_seconds == 1209600 &&
      jsondecode(aws_sqs_queue.events["newcomers"].redrive_policy).maxReceiveCount == 40 &&
      jsondecode(aws_sqs_queue.events["waits"].redrive_policy).maxReceiveCount == 5
    )
    error_message = "Somebody new must still be in their queue after a week."
  }
  assert {
    condition     = local.subscribers.waits == ["approval.requested", "question.asked"]
    error_message = "What waits for a yes must not stand behind the week of somebody new."
  }
  assert {
    # Long enough for WorkOS and SES to answer: agent/lib/mail-queue.ts counts on these two minutes.
    condition = (
      aws_sqs_queue.events["mail"].visibility_timeout_seconds == 120 &&
      aws_sqs_queue.events["waits"].visibility_timeout_seconds == 120 &&
      aws_sqs_queue.events["newcomers"].visibility_timeout_seconds == 120
    )
    error_message = "An email that is being sent must not be taken a second time."
  }
  assert {
    # They hold events on purpose: an hour or a week, and then quiet hours of up to a day.
    condition = (
      aws_cloudwatch_metric_alarm.events_waiting["waits"].threshold == 93600 &&
      aws_cloudwatch_metric_alarm.events_waiting["newcomers"].threshold == 777600 &&
      aws_cloudwatch_metric_alarm.events_waiting["mail"].threshold == 900
    )
    error_message = "What waits for its hour must not raise the alarm, and the other queue must as before."
  }
}

run "the_hub_may_only_send_as_its_one_address" {
  variables {
    own_email = true
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_email[0].policy).Statement == [{
      Effect = "Allow"
      Action = "ses:SendEmail"
      Resource = [
        "arn:aws:ses:ap-south-1:000000000000:identity/example.com",
        aws_sesv2_configuration_set.main[0].arn,
      ]
      Condition = { StringEquals = { "ses:FromAddress" = "signin@example.com" } }
    }]
    error_message = "The hub's task may send as signin@<domain>, through its own set, and nothing else."
  }
  assert {
    # The domain's DMARC policy is strict: a sender on hub.<domain> would be quarantined.
    condition     = local.hub_environment.HUB_EMAIL_FROM == "Oryxa <signin@example.com>"
    error_message = "The sender must be on the domain itself."
  }
  assert {
    condition     = local.hub_environment.HUB_EMAIL_REPLY_TO == "hello@example.com"
    error_message = "An answer must reach the mailbox that a person reads."
  }
  assert {
    condition = (
      aws_sesv2_configuration_set.main[0].delivery_options[0].tls_policy == "REQUIRE" &&
      toset(aws_sesv2_configuration_set.main[0].suppression_options[0].suppressed_reasons) == toset(["BOUNCE", "COMPLAINT"])
    )
    error_message = "A code never travels in the clear, and never again to an address that bounced."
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

run "a_service_with_no_running_task_raises_an_alarm" {
  assert {
    condition = { for k, a in aws_cloudwatch_metric_alarm.service_down : k => a.dimensions.ServiceName } == {
      hub    = aws_ecs_service.hub.name
      events = aws_ecs_service.events.name
    }
    error_message = "The hub and the event subscribers must each have an alarm on their own service."
  }
  assert {
    # A stopped service reports nothing at all, so silence has to count as down.
    condition = alltrue([
      for a in aws_cloudwatch_metric_alarm.service_down :
      a.treat_missing_data == "breaching" && a.statistic == "SampleCount" &&
      a.comparison_operator == "LessThanThreshold" && a.threshold == 1
    ])
    error_message = "A service that reports no running task must alarm."
  }
  assert {
    # A deploy stops the hub's old task before it starts the new one, for about a minute.
    condition     = alltrue([for a in aws_cloudwatch_metric_alarm.service_down : a.period * a.evaluation_periods == 300])
    error_message = "A normal deploy must not raise the alarm: it takes five minutes with no task."
  }
}

run "a_queue_nobody_reads_raises_an_alarm" {
  assert {
    condition = { for k, a in aws_cloudwatch_metric_alarm.events_waiting : k => a.dimensions.QueueName } == {
      for k, q in aws_sqs_queue.events : k => q.name
    }
    error_message = "Every subscriber's queue must have an alarm on its oldest event."
  }
  assert {
    # Five tries, 30 seconds apart, take a failing event to its dead-letter queue, which has its own alarm.
    condition     = alltrue([for a in aws_cloudwatch_metric_alarm.events_waiting : a.threshold > 5 * 30])
    error_message = "An event that is only being retried must not raise this alarm."
  }
}

run "a_database_that_stopped_growing_raises_an_alarm" {
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.database_storage.dimensions.DBInstanceIdentifier == aws_db_instance.main.identifier &&
      aws_cloudwatch_metric_alarm.database_storage.comparison_operator == "LessThanThreshold" &&
      # 5% of 20 GB, in bytes: below the 10% at which RDS grows the volume by itself.
      aws_cloudwatch_metric_alarm.database_storage.threshold == 1073741824
    )
    error_message = "The database must alarm when its free storage falls under 5%."
  }
}

run "every_alarm_reaches_the_alarms_topic" {
  assert {
    condition = alltrue([
      for a in concat(
        values(aws_cloudwatch_metric_alarm.events_dead),
        values(aws_cloudwatch_metric_alarm.service_down),
        values(aws_cloudwatch_metric_alarm.events_waiting),
        [aws_cloudwatch_metric_alarm.database_storage],
      ) : a.alarm_actions == toset([aws_sns_topic.alarms.arn])
    ])
    error_message = "An alarm that is sent nowhere tells nobody."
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

# A task that names a secret with no value never starts, so by default nothing names Composio's.
run "the_hub_starts_without_composios_key" {
  override_resource {
    target = aws_secretsmanager_secret.composio_api_key
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/composio-api-key" }
  }
  assert {
    condition     = aws_secretsmanager_secret.composio_api_key.name == "oryxa-hub-dev/hub/composio-api-key"
    error_message = "The empty secret must exist, so the owner can set its value before turning apps on."
  }
  assert {
    condition = !anytrue([
      for text in [
        aws_ecs_task_definition.hub.container_definitions,
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.execution["hub"].policy,
        aws_iam_role_policy.execution["migrate"].policy,
        aws_iam_role_policy.execution["events"].policy,
      ] : strcontains(text, "composio-api-key") || strcontains(text, "COMPOSIO_API_KEY")
    ])
    error_message = "With composio_apps off, no task and no role may name Composio's key."
  }
}

run "composios_key_reaches_only_the_hub" {
  variables {
    composio_apps = true
  }
  override_resource {
    target = aws_secretsmanager_secret.composio_api_key
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/composio-api-key" }
  }
  assert {
    condition = contains(
      [for s in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].secrets : "${s.name} ${s.valueFrom}"],
      "COMPOSIO_API_KEY arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/composio-api-key",
    )
    error_message = "With composio_apps on, the hub container reads the key from Secrets Manager."
  }
  assert {
    condition = contains(
      jsondecode(aws_iam_role_policy.execution["hub"].policy).Statement[3].Resource,
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/composio-api-key",
    )
    error_message = "The hub's execution role must be allowed to read the key it injects."
  }
  assert {
    condition = !anytrue([
      for text in [
        jsonencode(jsondecode(aws_ecs_task_definition.hub.container_definitions)[1]), # cloudflared
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.execution["migrate"].policy,
        aws_iam_role_policy.execution["events"].policy,
      ] : strcontains(text, "composio-api-key") || strcontains(text, "COMPOSIO_API_KEY")
    ])
    error_message = "Only the hub container may read Composio's key: never cloudflared, migrate or events."
  }
}

# read_page reads public pages over http and https; which addresses it may reach is the hub's own
# check. Nothing else leaves for the internet but the tunnel's port.
run "hub_reaches_the_internet_only_on_web_ports_and_the_tunnel" {
  assert {
    condition = (
      aws_vpc_security_group_egress_rule.hub_http.from_port == 80 &&
      aws_vpc_security_group_egress_rule.hub_http.to_port == 80 &&
      aws_vpc_security_group_egress_rule.hub_http.ip_protocol == "tcp" &&
      aws_vpc_security_group_egress_rule.hub_https.from_port == 443 &&
      aws_vpc_security_group_egress_rule.hub_https.to_port == 443 &&
      aws_vpc_security_group_egress_rule.hub_https.ip_protocol == "tcp"
    )
    error_message = "The hub may reach the web on 80 and 443 only."
  }
  assert {
    condition = alltrue([
      for r in aws_vpc_security_group_egress_rule.hub_to_tunnel : r.from_port == 7844 && r.to_port == 7844
    ])
    error_message = "The tunnel's rule must stay on cloudflared's port."
  }
}

run "cloudflare_sandbox_is_off_by_default" {
  override_resource {
    target = aws_secretsmanager_secret.sandbox_secret
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/sandbox-secret" }
  }
  assert {
    condition     = aws_secretsmanager_secret.sandbox_secret.name == "oryxa-hub-dev/hub/sandbox-secret"
    error_message = "The empty sandbox secret must exist so the owner can populate it before enabling cloudflare_sandbox."
  }
  assert {
    condition = (
      length(cloudflare_r2_bucket.vms) == 0 &&
      length(cloudflare_workers_route.vm_live) == 0
    )
    error_message = "With cloudflare_sandbox off, no R2 bucket or /live/* route may be created."
  }
  assert {
    condition = !anytrue([
      for text in [
        aws_ecs_task_definition.hub.container_definitions,
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.execution["hub"].policy,
        aws_iam_role_policy.execution["migrate"].policy,
        aws_iam_role_policy.execution["events"].policy,
      ] : strcontains(text, "sandbox-secret") || strcontains(text, "HUB_SANDBOX_SECRET") || strcontains(text, "HUB_SANDBOX_URL")
    ])
    error_message = "With cloudflare_sandbox off, hub, migrate and events must remain untouched."
  }
}

run "cloudflare_sandbox_creates_edge_resources_and_injects_secret_only_into_hub" {
  variables {
    cloudflare_sandbox = true
    sandbox_url        = "https://oryxa-hub-dev-vm.example.workers.dev"
  }
  override_resource {
    target = aws_secretsmanager_secret.sandbox_secret
    values = { arn = "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/sandbox-secret" }
  }
  assert {
    condition = (
      cloudflare_r2_bucket.vms[0].name == "oryxa-hub-dev-vms" &&
      cloudflare_r2_bucket.vms[0].location == "apac" &&
      cloudflare_workers_route.vm_live[0].pattern == "hub.example.com/live/*" &&
      cloudflare_workers_route.vm_live[0].script == "oryxa-hub-dev-vm"
    )
    error_message = "With cloudflare_sandbox on, R2 bucket and hub.<domain>/live/* Worker route must be created."
  }
  assert {
    condition = contains(
      [for s in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].secrets : "${s.name} ${s.valueFrom}"],
      "HUB_SANDBOX_SECRET arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/sandbox-secret",
    )
    error_message = "With cloudflare_sandbox on, the hub container must receive HUB_SANDBOX_SECRET."
  }
  assert {
    condition = one([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SANDBOX_URL"
    ]) == "https://oryxa-hub-dev-vm.example.workers.dev"
    error_message = "With cloudflare_sandbox on, the hub container must receive HUB_SANDBOX_URL."
  }
  assert {
    condition = contains(
      jsondecode(aws_iam_role_policy.execution["hub"].policy).Statement[3].Resource,
      "arn:aws:secretsmanager:ap-south-1:000000000000:secret:oryxa-hub-dev/hub/sandbox-secret",
    )
    error_message = "The hub execution role must be allowed to read the sandbox secret it injects."
  }
  assert {
    condition = !anytrue([
      for text in [
        jsonencode(jsondecode(aws_ecs_task_definition.hub.container_definitions)[1]), # cloudflared
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.execution["migrate"].policy,
        aws_iam_role_policy.execution["events"].policy,
      ] : strcontains(text, "sandbox-secret") || strcontains(text, "HUB_SANDBOX_SECRET") || strcontains(text, "HUB_SANDBOX_URL")
    ])
    error_message = "Only the hub container may receive HUB_SANDBOX_SECRET and HUB_SANDBOX_URL: never cloudflared, migrate or events."
  }
}

run "sandbox_url_refuses_non_https" {
  command = plan
  variables {
    sandbox_url = "http://oryxa-hub-dev-vm.example.workers.dev"
  }
  expect_failures = [var.sandbox_url]
}

run "cloudflare_sandbox_requires_sandbox_url" {
  command = plan
  variables {
    cloudflare_sandbox = true
    sandbox_url        = ""
  }
  expect_failures = [var.sandbox_url]
}

run "hub_reclaims_stale_workflow_job_locks_after_30s" {
  assert {
    condition = one([
      for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS"
    ]) == "30"
    error_message = "The hub container must set WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS to 30 so an interrupted turn resumes after a restart."
  }
}

run "agentcore_memory_is_off_by_default" {
  assert {
    condition = (
      length(aws_bedrockagentcore_memory.main) == 0 &&
      length(aws_bedrockagentcore_memory_strategy.semantic) == 0 &&
      length(aws_bedrockagentcore_memory_strategy.user_preference) == 0 &&
      length(aws_iam_role_policy.hub_memory) == 0
    )
    error_message = "With agentcore_memory off, no AgentCore Memory resources or IAM policies may be created."
  }
  assert {
    condition = !anytrue([
      for text in [
        aws_ecs_task_definition.hub.container_definitions,
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.hub_task.policy,
      ] : strcontains(text, "HUB_MEMORY_ID") || strcontains(text, "HUB_MEMORY_REGION") || strcontains(text, "MemoryRecord") || strcontains(text, "CreateEvent")
    ])
    error_message = "With agentcore_memory off, no task env or IAM policy may reference AgentCore Memory."
  }
}

run "agentcore_memory_provisions_scoped_resources_and_iam_when_enabled" {
  variables {
    agentcore_memory = true
  }
  assert {
    condition = (
      aws_bedrockagentcore_memory.main[0].name == "oryxa_hub_dev" &&
      aws_bedrockagentcore_memory.main[0].region == "ap-south-1" &&
      aws_bedrockagentcore_memory_strategy.semantic[0].type == "SEMANTIC" &&
      aws_bedrockagentcore_memory_strategy.semantic[0].namespace_templates == toset(["/users/{actorId}/facts/"]) &&
      aws_bedrockagentcore_memory_strategy.user_preference[0].type == "USER_PREFERENCE" &&
      aws_bedrockagentcore_memory_strategy.user_preference[0].namespace_templates == toset(["/users/{actorId}/preferences/"])
    )
    error_message = "With agentcore_memory on, the memory resource and slash-terminated semantic/user-preference strategies must be created."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_memory[0].policy).Statement == [{
      Effect = "Allow"
      Action = [
        "bedrock-agentcore:CreateEvent",
        "bedrock-agentcore:ListSessions",
        "bedrock-agentcore:ListEvents",
        "bedrock-agentcore:DeleteEvent",
        "bedrock-agentcore:RetrieveMemoryRecords",
        "bedrock-agentcore:ListMemoryRecords",
        "bedrock-agentcore:GetMemoryRecord",
        "bedrock-agentcore:DeleteMemoryRecord",
        "bedrock-agentcore:BatchCreateMemoryRecords",
        "bedrock-agentcore:BatchUpdateMemoryRecords",
        "bedrock-agentcore:BatchDeleteMemoryRecords",
      ]
      Resource = aws_bedrockagentcore_memory.main[0].arn
    }]
    error_message = "The hub task's memory IAM policy must be strictly scoped to the provisioned memory ARN and exact least-privilege actions."
  }
  assert {
    condition = (
      one([
        for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_MEMORY_ID"
      ]) == aws_bedrockagentcore_memory.main[0].id &&
      one([
        for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_MEMORY_REGION"
      ]) == "ap-south-1"
    )
    error_message = "With agentcore_memory on, HUB_MEMORY_ID and HUB_MEMORY_REGION must be injected into the hub container."
  }
  assert {
    condition = !anytrue([
      for text in [
        jsonencode(jsondecode(aws_ecs_task_definition.hub.container_definitions)[1]), # cloudflared
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
      ] : strcontains(text, "HUB_MEMORY_ID") || strcontains(text, "HUB_MEMORY_REGION")
    ])
    error_message = "Only the hub container may receive HUB_MEMORY_ID and HUB_MEMORY_REGION."
  }
}

run "agentcore_memory_supports_custom_region" {
  variables {
    agentcore_memory = true
    memory_region    = "us-east-1"
  }
  assert {
    condition = (
      aws_bedrockagentcore_memory.main[0].region == "us-east-1" &&
      aws_bedrockagentcore_memory_strategy.semantic[0].region == "us-east-1" &&
      aws_bedrockagentcore_memory_strategy.user_preference[0].region == "us-east-1" &&
      local.hub_environment.HUB_MEMORY_REGION == "us-east-1"
    )
    error_message = "memory_region must propagate to the memory resource, strategies, and HUB_MEMORY_REGION."
  }
}

run "scheduler_is_off_by_default" {
  assert {
    condition = (
      length(aws_scheduler_schedule_group.main) == 0 &&
      length(aws_sqs_queue.schedules) == 0 &&
      length(aws_sqs_queue.schedules_dead) == 0 &&
      length(aws_iam_role.scheduler_delivery) == 0 &&
      length(aws_iam_role_policy.scheduler_delivery) == 0 &&
      length(aws_iam_role_policy.hub_scheduler) == 0 &&
      length(aws_cloudwatch_metric_alarm.schedules_dead) == 0 &&
      length(aws_cloudwatch_metric_alarm.schedules_waiting) == 0
    )
    error_message = "With scheduler off, zero EventBridge Scheduler, SQS, IAM, or alarm resources may be created."
  }
  assert {
    condition = !anytrue([
      for text in [
        aws_ecs_task_definition.hub.container_definitions,
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
        aws_iam_role_policy.hub_task.policy,
      ] : strcontains(text, "HUB_SCHEDULER_") || strcontains(text, "CreateSchedule")
    ])
    error_message = "With scheduler off, no task env or IAM policy may reference EventBridge Scheduler."
  }
}

run "scheduler_provisions_fifo_queue_scoped_iam_alarms_and_hub_env_when_enabled" {
  variables {
    scheduler = true
  }
  override_resource {
    target = aws_sqs_queue.schedules[0]
    values = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-schedules.fifo"
    }
  }
  override_resource {
    target = aws_sqs_queue.schedules_dead[0]
    values = {
      arn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules-dead.fifo"
      url = "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-schedules-dead.fifo"
    }
  }
  override_resource {
    target = aws_iam_role.scheduler_delivery[0]
    values = { arn = "arn:aws:iam::000000000000:role/oryxa-hub-dev-scheduler-delivery" }
  }
  assert {
    condition = (
      aws_scheduler_schedule_group.main[0].name == "oryxa-hub-dev" &&
      aws_sqs_queue.schedules[0].name == "oryxa-hub-dev-schedules.fifo" &&
      aws_sqs_queue.schedules[0].fifo_queue == true &&
      aws_sqs_queue.schedules[0].content_based_deduplication == true &&
      aws_sqs_queue.schedules[0].visibility_timeout_seconds == 120 &&
      aws_sqs_queue.schedules[0].message_retention_seconds == 345600 &&
      aws_sqs_queue.schedules[0].sqs_managed_sse_enabled == true &&
      jsondecode(aws_sqs_queue.schedules[0].redrive_policy) == {
        deadLetterTargetArn = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules-dead.fifo"
        maxReceiveCount     = 5
      } &&
      aws_sqs_queue.schedules_dead[0].name == "oryxa-hub-dev-schedules-dead.fifo" &&
      aws_sqs_queue.schedules_dead[0].fifo_queue == true &&
      aws_sqs_queue.schedules_dead[0].content_based_deduplication == true &&
      aws_sqs_queue.schedules_dead[0].message_retention_seconds == 1209600 &&
      aws_sqs_queue.schedules_dead[0].sqs_managed_sse_enabled == true
    )
    error_message = "Scheduler must provision its group, encrypted FIFO queues with content-based deduplication, 120s visibility, and 5-retry DLQ."
  }
  assert {
    condition = jsondecode(aws_iam_role.scheduler_delivery[0].assume_role_policy).Statement == [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = {
        StringEquals = {
          "aws:SourceAccount" = "000000000000"
          "aws:SourceArn"     = "arn:aws:scheduler:ap-south-1:000000000000:schedule-group/oryxa-hub-dev"
        }
      }
    }]
    error_message = "The delivery role must trust scheduler.amazonaws.com scoped to this account and schedule group."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.scheduler_delivery[0].policy).Statement == [{
      Effect   = "Allow"
      Action   = "sqs:SendMessage"
      Resource = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules.fifo"
    }]
    error_message = "The delivery role may only SendMessage to the schedules queue."
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.hub_scheduler[0].policy).Statement == [
      {
        Effect = "Allow"
        Action = [
          "scheduler:CreateSchedule",
          "scheduler:GetSchedule",
          "scheduler:UpdateSchedule",
          "scheduler:DeleteSchedule",
        ]
        Resource = "arn:aws:scheduler:ap-south-1:000000000000:schedule/oryxa-hub-dev/*"
      },
      {
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = "arn:aws:iam::000000000000:role/oryxa-hub-dev-scheduler-delivery"
        Condition = { StringEquals = { "iam:PassedToService" = "scheduler.amazonaws.com" } }
      },
      {
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage"]
        Resource = "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules.fifo"
      },
    ]
    error_message = "The hub task's scheduler IAM policy must be strictly least-privilege and never read the DLQ."
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.schedules_dead[0].dimensions.QueueName == "oryxa-hub-dev-schedules-dead.fifo" &&
      aws_cloudwatch_metric_alarm.schedules_dead[0].threshold == 0 &&
      aws_cloudwatch_metric_alarm.schedules_dead[0].alarm_actions == toset([aws_sns_topic.alarms.arn]) &&
      aws_cloudwatch_metric_alarm.schedules_waiting[0].dimensions.QueueName == "oryxa-hub-dev-schedules.fifo" &&
      aws_cloudwatch_metric_alarm.schedules_waiting[0].threshold == 900 &&
      aws_cloudwatch_metric_alarm.schedules_waiting[0].alarm_actions == toset([aws_sns_topic.alarms.arn])
    )
    error_message = "Both schedule alarms must watch the schedule queues and notify the alarms SNS topic."
  }
  assert {
    condition = (
      one([for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SCHEDULER_GROUP"]) == "oryxa-hub-dev" &&
      one([for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SCHEDULER_QUEUE_ARN"]) == "arn:aws:sqs:ap-south-1:000000000000:oryxa-hub-dev-schedules.fifo" &&
      one([for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SCHEDULER_QUEUE_URL"]) == "https://sqs.ap-south-1.amazonaws.com/000000000000/oryxa-hub-dev-schedules.fifo" &&
      one([for e in jsondecode(aws_ecs_task_definition.hub.container_definitions)[0].environment : e.value if e.name == "HUB_SCHEDULER_ROLE_ARN"]) == "arn:aws:iam::000000000000:role/oryxa-hub-dev-scheduler-delivery"
    )
    error_message = "With scheduler on, HUB_SCHEDULER_* env vars must be injected into the hub container."
  }
  assert {
    condition = !anytrue([
      for text in [
        jsonencode(jsondecode(aws_ecs_task_definition.hub.container_definitions)[1]), # cloudflared
        aws_ecs_task_definition.migrate.container_definitions,
        aws_ecs_task_definition.events.container_definitions,
      ] : strcontains(text, "HUB_SCHEDULER_")
    ])
    error_message = "Only the hub container may receive HUB_SCHEDULER_* env vars."
  }
}
