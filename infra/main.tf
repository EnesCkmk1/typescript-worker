terraform {
  required_version = "~> 1.12.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.31.0"
    }
  }
}

variable "endpoint" {
  type = string
  validation {
    condition     = can(regex("^https://127[.]0[.]0[.]1:[0-9]+$", var.endpoint))
    error_message = "Use an HTTPS AWS Emulator endpoint on 127.0.0.1."
  }
}

variable "ca_file" {
  type = string
}

provider "aws" {
  region                      = "us-east-1"
  access_key                  = "emulator"
  secret_key                  = "emulator"
  custom_ca_bundle            = var.ca_file
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  skip_region_validation      = true

  endpoints {
    dynamodb = var.endpoint
    sqs      = var.endpoint
  }
}

resource "aws_sqs_queue" "jobs" {
  name                       = "worker-jobs"
  visibility_timeout_seconds = 3
}

resource "aws_dynamodb_table" "results" {
  name         = "worker-results"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "jobId"

  attribute {
    name = "jobId"
    type = "S"
  }
}

output "queue_url" {
  value = aws_sqs_queue.jobs.url
}

output "table_name" {
  value = aws_dynamodb_table.results.name
}
