# Credentials come from the environment: an AWS profile and CLOUDFLARE_API_TOKEN (docs/deploy.md).
provider "aws" {
  region = var.region
  default_tags {
    tags = local.tags
  }
}

provider "awscc" {
  region = var.region
}

provider "cloudflare" {}
