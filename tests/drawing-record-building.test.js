const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 回归：图纸库记录的楼栋归属错误（1号楼_5F.png 记在 2# 下）必须能被纠正。
// 文件名里有明确楼栋号时以文件名为准；没有时保留记录里的 buildingKey。
// 抽取 index.html 的真实函数执行。

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');
new vm.Script(appScript, { filename: indexPath });

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  let cursor = start + marker.length;
  let paramDepth = 0;
  let quote = '';
  let escaped = false;
  for (; cursor < source.length; cursor += 1) {
    const ch = source[cursor];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') paramDepth += 1;
    else if (ch === ')') {
      if (paramDepth === 0) break;
      paramDepth -= 1;
    }
  }
  const bodyStart = source.indexOf('{', cursor);
  let depth = 0;
  let lineComment = false;
  let blockComment = false;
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

function extractConstStatement(source, name) {
  const marker = `const ${name}=`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing const ${name}`);
  let quote = '';
  let escaped = false;
  let depth = 0;
  for (let i = start + marker.length; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated const ${name}`);
}

function buildContext() {
  const context = vm.createContext({});
  vm.runInContext(
    [
      extractConstStatement(appScript, 'BUILDING_QUALIFIER_RE'),
      extractConstStatement(appScript, 'BUILDING_MARK_RE'),
      extractConstStatement(appScript, 'IMG_FLOOR_TOKEN'),
      extractConstStatement(appScript, 'IMG_BARE_FLOOR'),
      extractConstStatement(appScript, 'IMG_FLOOR_SPAN'),
      extractConstStatement(appScript, 'GENERIC_BUILDING_NAME_RE'),
      extractFunction(appScript, 'basenameWithoutExtension'),
      extractFunction(appScript, 'stripBuildingQualifier'),
      extractFunction(appScript, 'buildingGroupKeyOf'),
      extractFunction(appScript, 'buildingMarkerAtStart'),
      extractFunction(appScript, 'isGenericBuildingName'),
      extractFunction(appScript, 'customBuildingLabel'),
      extractFunction(appScript, 'resolveBuildingInput'),
      extractFunction(appScript, 'inferBuildingNameFromFile'),
      extractFunction(appScript, 'normalizeImageSetId'),
      extractFunction(appScript, 'inferredBuildingFromRecordName'),
      extractFunction(appScript, 'effectiveDrawingRecordBuilding'),
    ].join('\n'),
    context,
  );
  return context;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('a record whose filename names another building is reassigned to that building', () => {
  const context = buildContext();
  assert.equal(
    context.effectiveDrawingRecordBuilding({ name: '1号楼_5F.png', buildingKey: '2#' }),
    '1#',
    '1号楼_5F.png must not stay under 2#',
  );
  assert.equal(
    context.effectiveDrawingRecordBuilding({ name: '2号楼_6F.png', buildingKey: '2#' }),
    '2#',
  );
});

test('records without a building marker keep the stored key', () => {
  const context = buildContext();
  assert.equal(context.effectiveDrawingRecordBuilding({ name: 'F3-F15.png', buildingKey: '1#' }), '1#');
  assert.equal(context.effectiveDrawingRecordBuilding({ name: 'F1.png', buildingKey: '2#' }), '2#');
  assert.equal(context.effectiveDrawingRecordBuilding({ name: 'F1.png', buildingKey: '' }), '__unassigned__');
});

test('an empty stored key is filled from an explicit filename marker', () => {
  const context = buildContext();
  assert.equal(context.effectiveDrawingRecordBuilding({ name: '1号楼_5F.png', buildingKey: '' }), '1#');
  assert.equal(context.effectiveDrawingRecordBuilding({ name: '3#4#公寓楼_F1.png', buildingKey: '' }), '3#4#');
});

test('equivalent key spellings are normalized, not treated as conflicts', () => {
  const context = buildContext();
  assert.equal(
    context.effectiveDrawingRecordBuilding({ name: '1号楼_5F.png', buildingKey: '1#宿舍楼' }),
    '1#',
  );
  assert.equal(context.effectiveDrawingRecordBuilding({ name: 'F1.png', buildingKey: '1#宿舍楼' }), '1#');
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
