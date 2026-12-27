/**
 * 资源条目 —— 存「代理、token、密钥、常用链接」这类可复用的配置。
 *
 * 跟 `skills.mjs` 的区别：
 *   · skills.mjs    → `~/.dsh/skills/<name>/SKILL.md`，DSH 标准技能（AI 学到的做法）
 *   · resources.mjs → 档案目录里的 `resources.json`，纯数据（主人自己的配置）
 *
 * 面板「技能」页里先列资源条目、再列 SKILL.md 技能，两套并列。
 * ⚠️ 内容可能含 token / 代理链接，面板**默认打码**，点「复制」才用原文。
 * 文件权限 0600，绝不写进日志、注入区或 feiyu_recall 的召回池。
 */

import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';

export const RESOURCES_FILE = 'resources.json';
export const CATEGORIES = ['代理', 'token', '其它'];

/** 读资源列表。文件不存在或坏了都按空列表，绝不挡住面板。 */
export async function readResources(dir) {
  try {
    const raw = await readFile(path.join(dir, RESOURCES_FILE), 'utf8');
    const j = JSON.parse(raw);
    const items = Array.isArray(j?.items) ? j.items : [];
    return items
      .filter((x) => x && typeof x === 'object' && typeof x.id === 'string')
      .map((x) => ({
        id: x.id,
        category: CATEGORIES.includes(x.category) ? x.category : '其它',
        name: String(x.name ?? ''),
        content: String(x.content ?? ''),
        note: String(x.note ?? ''),
        secret: x.secret === true,
        updated_at: Number(x.updated_at) || Date.now(),
      }));
  } catch {
    return [];
  }
}

/** 写资源列表（原子写，权限 0600）。 */
export async function writeResources(dir, items) {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, RESOURCES_FILE);
  const tmp = `${target}.tmp-${process.pid}`;
  const data = JSON.stringify({ schema_version: 1, items }, null, 2) + '\n';
  await writeFile(tmp, data, { encoding: 'utf8', mode: 0o600 });
  await rename(tmp, target);
  return items;
}

/** 新增或更新一条资源。id 空 = 新建。 */
export async function upsertResource(dir, input) {
  const name = String(input?.name ?? '').trim();
  if (name === '' || name.length > 40) throw new Error('名称不能空，且不超过 40 字');
  const content = String(input?.content ?? '').trim();
  if (content === '') throw new Error('内容不能空');
  if (content.length > 8000) throw new Error('内容超过 8000 字');
  const category = CATEGORIES.includes(input?.category) ? input.category : '其它';
  const note = String(input?.note ?? '').trim().slice(0, 200);
  const secret = input?.secret === true;

  const items = await readResources(dir);
  const id = typeof input?.id === 'string' && input.id !== '' ? input.id : `r_${Date.now().toString(36)}`;
  const entry = { id, category, name, content, note, secret, updated_at: Date.now() };
  const i = items.findIndex((x) => x.id === id);
  if (i >= 0) items[i] = entry;
  else items.push(entry);
  await writeResources(dir, items);
  return entry;
}

/** 删除一条资源。 */
export async function removeResource(dir, id) {
  const items = await readResources(dir);
  const next = items.filter((x) => x.id !== id);
  if (next.length === items.length) return false;
  await writeResources(dir, next);
  return true;
}

/** 面板展示用：敏感内容打码，只留首尾几字符。 */
export function maskContent(text, secret) {
  const s = String(text ?? '');
  if (!secret) return s.length > 100 ? `${s.slice(0, 100)}…` : s;
  if (s.length <= 12) return '••••••';
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}
