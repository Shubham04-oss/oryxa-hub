resource "aws_ecs_cluster" "main" {
  name = local.name
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
}

resource "aws_cloudwatch_log_group" "this" {
  for_each          = toset(["hub", "migrate", "events"])
  name              = "/${local.name}/${each.key}"
  retention_in_days = 30
}

locals {
  # cloudflare/cloudflared:2026.10.7, multi-arch index; ECS picks the linux/amd64 image.
  cloudflared_image = "docker.io/cloudflare/cloudflared@sha256:4955524aeaa379e154023d5a027c250f7b35041a2e7e950cf13f144bc9b9c5ba"
  hub_image         = "${aws_ecr_repository.hub.repository_url}:${var.image_tag}"
  hub_environment = merge({
    PORT                     = "3000"
    HUB_AI_GATEWAY_URL       = var.ai_gateway_url
    HUB_MODEL                = var.model_default
    HUB_MODEL_CONTEXT_TOKENS = tostring(var.model_context_tokens)
    WORKOS_CLIENT_ID         = var.workos_client_id
    HUB_WEB_ORIGIN           = local.web_origin
    HUB_SIGNUP_ALLOW         = var.signup_allow
    HUB_EMAIL_FROM           = var.own_email ? "Oryxa <${local.email_address}>" : ""
    HUB_EMAIL_REPLY_TO       = var.own_email ? local.reply_address : ""
    HUB_EMAIL_SET_ARN        = var.own_email ? aws_sesv2_configuration_set.main[0].arn : ""
    HUB_EVENT_BUS_ARN        = awscc_eventsv2_event_bus.main.event_bus_arn
    HUB_WEB_SEARCH_REGION    = var.web_search_region
    HUB_POSTHOG_KEY          = var.posthog_key
    # One small database: few workers, and a pool that fits them (the default of 50 workers wants 52).
    WORKFLOW_POSTGRES_WORKER_CONCURRENCY = "8"
    WORKFLOW_POSTGRES_MAX_POOL_SIZE      = "10"
    # Reclaim an interrupted turn's lock in 30s on hub restart instead of waiting ~6 minutes.
    WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS = "30"
    },
    length(var.shared_chat_orgs) > 0 ? { HUB_SHARED_CHAT_ORGS = join(",", var.shared_chat_orgs) } : {},
    var.own_email ? {
      HUB_MAIL_QUEUE_URL      = aws_sqs_queue.events["mail"].url
      HUB_WAITS_QUEUE_URL     = aws_sqs_queue.events["waits"].url
      HUB_NEWCOMERS_QUEUE_URL = aws_sqs_queue.events["newcomers"].url
    } : {},
    var.cloudflare_sandbox ? { HUB_SANDBOX_URL = var.sandbox_url } : {},
    var.agentcore_memory ? {
      HUB_MEMORY_ID     = aws_bedrockagentcore_memory.main[0].id
      HUB_MEMORY_REGION = var.memory_region
    } : {},
    var.scheduler ? {
      HUB_SCHEDULER_GROUP     = aws_scheduler_schedule_group.main[0].name
      HUB_SCHEDULER_QUEUE_ARN = aws_sqs_queue.schedules[0].arn
      HUB_SCHEDULER_QUEUE_URL = aws_sqs_queue.schedules[0].url
      HUB_SCHEDULER_ROLE_ARN  = aws_iam_role.scheduler_delivery[0].arn
  } : {})
  logs = {
    for stream in ["hub", "cloudflared", "migrate", "events"] : stream => {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.this[stream == "cloudflared" ? "hub" : stream].name
        awslogs-region        = var.region
        awslogs-stream-prefix = stream
      }
    }
  }
}

resource "aws_ecs_task_definition" "hub" {
  family                   = "${local.name}-hub"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution["hub"].arn
  task_role_arn            = aws_iam_role.hub_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  # The hub stays first: the deploy workflow swaps the image of containerDefinitions[0].
  container_definitions = jsonencode([{
    name         = "hub"
    essential    = true
    image        = local.hub_image
    portMappings = [{ containerPort = 3000, protocol = "tcp" }]
    environment  = [for k, v in local.hub_environment : { name = k, value = v }]
    secrets = concat(
      [for k, s in aws_secretsmanager_secret.hub : { name = local.secrets[k][1], valueFrom = s.arn }],
      var.composio_apps ? [{ name = "COMPOSIO_API_KEY", valueFrom = aws_secretsmanager_secret.composio_api_key.arn }] : [],
      var.cloudflare_sandbox ? [{ name = "HUB_SANDBOX_SECRET", valueFrom = aws_secretsmanager_secret.sandbox_secret.arn }] : [],
    )
    # eve's public health route on loopback; the image has no curl, so node fetches it.
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/eve/v1/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
      interval    = 10
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    logConfiguration = local.logs["hub"]
    }, {
    name      = "cloudflared"
    essential = true
    image     = local.cloudflared_image
    # The image's own nonroot user, stated so a retagged image cannot run as root.
    user    = "65532:65532"
    command = ["tunnel", "--no-autoupdate", "run"]
    # Register with Cloudflare only once the hub answers, so the edge never routes to a cold hub.
    dependsOn        = [{ containerName = "hub", condition = "HEALTHY" }]
    secrets          = [{ name = "TUNNEL_TOKEN", valueFrom = aws_secretsmanager_secret.tunnel_token.arn }]
    logConfiguration = local.logs["cloudflared"]
  }])
}

