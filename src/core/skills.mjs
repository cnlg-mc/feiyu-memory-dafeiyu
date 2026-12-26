/**
 * 技能档案 —— 读写 `~/.dsh/skills/<name>/SKILL.md`。
 *
 * 为什么放在 DSH 标准技能目录：这样写下的技能下一个会话就能被自动加载，
 * 面板只是它的管理窗口。每个技能一个目录，里面一个 SKILL.md（YAML frontmatter
 * 写 name / description，正文写步骤）。
 *
 * AI 学到的技能会带一行 `learned_by: feiyu-memory` 标记；
 * 用户自己写的技能没有这个标记，AI 自动写入时**不覆盖**它们。
 */

import { readdir, readFile, mkdir, writeFile, rm, rename } from 'node:fs/promises';
import path from 'node:path';

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const LEARNED_MARK = 'feiyu-memory';

/** 解析一个 SKILL.md：frontmatter 的 name/description + 正文。 */
export function parseSkillFile(text, fallbackName = '') {
  const src = String(text ?? '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = {};
  let body = src.trim();
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)\s*$/);
      if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
    }
    body = m[2].trim();
  }
  return {
    name: meta.name || fallbackName,
    description: meta.description || '',
    learnedBy: meta.learned_by || '',
    content: body,
  };
}

/** 渲染成 SKILL.md 文本。 */
export function renderSkillFile(skill) {
  const lines = ['---', `name: ${skill.name}`];
  if (skill.description) lines.push(`description: ${String(skill.description).replace(/\r?\n/g, ' ').trim()}`);
  if (skill.learnedBy) lines.push(`learned_by: ${skill.learnedBy}`);
  lines.push('---', '', String(skill.content ?? '').trim(), '');
  return lines.join('\n');
}

/** 列出技能目录里所有 SKILL.md。读不出的目录跳过。 */
export async function listSkills(dir) {
  const out = [];
  let entries = [];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    if (!NAME_RE.test(ent.name)) continue;
    try {
      const text = await readFile(path.join(dir, ent.name, 'SKILL.md'), 'utf8');
      const parsed = parseSkillFile(text, ent.name);
      out.push({
        name: ent.name,
        description: parsed.description,
        learnedBy: parsed.learnedBy,
        content: parsed.content,
      });
    } catch {
      // 没有 SKILL.md 的目录不算技能
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * 保存技能。`opts.learned` 为真表示 AI 写入：
 * 只能新建，或覆盖同样带 `learned_by: feiyu-memory` 标记的技能；用户手写的技能不覆盖。
 */
export async function saveSkill(dir, skill, opts = {}) {
  const name = String(skill?.name ?? '').trim();
  if (!NAME_RE.test(name)) throw new Error('技能名只能用小写字母、数字和短横线（1~41 位）');
  const description = String(skill?.description ?? '').trim().slice(0, 200);
  const content = String(skill?.content ?? '').trim();
  if (content === '') throw new Error('技能正文是空的');
  if (content.length > 8000) throw new Error('技能正文超过 8000 字');

  const targetDir = path.join(dir, name);
  const targetFile = path.join(targetDir, 'SKILL.md');
  if (opts.learned) {
    try {
      const existing = parseSkillFile(await readFile(targetFile, 'utf8'), name);
      if (existing.learnedBy !== LEARNED_MARK) {
        throw new Error(`技能 ${name} 是手写的，不覆盖`);
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }

  await mkdir(targetDir, { recursive: true });
  const text = renderSkillFile({
    name,
    description,
    content,
    learnedBy: opts.learned ? LEARNED_MARK : '',
  });
  const tmp = `${targetFile}.tmp-${process.pid}`;
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, targetFile);
  return { name, description, learnedBy: opts.learned ? LEARNED_MARK : '', content };
}

/** 删除技能目录（不可恢复）。 */
export async function deleteSkill(dir, name) {
  const n = String(name ?? '').trim();
  if (!NAME_RE.test(n)) throw new Error('技能名不对');
  const target = path.join(dir, n);
  if (path.dirname(target) !== path.resolve(dir)) throw new Error('技能名不对');
  await rm(target, { recursive: true, force: true });
  return true;
}
