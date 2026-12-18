terraform {
  required_version = ">= 1.10"

  # The bucket is passed at init (`-backend-config=bucket=...`) so no account-specific name is in git.
  backend "s3" {
    key          = "oryxa-hub/dev/terraform.tfstate"
    region       = "ap-south-1"
    encrypt      = true
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.73"
    }
    # The new EventBridge Custom Event Bus (AWS::EventsV2) is in awscc only, from 1.104.
    awscc = {
      source  = "hashicorp/awscc"
      version = "~> 1.111"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.29"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}
