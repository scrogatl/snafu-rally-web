// SPDX-License-Identifier: GPL-3.0-or-later
// Refuses to deploy a config that is not ready (SPEC 7.4). No dependencies.
// Usage: node scripts/check-config.mjs [path/to/wrangler.jsonc]
import { readFileSync } from 'node:fs';

// Removes // and /* */ comments outside strings, and trailing commas, so JSON.parse can read it.
export function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

// Every string in the value, with the field path it sits at.
function strings(value, path, found = []) {
  if (typeof value === 'string') found.push([path, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${path}[${i}]`, found));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) strings(v, path ? `${path}.${k}` : k, found);
  }
  return found;
}

export function checkConfig(config) {
  const problems = [];
  const top = { ...config };
  delete top.env;

  for (const [path, value] of strings(top, '')) {
    if (value.includes('REPLACE-WITH')) problems.push(`${path} still has a placeholder: ${value}`);
  }
  for (const [i, route] of (config.routes || []).entries()) {
    const pattern = typeof route === 'string' ? route : route.pattern || '';
    if (pattern.includes('example.com')) problems.push(`routes[${i}].pattern is still an example: ${pattern}`);
  }
  if (!config.routes || config.routes.length === 0) problems.push('routes is empty: set the rally host name');
  const vars = config.vars || {};
  if ('ALLOW_DEV_LOGIN' in vars) problems.push('vars.ALLOW_DEV_LOGIN must not be set outside env.dev');
  if ('ACCESS_JWKS' in vars) problems.push('vars.ACCESS_JWKS is for tests only and must not be set');
  if (config.workers_dev !== false) problems.push('workers_dev must be false (that address is not behind Access)');
  if (config.preview_urls !== false) problems.push('preview_urls must be false (they share the production data)');
  if (config.observability?.redact_query_string === false) {
    problems.push('observability.redact_query_string must not be false (a mistyped rider link would log its token)');
  }

  const prodBuckets = new Set((config.r2_buckets || []).map((b) => b.bucket_name));
  const devBuckets = config.env?.dev?.r2_buckets || [];
  for (const [i, b] of devBuckets.entries()) {
    if (prodBuckets.has(b.bucket_name)) {
      problems.push(`env.dev.r2_buckets[${i}].bucket_name uses the production bucket ${b.bucket_name}`);
    }
  }
  return problems;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const path = process.argv[2] || 'wrangler.jsonc';
  let config;
  try {
    config = parseJsonc(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`Could not read ${path}: ${e.message}`);
    process.exit(1);
  }
  const problems = checkConfig(config);
  if (problems.length) {
    console.error(`${path} is not ready to deploy:`);
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
  console.log('Config looks ready to deploy.');
}
