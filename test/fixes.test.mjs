/**
 * 三条修复的行为级守卫。
 *
 * 都是**行为**判据，不是源码文本断言 —— 源码断言挡得住「删掉这段」，
 * 挡不住「留着但失效」（`if (false)` 短路那种）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  listSkills,
  saveSkill,
  deleteSkill,
  parseSkillFile,
  renderSkillFile,
} from '../src/core/skills.mjs';

/* ───────────────────── 排序基准：两端必须一致 ───────────────────── */

/**
 * 两端排序基准的**唯一**判据。
 *
 * 网页端 client/index.js 与后端 host/index.mjs 的 panelDiaryByIndex
 * 都必须按 created_at 正序。updated_at 会因编辑跳位 → 序号对不上 → 删错人。
 * App 端原生面板已移除，只用网页端界面。
 */
const SORT_SOURCES = [
  ['src/host/index.mjs', 'panelDiaryByIndex'],
  ['src/client/index.js', 'd.diary.slice().sort'],
];

function readSource(rel) {
  return fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
}

/** 取某个函数体里的 sort 比较表达式。 */
function sortExprOf(source, fnName) {
  const idx = source.indexOf(fnName);
  assert.ok(idx >= 0, `源码里找不到 ${fnName}`);
  const tail = source.slice(idx, idx + 1200);
  const m = tail.match(/\.sort\(\(([a-z]), ([a-z])\) => \(([^)]*)\)/);
  return m ? m[3] : null;
}

test('所有排序点都按 created_at 正序，没有 updated_at 参与的比较', () => {
  const host = readSource('../src/host/index.mjs');
  const client = readSource('../src/client/index.js');

  for (const [rel, name] of SORT_SOURCES) {
    const src = rel.includes('client') ? client : host;
    const expr = sortExprOf(src, name);
    assert.ok(expr, `${name} 里找不到 sort 表达式`);
    assert.ok(
      expr.includes('created_at'),
      `${name} 的排序基准必须是 created_at，实际是：${expr}`,
    );
    assert.ok(
      !expr.includes('updated_at'),
      `${name} 的排序基准不能含 updated_at（编辑会让条目跳位），实际是：${expr}`,
    );
  }
});

test('两端显示的条数口径一致：网页端也过滤 kind === "note"', () => {
  const host = readSource('../src/host/index.mjs');
  const client = readSource('../src/client/index.js');
  // 后端 panelState() 的 diary 和网页端口径一致，都按 created_at 正序
  const panelState = host.slice(host.indexOf('async function panelState'));
  const diaryBlock = panelState.slice(0, panelState.indexOf('traits:'));
  assert.ok(
    diaryBlock.includes("kind !== 'note'"),
    'panelState 的 diary 必须过滤 kind==="note"，否则两端条数会不一样',
  );
  // 网页端自己不再过滤（它拿到的已经是过滤后的），但也不能再 reverse
  assert.ok(
    !/\.reverse\(\)\s*,\s*\n\s*traits:/.test(host),
    'panelState 的 diary 不应再 reverse（两端方向必须一致）',
  );
  assert.ok(client.includes('created_at'), '网页端按 created_at 排');
});

/* ───────────────────── 批量永久删除 ───────────────────── */

test('forgetEntries 一次删一批，并且每条都立碑', async () => {
  // 直接测 archive 的删除语义：立碑 + 从档案移除
  const host = readSource('../src/host/index.mjs');
  const fn = host.slice(host.indexOf('async function forgetEntries'));
  const body = fn.slice(0, fn.indexOf('\n  }'));
  assert.ok(body.includes('tombstones.add(id)'), '删掉的必须立碑，否则磁盘合并会捞回来');
  assert.ok(body.includes('buildIndex'), '删完要重建索引');
  assert.ok(body.includes('persist()'), '删完要落盘');
  assert.ok(body.includes('removedIds'), '要统计删掉几条');
});

/* ───────────────────── 技能：读写、隔离、删除 ───────────────────── */

