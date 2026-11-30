# GitHub Actions: first CI workflow

`.github/workflows/ci.yml` runs automatically on pushes and pull requests. You can
also run it from **Actions → CI → Run workflow** after it reaches your default
branch. GitHub runs the commands on disposable Ubuntu machines called runners.

## Enable it on GitHub

1. Review and commit the workflow, this guide, and the Terraform formatting change.
2. Push your branch to GitHub. Open **Actions → CI** to view the run and expand
   each step's logs. If repository Actions are disabled, enable them under
   **Settings → Actions → General**. Organization policies may require an admin.
3. Open a pull request. Both **Application checks** and **Terraform checks** should
   appear as checks on the PR. A failed command fails its job and blocks later
   steps in that job; the other job can continue independently.
4. After the first successful run, protect your default branch through
   **Settings → Rules → Rulesets**, or branch protection settings where available.
   Require a pull request and these two status checks before merging. Availability
   depends on your GitHub plan and repository visibility.

You do not need GitHub secrets, a local AWS login, or an AWS connection for this
workflow. The checked-in database password and session settings are synthetic
values used only on the runner. Never replace them with production values.

## What the jobs teach

**Application checks** installs the exact npm lockfile tree, runs backend and
frontend unit tests, tests against a temporary PostgreSQL 16 service, builds both
apps, then runs the existing HTTP authentication smoke script. The integration
script tests both an empty database and adoption of the old schema. Neither your
local Docker volume nor your deployed AWS database is used.

**Terraform checks** verifies formatting across both modules, downloads provider
plugins without initializing remote state, validates both configurations, and
runs the document module's mock-provider tests. No real AWS plan or apply runs.
These checks cannot prove your deployed IAM permissions or S3 CORS are correct;
live upload/download verification remains separate.

The two jobs run independently. Comments in the YAML explain triggers,
permissions, concurrency, service health checks, and individual steps. npm is the
package manager used by CI; update `package-lock.json` when dependencies change.
Application linting is not included yet because this repo has no ESLint
configuration; `next lint` would prompt for interactive setup.

## Troubleshooting

- **npm ci fails:** update the npm lockfile with your intended dependency changes
  locally, commit it, and retry. Do not substitute `npm install` in CI.
- **PostgreSQL tests fail:** inspect the integration step and service logs. CI uses
  a dedicated database and needs no manually created Cognito users.
- **Formatting fails:** run `terraform fmt -recursive infra`, review the diff, and
  commit it.
- **Provider installation fails:** the runner must reach the Terraform registry.
  Keep the document provider lockfile committed; do not copy local `.terraform`
  directories into Git.
- **Cached provider checksum mismatch:** CI uses Linux AMD64, while local Apple
  Silicon development uses macOS ARM64. With `-lockfile=readonly`, initialization
  cannot record a missing platform-specific unpacked-package (`h1:`) checksum.
  Generate the checksums from the provider's signed registry packages and commit
  the updated lockfile before rerunning CI:

  ```bash
  terraform -chdir=infra/documents providers lock -platform=darwin_arm64 -platform=linux_amd64
  ```

  Repeat this after intentional provider updates. Keep checksum verification and
  read-only initialization enabled; the lock command does not deploy resources or
  change Terraform state.
- **Checks do not appear:** confirm that the workflow was pushed and Actions are
  permitted. Fork PRs may need a maintainer to approve the first run.

CI consumes GitHub Actions runner minutes; check your account's included usage
and spending controls. The workflow starts no additional AWS resources.

## Next: deployment automation

This is continuous integration (CI). It validates changes but does not deploy the
application or update the document bucket. Add continuous delivery (CD) separately:

1. Create a separate private, versioned S3 state bucket and migrate the existing
   document module state into it. Enable native state locking; do not discard the
   local state or accidentally recreate the deployed bucket.
2. Configure GitHub OIDC and a narrowly scoped AWS IAM role tied to this repository
   and approved deployment context. Do not store permanent AWS keys in GitHub.
3. Add a trusted, manually triggered workflow that produces a Terraform plan,
   obtains deployment approval, and applies that same plan. Account for your
   GitHub plan's environment approval features before relying on them.
4. Once infrastructure delivery works, add app deployment to EC2, health checks,
   and a rollback procedure. The existing hosting module currently serves an
   Nginx placeholder rather than running Next.js and Express.

References:

- [PostgreSQL service containers](https://docs.github.com/en/actions/tutorials/use-containerized-services/create-postgresql-service-containers)
- [Node setup and npm caching](https://github.com/actions/setup-node)
- [Terraform provider mocking](https://developer.hashicorp.com/terraform/language/tests/mocking)
- [Provider checksums across platforms](https://developer.hashicorp.com/terraform/cli/commands/providers/lock)
- [GitHub OIDC with AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
