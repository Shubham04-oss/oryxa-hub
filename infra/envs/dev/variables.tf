variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "env" {
  type    = string
  default = "dev"
}

# Apart from mandate's 10.40.0.0/16, so the two can be peered if that is ever wanted.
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
  description = "The Cloudflare zone, e.g. example.com; the hub is served at hub.<domain>"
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
variable "workos_client_id" {
  type        = string
  description = "The WorkOS application the web app signs people in with (client_...)"
  validation {
    condition     = can(regex("^client_[0-9A-Za-z]+$", var.workos_client_id))
    error_message = "A WorkOS client id: client_ followed by letters and digits."
  }
}

# The web app's origin. A state-changing request carrying the session cookie from anywhere else is
# refused (docs/auth.md, section 3.2).
variable "web_origin" {
  type        = string
  description = "The web app's origin, e.g. https://app.example.com: https, no path"
  validation {
    condition     = can(regex("^https://[a-z0-9.-]+(:[0-9]+)?$", var.web_origin))
    error_message = "An https origin with no path, such as https://app.example.com."
  }
}

variable "slack_team_id" {
  type        = string
  description = "The one Slack workspace the app serves (T...)"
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