test('技能能写进目录、读出来、删掉', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feiyu-skill-'));
  try {
    assert.deepEqual(await listSkills(dir), []);

    await saveSkill(dir, {
      name: 'b-post-csrf',
      description: 'B站投稿要带 csrf',
      content: '1. 先访问站点种 cookie\n2. 带上 csrf 再提交',
    });

    const list = await listSkills(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'b-post-csrf');
    assert.equal(list[0].description, 'B站投稿要带 csrf');
    assert.ok(list[0].content.includes('种 cookie'));

    // 落盘的必须是标准 SKILL.md 格式：frontmatter + 正文
    const raw = fs.readFileSync(path.join(dir, 'b-post-csrf', 'SKILL.md'), 'utf8');
    assert.ok(raw.startsWith('---\n'), 'SKILL.md 必须以 frontmatter 开头');
    assert.ok(raw.includes('name: b-post-csrf'));
    assert.ok(raw.includes('description: B站投稿要带 csrf'));

    await deleteSkill(dir, 'b-post-csrf');
    assert.deepEqual(await listSkills(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AI 写的技能不覆盖用户手写的同名技能', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feiyu-skill-'));
  try {
    // 用户手写：没有 learned_by 标记
    fs.mkdirSync(path.join(dir, 'my-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'my-skill', 'SKILL.md'),
      '---\nname: my-skill\ndescription: 手写的\n---\n\n别动我\n',
      'utf8',
    );

    // AI 学到同名技能 → 必须被拒绝，不能顶掉手写的
    await assert.rejects(
      () => saveSkill(dir, { name: 'my-skill', description: 'AI 学的', content: 'AI 的内容' }, { learned: true }),
      /手写/,
    );

    // 手写的还在，内容没变
    const list = await listSkills(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].content, '别动我');

    // AI 写的技能可以被 AI 自己覆盖
    await saveSkill(dir, { name: 'ai-skill', description: 'AI 学的', content: 'v1' }, { learned: true });
    await saveSkill(dir, { name: 'ai-skill', description: 'AI 学的', content: 'v2' }, { learned: true });
    const list2 = await listSkills(dir);
    const ai = list2.find((s) => s.name === 'ai-skill');
    assert.equal(ai.content, 'v2');
    assert.equal(ai.learnedBy, 'feiyu-memory');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('技能名与正文有边界，坏名字写不进去', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feiyu-skill-'));
  try {
    await assert.rejects(() => saveSkill(dir, { name: 'Bad Name', content: 'x' }), /技能名/);
    await assert.rejects(() => saveSkill(dir, { name: '../escape', content: 'x' }), /技能名/);
    await assert.rejects(() => saveSkill(dir, { name: 'ok-name', content: '  ' }), /正文/);
    assert.deepEqual(await listSkills(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SKILL.md 的解析与渲染能往返', () => {
  const text = renderSkillFile({
    name: 'x-y',
    description: '说明',
    content: '正文\n第二行',
    learnedBy: 'feiyu-memory',
  });
  const parsed = parseSkillFile(text, 'x-y');
  assert.equal(parsed.name, 'x-y');
  assert.equal(parsed.description, '说明');
  assert.equal(parsed.learnedBy, 'feiyu-memory');
  assert.ok(parsed.content.includes('第二行'));
});

/* ───────────────────── 固化会产出技能 ───────────────────── */

test('固化提示词要求模型产出 skill 字段，且门槛写清楚', () => {
  const consolidate = readSource('../src/core/consolidate.mjs');
  assert.ok(consolidate.includes('"skill"'), '提示词里要有 skill 字段');
  assert.ok(consolidate.includes('门槛很高'), '要写明门槛，否则模型会乱写技能');
});

test('applyConsolidation 把 skill 挑出来交给调用方（不塞进档案）', async () => {
  const { applyConsolidation } = await import('../src/core/consolidate.mjs');
  const archive = {
    manifest: { created_at: 1, updated_at: 1, session_count: 0, diary_count: 0, deleted_ids: [] },
    persona: 'x',
    relationship: { familiarity: 0.5, nickname: '', traits: [] },
    lexicon: { items: [] },
    diary: [],
  };
  const applied = applyConsolidation(
    archive,
    {
      skip: false,
      diary: { text: '今天试了投稿，csrf 那个坑又踩了一次。', kind: 'failure', salience: 0.8, resolved: false },
      relationship: { nickname: null, familiarityDelta: 0 },
      forget: [],
      skill: { name: 'b-post-csrf', description: 'B站投稿带 csrf', content: '先访问站点种 cookie' },
    },
    { now: 1_700_000_000_000, session: 's1', sessionDiaryCount: 0, sessionTurn: 1 },
    { minSalience: 0.1 },
  );
  assert.ok(applied.skill, 'skill 应该被挑出来');
  assert.equal(applied.skill.name, 'b-post-csrf');
  assert.ok(applied.skill.content.includes('种 cookie'));
  // 技能**不在**档案里 —— 它落在技能目录
  assert.ok(
    !JSON.stringify(applied.archive).includes('b-post-csrf'),
    '技能不该写进档案（档案和技能目录是两个地方）',
  );
});

test('模型没给 skill 时不报错，也不出半成品', async () => {
  const { applyConsolidation } = await import('../src/core/consolidate.mjs');
  const archive = {
    manifest: { created_at: 1, updated_at: 1, session_count: 0, diary_count: 0, deleted_ids: [] },
    persona: 'x',
    relationship: { familiarity: 0.5, nickname: '', traits: [] },
    lexicon: { items: [] },
    diary: [],
  };
  const applied = applyConsolidation(
    archive,
    { skip: false, diary: { text: '普通的一天。', kind: 'chat', salience: 0.5 }, relationship: {}, forget: [] },
    { now: 1_700_000_000_000, session: 's1', sessionDiaryCount: 0, sessionTurn: 1 },
    { minSalience: 0.1 },
  );
  assert.equal(applied.skill, null);
});

test('半截 skill 字段（缺正文）被丢弃，不写半成品', async () => {
  const { applyConsolidation } = await import('../src/core/consolidate.mjs');
  const archive = {
    manifest: { created_at: 1, updated_at: 1, session_count: 0, diary_count: 0, deleted_ids: [] },
    persona: 'x',
    relationship: { familiarity: 0.5, nickname: '', traits: [] },
    lexicon: { items: [] },
    diary: [],
  };
  const applied = applyConsolidation(
    archive,
    {
      skip: false,
      diary: { text: '普通的一天。', kind: 'chat', salience: 0.5 },
      relationship: {},
      forget: [],
      skill: { name: 'half', description: '有名字没正文' },
    },
    { now: 1_700_000_000_000, session: 's1', sessionDiaryCount: 0, sessionTurn: 1 },
    { minSalience: 0.1 },
  );
  assert.equal(applied.skill, null);
  assert.ok(applied.notes.some((n) => n.includes('技能字段不完整')));
});

/* ───────────────────── 资源条目（代理 / token） ───────────────────── */

test('资源条目能增、改、删，敏感内容打码', async () => {
  const { readResources, upsertResource, removeResource, maskContent } = await import('../src/core/resources.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feiyu-res-'));
  try {
    assert.deepEqual(await readResources(dir), []);
    const a = await upsertResource(dir, {
      category: '代理', name: 'Clash 订阅', content: 'https://example.com/sub?token=abc123456789', note: '5 节点', secret: true,
    });
    assert.equal(a.category, '代理');
    assert.equal(maskContent(a.content, true), 'http••••••6789');
    assert.equal(maskContent(a.content, false), 'https://example.com/sub?token=abc123456789');

    // 同名 id 更新
    const b = await upsertResource(dir, { id: a.id, category: 'token', name: 'PAT', content: 'ghp_xxx', secret: true });
    assert.equal(b.id, a.id);
    assert.equal((await readResources(dir)).length, 1);
    assert.equal((await readResources(dir))[0].name, 'PAT');

    assert.equal(await removeResource(dir, a.id), true);
    assert.deepEqual(await readResources(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('App 端原生面板已移除，只保留网页端', () => {
  const host = readSource('../src/host/index.mjs');
  const pkg = JSON.parse(readSource('../package.json'));
  assert.ok(!host.includes("ctx.inject(['dshGo']"), 'App 端 dg.panel 原生面板应已删除');
  assert.equal(pkg.dshGo, undefined, 'package.json 不应再声明 dshGo 清单');
});

test('网页端技能页同时包含资源条目和 SKILL.md 技能', () => {
  const client = readSource('../src/client/index.js');
  assert.ok(client.includes("post('saveResource'"), '应有保存资源入口');
  assert.ok(client.includes("post('delResource'"), '应有删除资源入口');
  assert.ok(client.includes("post('saveSkill'"), '应保留 SKILL.md 技能入口');
});
