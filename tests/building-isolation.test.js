// 跨楼栋隔离回归（v1.81）：公用层坐标复制不能跨楼栋，未识别楼栋不能并入具体楼栋。
// 运行：node tests/building-isolation.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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
      extractConstStatement(appScript, 'GENERIC_BUILDING_NAME_RE'),
      'const UNRECOGNIZED_BUILDING="__unrecognized__";',
      'const buildingOfPointCache=new WeakMap();',
      'var points=[];',
      'var currentBuildingFilter=()=>"";',
      'const floorOf=p=>p.floor;',
      'const buildUniqueCandidateMaps=list=>[new Map(list.map(p=>["name:"+p.name,p]))];',
      'const pointMatchCandidates=p=>["name:"+p.name];',
      extractFunction(appScript, 'stripBuildingQualifier'),
      extractFunction(appScript, 'isGenericBuildingName'),
      extractFunction(appScript, 'customBuildingLabel'),
      extractFunction(appScript, 'buildingMarkerAtStart'),
      extractFunction(appScript, 'resolveBuildingInput'),
      extractFunction(appScript, 'resolvePointBuilding'),
      extractFunction(appScript, 'buildingOfPoint'),
      extractFunction(appScript, 'pointInBuilding'),
      extractFunction(appScript, 'matchSharedPoints'),
    ].join('\n'),
    context,
  );
  return context;
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('点位楼栋只认表格列：列空时设备名不能自己成为楼栋', () => {
  const context = buildContext();
  assert.equal(context.resolvePointBuilding({ building: '', name: '21号楼-3F-N301' }).building, '');
  assert.equal(context.resolvePointBuilding({ building: '', name: '3#4#-2F-东' }).building, '');
  assert.equal(context.resolvePointBuilding({ building: '3#4#宿舍楼', name: '任意' }).building, '3#4#');
});

test('未识别楼栋是独立过滤值，不并入具体楼栋', () => {
  const context = buildContext();
  assert.equal(context.pointInBuilding({ building: '' }, '__unrecognized__'), true);
  assert.equal(context.pointInBuilding({ building: '1#' }, '__unrecognized__'), false);
  assert.equal(context.pointInBuilding({ building: '' }, '1#'), false);
});

test('公用层坐标复制不跨楼栋：两栋同层同名点位只匹配本栋', () => {
  const context = buildContext();
  const a3 = { id: 'a3', name: 'P1', floor: '3F', building: '1#' };
  const a4 = { id: 'a4', name: 'P1', floor: '4F', building: '1#' };
  const b3 = { id: 'b3', name: 'P1', floor: '3F', building: '2#' };
  const b4 = { id: 'b4', name: 'P1', floor: '4F', building: '2#' };
  context.points = [a3, a4, b3, b4];
  context.currentBuildingFilter = () => '1#';
  const pairs = context.matchSharedPoints('3F', '4F');
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0][0].id, 'a3');
  assert.equal(pairs[0][1].id, 'a4', '不能把 1# 的坐标匹配到 2# 的同名点位');
});

test('源码锁：开关已开、保存不兜底楼栋、公用层带楼栋过滤', () => {
  assert.match(appScript, /const BUILDING_FEATURE_ENABLED=true;/);
  assert.doesNotMatch(appScript, /buildingOfPoint\(point\)\|\|currentBuildingId/);
  assert.match(appScript, /matchSharedPoints\(sourceFloor,targetFloor,building=currentBuildingFilter\(\)\)/);
  assert.match(appScript, /const marks=\[\.\.\.original\.matchAll\(BUILDING_MARK_RE\)\]/);
});

test('楼栋下拉在顶部工具栏、位于楼层模式左侧，右侧属性栏不再有', () => {
  const toolbarFloor = html.match(/<div class="toolbar-floor-controls">([\s\S]*?)<\/div>/);
  assert.ok(toolbarFloor, '缺少顶部工具栏楼层控件容器');
  const block = toolbarFloor[1];
  const buildingAt = block.indexOf('id="buildingBar"');
  const floorModeAt = block.indexOf('id="floorModeBar"');
  assert.ok(buildingAt >= 0, '楼栋下拉不在顶部工具栏');
  assert.ok(floorModeAt >= 0, '楼层模式不在顶部工具栏');
  assert.ok(buildingAt < floorModeAt, '楼栋下拉必须在楼层模式左侧');
  const sidebar = html.match(/<aside class="panel sidebar">([\s\S]*?)<\/aside>/);
  assert.ok(sidebar, '缺少右侧属性栏');
  assert.doesNotMatch(sidebar[1], /id="buildingBar"/, '楼栋下拉不应再出现在右侧属性栏');
});

test('底图恢复不全局清空、按记录楼栋过滤', () => {
  assert.doesNotMatch(appScript, /importDrawingFiles\(files,\{replaceAll:true/);
  // 新规则：记录有 building 用 building；旧记录按文件名明确楼栋；两边都没有归未分配，
  // 不再用当前栋兜底（避免把别的栋的图恢复进当前栋）。
  assert.ok(appScript.includes("const recordKey=normalizeImageSetId(String(record.building||'').trim()||inferredBuildingFromRecordName(record.name));"));
  assert.ok(!appScript.includes('record.building||resolveBuildingId(record.name)||currentKey'));
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}
if (failed) {
  console.error(`${failed}/${tests.length} tests failed`);
  process.exitCode = 1;
} else {
  console.log(`${tests.length}/${tests.length} tests passed`);
}
