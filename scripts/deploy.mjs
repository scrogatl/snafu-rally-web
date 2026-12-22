// SPDX-License-Identifier: GPL-3.0-or-later
// Last step of npm run deploy (SPEC 7.4): wrangler deploy with the git commit as the version's tag
// and message, so the Deployments tab in the Cloudflare dashboard says which commit is live.
// Uncommitted changes to tracked files are said too: then the commit alone is not what was deployed.
// No dependencies. Usage: node scripts/deploy.mjs [extra wrangler args]
import { execFileSync, spawnSync } from 'node:child_process';

const MAX_MESSAGE = 100;   // Cloudflare's limit for a version message
const MAX_TAG = 25;        // and for a tag

// { branch, sha, subject, dirty } -> { tag, message }
export function versionLabel({ branch, sha, subject, dirty }) {
  const tag = `${sha}${dirty ? '-dirty' : ''}`.slice(0, MAX_TAG);
  const suffix = dirty ? ' (plus uncommitted changes)' : '';
  let message = `${branch} ${sha} ${subject}`.replace(/\s+/g, ' ').trim();
  if (message.length + suffix.length > MAX_MESSAGE) {
    message = `${message.slice(0, MAX_MESSAGE - suffix.length - 3).trimEnd()}...`;
  }
  return { tag, message: message + suffix };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

// Workers Builds checks out a commit, not a branch: it names the branch in WORKERS_CI_BRANCH.
function gitInfo() {
  try {
    let branch = git('rev-parse', '--abbrev-ref', 'HEAD');
    if (branch === 'HEAD') branch = process.env.WORKERS_CI_BRANCH || 'detached';
    return {
      branch,
      sha: git('rev-parse', '--short=7', 'HEAD'),
      subject: git('log', '-1', '--format=%s'),
      dirty: git('status', '--porcelain', '--untracked-files=no') !== '',
    };
  } catch {
    return null;   // not a git checkout: deploy without a label
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const info = gitInfo();
  // --env= names the top level (production): the file also has env.dev.
  const args = ['wrangler', 'deploy', '-c', 'wrangler.deploy.jsonc', '--env=', ...process.argv.slice(2)];
  if (info) {
    const { tag, message } = versionLabel(info);
    args.push('--tag', tag, '--message', message);
    console.log(`Deploying ${message}`);
  } else {
    console.log('Not a git checkout: deploying without a commit label.');
  }
  const r = spawnSync('npx', args, { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
