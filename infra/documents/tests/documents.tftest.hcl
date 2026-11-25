# Terraform mock-provider tests: no AWS account or resources are used.
mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn = "arn:aws:s3:::test-ehr-documents"
      id  = "test-ehr-documents"
    }
  }
}

# apply runs against the mock provider above, so it creates no real AWS resources.
# Assertions protect the storage/access guarantees the application depends on.
run "private_versioned_encrypted_bucket" {
  command = apply

  assert {
    condition = (
      aws_s3_bucket_public_access_block.documents.block_public_acls &&
      aws_s3_bucket_public_access_block.documents.block_public_policy &&
      aws_s3_bucket_public_access_block.documents.ignore_public_acls &&
      aws_s3_bucket_public_access_block.documents.restrict_public_buckets
    )
    error_message = "All public access protections must stay enabled."
  }
  assert {
    condition     = aws_s3_bucket_ownership_controls.documents.rule[0].object_ownership == "BucketOwnerEnforced"
    error_message = "Object ACLs must stay disabled."
  }
  assert {
    condition     = aws_s3_bucket_versioning.documents.versioning_configuration[0].status == "Enabled"
    error_message = "Versioning is required to pin verified downloads."
  }
  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.documents.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256"
    error_message = "Uploaded objects must use SSE-S3."
  }
  assert {
    condition     = !aws_s3_bucket.documents.force_destroy
    error_message = "Destroying infrastructure must not silently delete files."
  }
  assert {
    condition     = jsondecode(aws_iam_policy.documents.policy).Statement[0].Resource == "arn:aws:s3:::test-ehr-documents/documents/*"
    error_message = "Runtime object permissions must stay inside the document prefix."
  }
  assert {
    condition     = jsondecode(aws_s3_bucket_policy.documents.policy).Statement[0].Condition.Bool["aws:SecureTransport"] == "false"
    error_message = "The bucket must deny unencrypted transport."
  }
}

# A deliberate invalid input must fail variable validation during planning.
run "reject_wildcard_browser_origins" {
  command = plan
  variables {
    allowed_origins = ["*"]
  }
  expect_failures = [var.allowed_origins]
}
