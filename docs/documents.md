# Private patient document uploads

Use the Documents screen or the link beside a patient in the registry. Clinicians
and administrators can select a chart; patients can only select their own chart.
PDF, PNG, and JPEG files up to 10 MiB are supported. The UI labels this limit as
10 MB. Use synthetic learning files.

## What happens during an upload

1. The browser requests an upload from the Next.js API proxy using its existing
   session cookie. Write requests must have the configured application origin.
2. Express verifies the Cognito token, chart permission, filename, MIME type, and
   size. The server chooses the document ID, bucket, and opaque object key.
3. Express creates a pending document row and returns a five-minute S3 POST form.
   The form binds an exact key, MIME type, exact byte count, document metadata,
   and AES256 encryption. It cannot grant access to another key or bucket.
4. The browser posts the file directly to S3. File bytes do not pass through
   Next.js or Express. No permanent AWS credential is returned to the browser;
   the signed form itself is a temporary upload capability.
5. The browser asks Express to confirm the upload. Express checks S3 object
   metadata, size, encryption, version ID, and the first bytes of that exact
   version. The filename extension and file signature must match the declared type.
6. The server marks the row ready and stores the verified S3 version ID.
7. Downloads require another permission check and receive a one-minute signed
   URL for that exact version, with attachment and no-store response headers.

Signed forms can be reused before expiry, but replacing the current object does
not replace the version pinned in a ready document record. The implementation
requires S3 versioning; unversioned storage is rejected.

Only the uploader or an administrator can confirm a pending upload. Confirmation
is repeatable and preserves the first verified version. Pending uploads expire
after fifteen minutes, allowing time to retry confirmation after an interrupted
request. The UI exposes Verify upload for this case. Start a fresh upload if it
has expired. Existing seeded filenames are labeled Sample record and have no
download action because their files were never uploaded.

File signature checks are not a malware scanner. Active content in PDFs and
uploaded files is not scanned or parsed; downloads are forced as attachments.
Automated scanning/event processing is a separate future feature.

## AWS setup

The module in `infra/documents` creates only a dedicated document bucket and a
runtime IAM policy. It does not create the EC2/RDS resources in `infra/terraform`.
It defaults to Ohio (`us-east-2`), matching the Cognito pool.

AWS deployment access is separate from Cognito app login. A clinician's Cognito
account cannot create buckets or sign AWS requests. Install the AWS CLI v2 and
Terraform 1.7 or later (1.5 is sufficient to deploy; mock tests require 1.7+).
Set up AWS IAM Identity Center access to your development account, then configure
a local profile. Do not use root credentials or commit access keys.

From the repository root:

```bash
aws configure sso --profile ehr-dev
aws sso login --profile ehr-dev
export AWS_PROFILE=ehr-dev

terraform -chdir=infra/documents init
terraform -chdir=infra/documents plan
terraform -chdir=infra/documents apply

node scripts/configure-documents.mjs
npm run db:migrate
npm run dev
```

The deployment identity needs permission to configure S3 buckets and create the
managed IAM policy. Grant it through your development account's permission set.
The app uses the AWS SDK's standard credential chain, including the logged-in
profile. Rerun `aws sso login --profile ehr-dev` when that session expires.

`configure-documents.mjs` reads the public Terraform outputs and updates only
`S3_DOCUMENTS_BUCKET` and `AWS_REGION` in `apps/server/.env`, preserving existing
database/Cognito settings. The app needs a restart after environment changes.
Keep `AWS_PROFILE=ehr-dev` exported when starting it; alternatively set that
profile name in the server's local `.env`. The client secret in Next.js remains
unrelated to AWS deployment credentials.

## Bucket and IAM configuration

Terraform defines:

- All four S3 public access protections enabled.
- Bucket-owner-enforced ownership, disabling object ACLs.
- SSE-S3 encryption and an HTTPS-only bucket policy.
- Versioning, required for downloads of verified object versions.
- CORS allowing the exact configured frontend origins; localhost:3000 by default.
- A runtime policy granting PutObject/GetObject/GetObjectVersion under
  `documents/*`, plus ListBucket for correct missing-object detection.
- `force_destroy = false`, protecting stored files from accidental infrastructure
  teardown.

