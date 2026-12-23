#!/usr/bin/env node
/** 查看当前版本、分支与工作区状态（单一主版本仓库）。 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const VERSION_FILE = path.join(ROOT, 'VERSION');

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

try {
  const version = fs.existsSync(VERSION_FILE)
    ? fs.readFileSync(VERSION_FILE, 'utf8').trim() || '（未设置）'
    : '（未设置）';
  const branch = git('branch', '--show-current') || '（detached HEAD）';
  const head = git('rev-parse', '--short', 'HEAD');
  const subject = git('log', '-1', '--format=%s');
  const dirty = git('status', '--porcelain') !== '';
  const tags = git('tag', '--list').split(/\r?\n/).filter(Boolean);

  console.log(`当前版本：${version}（单一主版本）`);
  console.log(`分支：${branch}    HEAD：${head}    ${subject}`);
  console.log(`工作区：${dirty ? '有未提交改动' : '干净'}`);
  console.log(`版本标签：${tags.length ? tags.join('、') : '无（单一主版本不再打历史标签）'}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
