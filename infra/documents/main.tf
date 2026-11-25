# This is a standalone Terraform root: deploying it does not deploy the EC2/RDS stack.
# init installs providers; plan previews changes; apply creates resources and records
# their identities in state. Keep state private and retain it for future updates.
terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

# AWS_PROFILE selects CLI/SDK deployment credentials; Cognito credentials are unrelated.
provider "aws" {
  region = var.region
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "project_name" {
  type    = string
  default = "aws-ehr"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,23}$", var.project_name))
    error_message = "Use a lowercase project name of 2–24 letters, digits, or hyphens."
  }
}

# CORS controls browser cross-origin access, not who can access private objects.
# Uploads still require a signed form backed by an authorized AWS identity.
variable "allowed_origins" {
  description = "Exact browser origins allowed to upload. Replace localhost for a hosted frontend."
  type        = list(string)
  default     = ["http://localhost:3000"]
  validation {
    condition = length(var.allowed_origins) > 0 && alltrue([
      for origin in var.allowed_origins : can(regex("^(https://[a-zA-Z0-9.-]+(:[0-9]+)?|http://localhost(:[0-9]+)?)$", origin))
    ])
    error_message = "Use explicit HTTPS origins or HTTP localhost origins without paths or wildcards."
  }
}

variable "app_role_name" {
  description = "Optional existing IAM role to attach the document policy to. Use your development role or future EC2 role."
  type        = string
  default     = null
}

# S3 bucket names are globally unique; Terraform appends a suffix to this prefix.
# force_destroy=false refuses to silently delete stored files during teardown.
resource "aws_s3_bucket" "documents" {
  bucket_prefix = "${var.project_name}-documents-"
  force_destroy = false
  tags          = { Name = "${var.project_name}-documents", Purpose = "EHR learning documents" }
}

# All four safeguards prevent public policies/ACLs from exposing patient files.
resource "aws_s3_bucket_public_access_block" "documents" {
  bucket                  = aws_s3_bucket.documents.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Disable per-object ACLs: access is governed by IAM and bucket policies instead.
resource "aws_s3_bucket_ownership_controls" "documents" {
  bucket = aws_s3_bucket.documents.id
  rule { object_ownership = "BucketOwnerEnforced" }
}

# SSE-S3 encrypts stored bytes with S3-managed keys; the policy below also requires
# uploads to explicitly request AES256, as our signed POST forms do.
resource "aws_s3_bucket_server_side_encryption_configuration" "documents" {
  bucket = aws_s3_bucket.documents.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

# Confirmation records an immutable version ID so later overwrites cannot change
# the verified download. Old versions consume storage until explicitly removed.
resource "aws_s3_bucket_versioning" "documents" {
  bucket = aws_s3_bucket.documents.id
  versioning_configuration { status = "Enabled" }
}

# The browser sends bytes directly here, bypassing Express and Next.js body limits.
# Exact frontend origins must match scheme, hostname, and port.
resource "aws_s3_bucket_cors_configuration" "documents" {
  bucket = aws_s3_bucket.documents.id
  cors_rule {
    allowed_origins = var.allowed_origins
    allowed_methods = ["POST", "GET", "HEAD"]
    allowed_headers = ["*"]
    expose_headers  = ["ETag", "x-amz-version-id"]
    max_age_seconds = 300
  }
}

# Explicit Deny overrides Allow: reject HTTP and uploads without SSE-S3.
# Principal="*" here denies unsafe requests; it does not grant public access.
# The transport rule covers both the bucket ARN and every object ARN.
resource "aws_s3_bucket_policy" "documents" {
  bucket = aws_s3_bucket.documents.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport", Effect = "Deny", Principal = "*", Action = "s3:*"
        Resource  = [aws_s3_bucket.documents.arn, "${aws_s3_bucket.documents.arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "RequireSSES3", Effect = "Deny", Principal = "*", Action = "s3:PutObject"
        Resource  = "${aws_s3_bucket.documents.arn}/*"
        Condition = { StringNotEquals = { "s3:x-amz-server-side-encryption" = "AES256" } }
      }
    ]
  })
  depends_on = [aws_s3_bucket_public_access_block.documents]
}

# Creating a policy does not grant permissions until it is attached to an identity.
# Object permissions cover only documents/*; GetObjectVersion enables pinned reads.
# ListBucket lets HEAD distinguish a missing object (404) from denied access (403).
resource "aws_iam_policy" "documents" {
  name_prefix = "${var.project_name}-documents-"
  description = "Document uploads, verification, and version-specific downloads in one private bucket."
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow", Action = ["s3:PutObject", "s3:GetObject", "s3:GetObjectVersion"]
        Resource = "${aws_s3_bucket.documents.arn}/documents/*"
      },
      {
        Effect   = "Allow", Action = ["s3:ListBucket"]
        Resource = aws_s3_bucket.documents.arn
      }
    ]
  })
}

# Optional attachment to an existing runtime role; null creates no attachment.
# The future EC2 role and your local development identity need appropriate access.
resource "aws_iam_role_policy_attachment" "documents" {
  count      = var.app_role_name == null ? 0 : 1
  role       = var.app_role_name
  policy_arn = aws_iam_policy.documents.arn
}

# The configuration helper reads these outputs from state; names/ARNs are not secrets.
output "documents_bucket_name" { value = aws_s3_bucket.documents.id }
output "documents_region" { value = var.region }
output "documents_policy_arn" { value = aws_iam_policy.documents.arn }
