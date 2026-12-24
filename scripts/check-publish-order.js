#!/usr/bin/env node
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const stable = /^(\d+)\.(\d+)\.(\d+)$/;

function newer(versions) {
  const mine = stable.exec(manifest.version);
  return versions.filter((version) => {
    const theirs = stable.exec(version);
    if (!theirs) return false;
    const gap = [1, 2, 3].map((i) => Number(theirs[i]) - Number(mine[i])).find(Boolean);
    return gap > 0;
  });
}

try {
  if (!stable.test(manifest.version)) throw new Error(`${manifest.version} is not a plain x.y.z version`);
  const registry = await fetch(`https://registry.npmjs.org/${manifest.name}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(30000)
  });
  if (!registry.ok) throw new Error(`npm registry answered ${registry.status}`);
  const published = Object.keys((await registry.json()).versions);
  const repository = manifest.repository.url.replace(/^git\+/, '');
  const released = execFileSync('git', ['ls-remote', '--tags', '--refs', repository, 'v*'], { encoding: 'utf8', timeout: 30000 })
    .split('\n').filter(Boolean).map((line) => line.split('refs/tags/v')[1]);

  const ahead = [...new Set([...newer(published), ...newer(released)])];
  if (ahead.length) throw new Error(`newer releases exist (${ahead.join(', ')}), so this would move npm latest back; do not rerun this release`);
  if (published.includes(manifest.version)) throw new Error(`npm already has ${manifest.version}`);
  console.log(`Publish order PASS: ${manifest.version} is above every published and released version.`);
} catch (error) {
  console.error(`Publish order check refused to publish: ${error.message}`);
  process.exitCode = 1;
}