# Run by the deploy workflow before the hub rolls: creates the database roles and eve's database,
# then applies the hub's migrations. Safe to rerun. It is the only task that holds the master
# password, read live from the RDS-managed secret.
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution["migrate"].arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name      = "migrate"
    essential = true
    image     = local.hub_image
    command   = ["sh", "-c", "node scripts/db-bootstrap.ts && node scripts/db-migrate.ts"]
    environment = [for k, v in {
      PGHOST     = aws_db_instance.main.address
      PGUSER     = aws_db_instance.main.username
      PGDATABASE = aws_db_instance.main.db_name
    } : { name = k, value = v }]
    secrets = [
      { name = "PGPASSWORD", valueFrom = "${local.db_master_secret_arn}:password::" },
      { name = "EVE_DATABASE_URL", valueFrom = aws_secretsmanager_secret.hub["database-url"].arn },
      { name = "HUB_DATABASE_URL", valueFrom = aws_secretsmanager_secret.hub["hub-database-url"].arn },
      { name = "EVENTS_DATABASE_URL", valueFrom = aws_secretsmanager_secret.events_database_url.arn },
    ]
    logConfiguration = local.logs["migrate"]
  }])
}

# The event subscribers (scripts/subscribers.ts, docs/schema.md section 5): one small task, from the
# hub's image, that takes events off the usage and audit queues and writes them as hub_events. It
# never holds the hub's secrets, and the hub never holds its database role.
resource "aws_ecs_task_definition" "events" {
  family                   = "${local.name}-events"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution["events"].arn
  task_role_arn            = aws_iam_role.events_task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name      = "events"
    essential = true
    image     = local.hub_image
    command   = ["node", "scripts/subscribers.ts"]
    environment = [for k, v in {
      AWS_REGION          = var.region
      HUB_USAGE_QUEUE_URL = aws_sqs_queue.events["usage"].url
      HUB_AUDIT_QUEUE_URL = aws_sqs_queue.events["audit"].url
    } : { name = k, value = v }]
    secrets          = [{ name = "EVENTS_DATABASE_URL", valueFrom = aws_secretsmanager_secret.events_database_url.arn }]
    logConfiguration = local.logs["events"]
  }])
}

resource "aws_ecs_service" "events" {
  name                   = "events"
  cluster                = aws_ecs_cluster.main.id
  task_definition        = aws_ecs_task_definition.events.arn
  desired_count          = 1
  enable_execute_command = false
  capacity_provider_strategy {
    capacity_provider = var.use_fargate_spot ? "FARGATE_SPOT" : "FARGATE"
    weight            = 1
  }
  # As the hub: a public IP instead of a NAT gateway, and the hub's group, which admits nothing and
  # may reach the database. Two copies overlap during a deploy; FIFO keeps each person's order.
  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.hub.id]
    assign_public_ip = true
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  # The deploy workflow rolls new revisions; tofu owns everything else.
  lifecycle {
    ignore_changes = [task_definition]
  }
  depends_on = [aws_ecs_cluster_capacity_providers.main]
}

resource "aws_ecs_service" "hub" {
  name                   = "hub"
  cluster                = aws_ecs_cluster.main.id
  task_definition        = aws_ecs_task_definition.hub.arn
  desired_count          = 1
  enable_execute_command = false
  # A Spot interruption only stops the task; the service starts a new one.
  capacity_provider_strategy {
    capacity_provider = var.use_fargate_spot ? "FARGATE_SPOT" : "FARGATE"
    weight            = 1
  }
  # Public subnets and a public IP instead of a NAT gateway; the security group admits nothing.
  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.hub.id]
    assign_public_ip = true
  }
  # Stop, then start: eve's Postgres world serves one eve version at a time, and the new task's
  # migrations must run with the old one stopped.
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  # AWS refuses a maximum of 100% while AZ rebalancing is on; with one task it rebalances nothing.
  availability_zone_rebalancing = "DISABLED"
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  # The deploy workflow rolls new revisions; tofu owns everything else.
  lifecycle {
    ignore_changes = [task_definition]
  }
  depends_on = [aws_ecs_cluster_capacity_providers.main]
}
