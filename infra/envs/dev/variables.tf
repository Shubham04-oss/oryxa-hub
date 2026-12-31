variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "env" {
  type    = string
  default = "dev"
}

# Apart from mandate's 10.40.0.0/16, so the two can be peered if that is ever wanted.
# AgentCore Web Search is not in Mumbai; the hub calls it in this region with its task role.
variable "web_search_region" {
  type    = string
  default = "ap-northeast-1"
}

variable "vpc_cidr" {
  type    = string
  default = "10.50.0.0/16"
}

locals {
  name = "oryxa-hub-${var.env}"
  tags = {
    project    = "oryxa-hub"
    env        = var.env
    managed_by = "opentofu"
  }
}

# No default: check what is offered first (docs/deploy.md step 2). 18 or later, for uuidv7().
variable "db_engine_version" {
  type = string
  validation {
    condition     = tonumber(split(".", var.db_engine_version)[0]) >= 18
    error_message = "PostgreSQL 18 or later is needed (docs/schema.md)."
  }
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "db_deletion_protection" {
  type    = bool
  default = true
}

# Dev keeps a final snapshot by default; set true to destroy without one.
variable "db_skip_final_snapshot" {
  type    = bool
  default = false
}

variable "domain" {
  type        = string
  description = "The Cloudflare zone, e.g. example.com; the web app and the hub are served at hub.<domain>"
}

variable "cloudflare_zone_id" {
  type = string
}

variable "cloudflare_account_id" {
  type        = string
  description = "The account that owns the zone; the tunnel is an account resource"
}

# A Spot interruption restarts the task: the odd minute of downtime, at about a third of the price.
variable "use_fargate_spot" {
  type    = bool
  default = true
}

variable "ai_gateway_url" {
  type        = string
  description = "https://gateway.ai.cloudflare.com/v1/<account_id>/<gateway_id>/compat"
}

variable "model_default" {
  type        = string
  description = "HUB_MODEL as the gateway names it: a dynamic route or provider/model"
}

# No default: a wrong size silently breaks compaction, so it is stated next to the model it belongs to.
variable "model_context_tokens" {
  type        = number
  description = "HUB_MODEL_CONTEXT_TOKENS: that model's context window in tokens, e.g. 200000"
  validation {
    condition     = var.model_context_tokens >= 1 && floor(var.model_context_tokens) == var.model_context_tokens
    error_message = "A whole number of tokens."
  }
}

# Public, not a secret: it is in every sign-in URL. The API key is a secret (secrets.tf).
variable "edge_rate_limit" {
  description = "Count sign-in requests per address at Cloudflare's edge. Off while the zone's one rate-limit ruleset is another stack's."
  type        = bool
  default     = false
}

variable "own_email" {
  description = "Send the sign-in codes ourselves, as signin@<domain> through SES. Off, WorkOS sends them. The domain must be verified in SES first (docs/deploy.md, Email)."
  type        = bool
  default     = false
}

variable "workos_client_id" {
  type        = string
  description = "The WorkOS application the web app signs people in with (client_...)"
  validation {
    condition     = can(regex("^client_[0-9A-Za-z]+$", var.workos_client_id))
    error_message = "A WorkOS client id: client_ followed by letters and digits."
  }
}

# Not a secret (the owner's call, ORY-378). No default, so an empty list is a choice, not an accident.
variable "signup_allow" {
  type        = string
  description = "HUB_SIGNUP_ALLOW: comma-separated addresses and domains that may sign up; empty means nobody"
}

# Public, not a secret: a project's token can only send, and a web page would carry it openly. The
# account's own keys (phx_...) can read, so they are refused here.
variable "posthog_key" {
  type        = string
  description = "HUB_POSTHOG_KEY: the PostHog EU project's token (phc_...); empty sends no telemetry"
  default     = ""
  validation {
    condition     = can(regex("^(phc_[0-9A-Za-z]+)?$", var.posthog_key))
    error_message = "A PostHog project token (phc_...), never a personal key (phx_...)."
  }
}

# The hub does not start with an entry that is no id, so one is refused here.
variable "shared_chat_orgs" {
  type        = list(string)
  description = "HUB_SHARED_CHAT_ORGS: the ids of the organizations that have shared chats, a beta (docs/deploy.md, Shared chats); empty means nobody"
  default     = []
  validation {
    condition     = alltrue([for id in var.shared_chat_orgs : can(regex("^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", id))])
    error_message = "Each is an organization's id in the hub's database, a lowercase UUID; not a name, and not WorkOS's org_..."
  }
}

variable "composio_apps" {
  type        = bool
  description = "Let people connect apps through Composio: the hub then reads COMPOSIO_API_KEY. Set the secret's value first (docs/deploy.md, Connected apps)"
  default     = false
}

variable "agentcore_memory" {
  type        = bool
  description = "Enable scoped per-person AWS Bedrock AgentCore Memory: provisions the memory resource, extraction strategies, least-privilege IAM on hub_task, and HUB_MEMORY_ID/HUB_MEMORY_REGION."
  default     = false
}

variable "scheduler" {
  type        = bool
  description = "Enable AWS EventBridge Scheduler + SQS FIFO dynamic schedules (Morning Brief): provisions schedule group, FIFO queues, delivery role, least-privilege hub IAM, alarms, and HUB_SCHEDULER_* env vars."
  default     = false
}

variable "memory_region" {
  type        = string
  description = "AWS region for the AgentCore Memory resource and HUB_MEMORY_REGION."
  default     = "ap-south-1"
  validation {
    condition     = can(regex("^[a-z]{2}-[a-z0-9-]+-[0-9]$", var.memory_region))
    error_message = "memory_region must be a valid AWS region name, e.g. ap-south-1."
  }
}

variable "cloudflare_sandbox" {
  type        = bool
  description = "Enable per-person Cloudflare Container VMs: creates the R2 bucket, /live/* Worker route, and injects HUB_SANDBOX_URL and HUB_SANDBOX_SECRET into the hub container only."
  default     = false
}

variable "sandbox_url" {
  type        = string
  description = "HUB_SANDBOX_URL: https URL of the Cloudflare Worker that manages per-person VMs; empty while cloudflare_sandbox is off."
  default     = ""
  validation {
    condition     = var.sandbox_url == "" || can(regex("^https://[A-Za-z0-9.-]+(:[0-9]+)?(/.*)?$", var.sandbox_url))
    error_message = "sandbox_url must be empty or start with https://."
  }
  validation {
    condition     = !var.cloudflare_sandbox || var.sandbox_url != ""
    error_message = "sandbox_url must be set when cloudflare_sandbox is true."
  }
}

variable "sandbox_worker_name" {
  type        = string
  description = "Cloudflare Worker script name serving /live/* for per-person VMs (vm/wrangler.jsonc)."
  default     = "oryxa-hub-dev-vm"
  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9_-]{0,62}$", var.sandbox_worker_name))
    error_message = "sandbox_worker_name must be a valid Cloudflare Worker script name."
  }
}

# The first apply has no image yet: the service fails to start until the first deploy.
variable "image_tag" {
  type    = string
  default = "bootstrap"
}

variable "github_repository" {
  type    = string
  default = "Shubham04-oss/oryxa-hub"
}

# GitHub's immutable subject (owner and repo ids), so a renamed or re-created repo cannot take the role.
# `gh api repos/OWNER/REPO/actions/oidc/customization/sub` prints it as sub_claim_prefix.
variable "github_oidc_sub_prefix" {
  type    = string
  default = "repo:Shubham04-oss@218535561/oryxa-hub@1500382550"
}

variable "github_oidc_provider_arn" {
  type        = string
  default     = ""
  description = "ARN of an existing GitHub OIDC provider in the account; empty creates one"
}