The runtime policy doesn't grant delete access. Terraform outputs its ARN. You can
attach it to a regular existing IAM role by supplying `app_role_name`, for example
the EC2 instance role when hosting later. For an IAM Identity Center profile,
grant runtime access through its permission set instead of editing the reserved
SSO role directly. The bucket policy never grants public access; CORS does not
replace authentication or authorization.

Override `allowed_origins` when the frontend moves to another port/domain. Origins
contain only scheme, hostname, and optional port; they have no path or trailing
slash. For a hosted application use HTTPS.

## Cost and teardown

S3 storage, object versions, requests, and applicable downloads can incur charges.
This setup uses SSE-S3 rather than a separate KMS key and requires no hosted
application server. Test with a few small files and monitor the AWS bill.

Interrupted uploads can leave pending database rows or unreferenced S3 objects.
They are not automatically purged yet. Versioning retains replaced files, so do
not configure noncurrent-version expiration without considering pinned downloads.

To remove this learning environment:

1. Stop uploads and export anything you want to retain.
2. In S3, empty **this module's bucket**, including all object versions and delete
   markers. This permanently deletes its files. Do not empty unrelated buckets.
3. From the same checkout and AWS profile, run:
   ```bash
   terraform -chdir=infra/documents plan -destroy
   terraform -chdir=infra/documents destroy
   ```
4. Remove `S3_DOCUMENTS_BUCKET` from the server environment and restart the app.
   Document metadata stays in PostgreSQL; downloads of deleted files no longer work.

## Troubleshooting

- **Document storage unavailable:** deploy the module, run the configuration
  helper, restart the API, and check the AWS profile login and permissions.
- **Browser upload fails:** check the exact origin in bucket CORS, profile expiry,
  system time, and the signed form's five-minute lifetime. Do not add an ACL or
  manually set multipart Content-Type; the browser sets the form boundary.
- **Verification rejects the file:** check that it is a real PDF/PNG/JPEG with a
  matching extension, that versioning is enabled, and that no proxy changed it.
- **Missing columns:** run `npm run db:migrate`. Migration 003 adds upload metadata
  while preserving existing records and labeling them as samples.
- **SSO permission issue:** bucket deployment permissions and runtime document
  permissions are different. Use the generated managed-policy ARN for the runtime
  identity. Keep AWS permissions out of the browser and Cognito user attributes.

## Verification

```bash
npm run build
npm run test --workspace apps/server
node_modules/.bin/tsx --test apps/web/lib/ehr-proxy.test.ts
npm run test:integration --workspace apps/server
node scripts/smoke-auth.mjs

terraform -chdir=infra/documents init -backend=false
terraform -chdir=infra/documents validate
terraform -chdir=infra/documents test
```

PostgreSQL tests create and remove disposable local databases. They simulate S3
responses to test pending/ready states, version pinning, access checks, missing or
invalid uploads, expiry, and chart filters. Signing tests use fake credentials
and inspect real SDK-generated policies. Terraform tests use a mock provider;
they create no AWS resources and require no AWS login.

After real AWS deployment, verify a small upload/download, private object access,
patient isolation, and an interrupted upload's confirmation retry. A live S3 upload
is not covered by the simulated tests.

References:
- https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html
- https://developer.hashicorp.com/terraform/install
- https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html
- https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-HTTPPOSTConstructPolicy.html
- https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html

## Code reading notes

The code comments explain the boundaries between the systems:

| File | What to learn |
| --- | --- |
| `apps/web/components/documents-workspace.tsx` | Reserve metadata, upload bytes directly to S3, then confirm; refresh pending rows after failures. |
| `apps/web/lib/ehr-proxy.ts` | Restrict forwarded paths and small JSON bodies before sending requests to Express. |
| `apps/server/src/features/documents/document.service.ts` | Enforce chart permissions, coordinate pending/ready states, and record the verified S3 version. |
| `apps/server/src/features/documents/document.storage.ts` | Sign constrained forms, inspect uploaded bytes, and sign downloads for a specific version. |
| `infra/documents/main.tf` | Separate private bucket settings, browser CORS, IAM permissions, and Terraform state. |
| `scripts/configure-documents.mjs` | Read infrastructure outputs into local configuration without deploying resources. |

Tests explain which dependencies are real and which are simulated. The database
tests use real PostgreSQL with fake storage; SDK signing tests inspect locally
generated signatures; Terraform mock tests check configuration without creating
resources. A real upload is still needed to verify deployed AWS permissions,
browser CORS, and connectivity together.
