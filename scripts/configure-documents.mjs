// Read only the public bucket outputs and preserve all existing server settings.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Resolve from this script's location so the command works from any directory.
// Terraform state is the source of truth for the deployed bucket's actual name.
const root = fileURLToPath(new URL('../', import.meta.url));
try {
  // output -json reads values from existing Terraform state; it does not deploy
  // resources. TERRAFORM_BIN optionally selects a non-PATH Terraform executable.
  const outputs = JSON.parse(execFileSync(process.env.TERRAFORM_BIN ?? 'terraform', [
    `-chdir=${join(root, 'infra/documents')}`, 'output', '-json',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const bucket = outputs.documents_bucket_name?.value;
  const region = outputs.documents_region?.value;
  // Read only the expected public outputs. Refuse missing/malformed values instead
  // of writing an unusable environment file or accepting unexpected line content.
  if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      typeof region !== 'string' || !/^[a-z]{2}-[a-z]+-\d$/.test(region)) {
    throw new Error('missing outputs');
  }
  const path = join(root, 'apps/server/.env');
  let content = existsSync(path) ? readFileSync(path, 'utf8') : '';
  // Update only the two storage settings, leaving Cognito and database values
  // untouched. SDK credentials remain in the AWS profile, never this helper's output.
  for (const [key, value] of [['S3_DOCUMENTS_BUCKET', bucket], ['AWS_REGION', region]]) {
    const pattern = new RegExp(`^${key}=.*$`, 'gm');
    content = pattern.test(content) ? content.replace(pattern, `${key}=${value}`) : content.trimEnd() + `\n${key}=${value}\n`;
  }
  // New files are readable/writable only by their owner. The server loads these
  // variables at startup, which is why changing them requires an app restart.
  writeFileSync(path, content, { mode: 0o600 });
  console.log('Updated apps/server/.env with the document bucket and region. Restart the app using your AWS profile.');
} catch {
  console.error('Could not read document bucket outputs. Deploy infra/documents first, using the same Terraform state directory.');
  process.exitCode = 1;
}
