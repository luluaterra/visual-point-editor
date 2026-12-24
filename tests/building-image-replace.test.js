const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 回归：底图绑定必须允许「用户显式导入」替换已有绑定，包括
//   ① 公用层底图（F3-F15.png）占着 5F 时，显式导入单层 F5.png 应替换该层；
//   ② 关联资源自动恢复（fromLinked）不能反过来覆盖会话里已有的同层图。
// 抽取 index.html 的真实函数执行。

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  // Skip the parameter list first: default values like opts={} contain braces that
  // must not be mistaken for the function body.
  const parenEnd = source.indexOf(')', start);
  if (parenEnd < 0) throw new Error(`missing parameter list for ${name}`);
  const bodyStart = source.indexOf('{', parenEnd);
  if (bodyStart < 0) throw new Error(`missing body for ${name}`);
  let depth = 0, quote = '', escaped = false, lineComment = false, blockComment = false;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

const context = vm.createContext({});
vm.runInContext([
  'floorRank',
  'sameFloorGroup',
  'bindFloorImageInto',
].map((name) => extractFunction(appScript, name)).join('\n'), context);

const bind = vm.runInContext('bindFloorImageInto', context);

function makeMeta(name, floors) {
  return { name, floors };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('explicit import replaces a shared-floor image on a single floor', () => {
  // 1# 的 5F 被 F3-F15.png（公用层）占着；用户导入 F5.png 必须生效。
  const shared = makeMeta('F3-F15.png', ['3F', '4F', '5F', '6F', '7F', '8F', '9F', '10F', '11F', '12F', '13F', '14F', '15F']);
  const single = makeMeta('F5.png', ['5F']);
  const target = { '5F': shared, '6F': shared, '3F': shared };
  const conflicts = [];
  const applied = bind(target, '5F', single, conflicts, { replaceSameGroup: true });
  assert.equal(applied, true, 'explicit import must replace the shared image');
  assert.equal(target['5F'], single);
  assert.equal(target['6F'], shared, 'the shared image must stay on other floors');
  assert.ok(conflicts.some((text) => text.includes('F5.png')), 'conflict note should name the new image');
});

test('linked restore does not overwrite an existing different image', () => {
  // 关联资源恢复（fromLinked=true -> replaceSameGroup:false）不能把会话里刚导入的图顶掉。
  const shared = makeMeta('F3-F15.png', ['3F', '4F', '5F']);
  const restored = makeMeta('old-5F.png', ['5F']);
  const target = { '5F': shared };
  const conflicts = [];
  const applied = bind(target, '5F', restored, conflicts, { replaceSameGroup: false });
  assert.equal(applied, false);
  assert.equal(target['5F'], shared);
});

test('explicit import still replaces the same floor group', () => {
  const oldOne = makeMeta('F5.png', ['5F']);
  const newOne = makeMeta('F5-new.png', ['5F']);
  const target = { '5F': oldOne };
  const conflicts = [];
  assert.equal(bind(target, '5F', newOne, conflicts, { replaceSameGroup: true }), true);
  assert.equal(target['5F'], newOne);
});

test('explicit shared image replaces a single-floor image', () => {
  const single = makeMeta('F5.png', ['5F']);
  const shared = makeMeta('F5F6.png', ['5F', '6F']);
  const target = { '5F': single };
  const conflicts = [];
  assert.equal(bind(target, '5F', shared, conflicts, { replaceSameGroup: true }), true);
  assert.equal(target['5F'], shared);
});

test('non-explicit shared image still wins over a single-floor image', () => {
  const single = makeMeta('F5.png', ['5F']);
  const shared = makeMeta('F5F6.png', ['5F', '6F']);
  const target = { '5F': single };
  const conflicts = [];
  assert.equal(bind(target, '5F', shared, conflicts, {}), true);
  assert.equal(target['5F'], shared);
});

test('non-explicit single-floor image is still rejected when a shared image owns the floor', () => {
  const shared = makeMeta('F3-F15.png', ['3F', '5F']);
  const single = makeMeta('F5.png', ['5F']);
  const target = { '5F': shared };
  const conflicts = [];
  assert.equal(bind(target, '5F', single, conflicts, {}), false);
  assert.equal(target['5F'], shared);
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error && error.message ? error.message : error}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exitCode = failed ? 1 : 0;
