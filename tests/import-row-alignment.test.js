const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 回归：导入报告跳过坏行后，captureCsvDocument 必须按「源数据行号」对齐，
// 不能按数组下标 —— 否则跳过行之后的点位保存时会整体写错一行。
// 这里直接抽取 index.html 里的真实函数执行，不复制实现。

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
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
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

function extractLiteral(source, marker, openCh) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing ${marker}`);
  const literalStart = source.indexOf(openCh, start);
  const closeCh = openCh === '[' ? ']' : '}';
  let depth = 0;
  for (let i = literalStart; i < source.length; i += 1) {
    if (source[i] === openCh) depth += 1;
    else if (source[i] === closeCh) {
      depth -= 1;
      if (depth === 0) return source.slice(literalStart, i + 1);
    }
  }
  throw new Error(`unterminated literal ${marker}`);
}

function buildContext() {
  const context = vm.createContext({
    colors: ['#000'],
    siteModeEnabled: () => false,
    floorFromPlatformName: () => '',
    // 行对齐测试不关心楼层归一；给 normalizeImported 一个最小桩，避免拉进整条楼层词法链。
    resolveFloorInput: (raw) => ({ floor: String(raw ?? '') }),
    isPlatformImportHeaders: (headers) => {
      const set = new Set((Array.isArray(headers) ? headers : []).map((v) => String(v ?? '').trim().toLowerCase()));
      if (!set.has('数据坐标')) return false;
      return ['设备名称*', '设备名称', '三方设备id', '三方设备名称', '终端类型*', '终端类型', '支路名称*', '支路名称']
        .some((h) => set.has(h.toLowerCase()));
    },
    parseLooseNumber: (raw) => {
      const s = String(raw ?? '').trim();
      if (!s) return NaN;
      const m = /^([+-]?\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(s);
      return Number(m ? m[1].replace(/,/g, '') + (m[2] || '') : s);
    },
  });
  vm.runInContext(`globalThis.COLUMN_ALIASES=${extractLiteral(appScript, 'const COLUMN_ALIASES=', '{')};`, context);
  vm.runInContext(`globalThis.STANDARD_CSV_HEADERS=${extractLiteral(appScript, 'const STANDARD_CSV_HEADERS=', '[')};`, context);
  vm.runInContext('let dataFileHeaders=[];let dataFileRows=[];', context);
  vm.runInContext([
    'csvHeaderIndex',
    'parseCSV',
    'importRowHasContent',
    'parsePlatformCoordinate',
    'normalizeImported',
    'captureCsvDocument',
  ].map((name) => extractFunction(appScript, name)).join('\n'), context);
  return context;
}

function importCsv(text, options = {}) {
  const context = buildContext();
  const raw = vm.runInContext('parseCSV', context)(text);
  const issues = [];
  const next = vm.runInContext('normalizeImported', context)(raw, {
    strictStandard: options.strictStandard !== false,
    collectIssues: true,
    issues,
    warnings: [],
  });
  vm.runInContext('captureCsvDocument', context)(raw, text, next);
  const rows = vm.runInContext('dataFileRows', context);
  return { context, raw, next, rows, issues };
}

function rowMap(rows) {
  return new Map(rows.map((row) => [row.rowNo, row]));
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('a skipped middle row does not shift later rows', () => {
  const csv = [
    '点位编号,名称,楼层,房间号,X坐标,Y坐标,坐标来源,备注',
    'A1,一号点,1F,R101,100,200,,',
    ',,1F,,,,说明行',
    'A3,三号点,1F,R103,300,400,,',
    'A5,五号点,1F,R105,500,600,,',
  ].join('\r\n');
  const { next, rows, issues } = importCsv(csv);
  assert.equal(next.length, 3);
  assert.deepEqual([...next.sourceRows], [2, 4, 5], 'sourceRows must point at the original row numbers');
  assert.ok(!('sourceRows' in next[0]), 'sourceRows must not leak into the point object');
  assert.ok(issues.some((issue) => issue.row === 3), 'the bad row must be reported');
  const byRow = rowMap(rows);
  assert.equal(byRow.get(2).pointId, 'A1');
  assert.equal(byRow.get(3).pointId, '', 'the skipped row must not borrow a point id');
  assert.equal(byRow.get(4).pointId, 'A3');
  assert.equal(byRow.get(5).pointId, 'A5');
  // 保存时 buildCsvText 用 pointId -> row 定位：每个点位都要落到自己的行。
  const rowById = new Map(rows.map((row) => [String(row.pointId || '').trim(), row]));
  assert.equal(rowById.get('A1').rowNo, 2);
  assert.equal(rowById.get('A3').rowNo, 4);
  assert.equal(rowById.get('A5').rowNo, 5);
});

test('a skipped trailing row leaves earlier rows intact', () => {
  const csv = [
    '点位编号,名称,楼层,房间号,X坐标,Y坐标,坐标来源,备注',
    'A1,一号点,1F,R101,100,200,,',
    ',,1F,,,,说明行',
  ].join('\r\n');
  const { next, rows } = importCsv(csv);
  assert.equal(next.length, 1);
  assert.deepEqual([...next.sourceRows], [2]);
  const byRow = rowMap(rows);
  assert.equal(byRow.get(2).pointId, 'A1');
  assert.equal(byRow.get(3).pointId, '');
});

test('no skipped rows keeps the old one-to-one behavior', () => {
  const csv = [
    '点位编号,名称,楼层,房间号,X坐标,Y坐标,坐标来源,备注',
    'A1,一号点,1F,R101,100,200,,',
    'A3,三号点,1F,R103,300,400,,',
  ].join('\r\n');
  const { next, rows } = importCsv(csv);
  assert.equal(next.length, 2);
  assert.deepEqual([...next.sourceRows], [2, 3]);
  const byRow = rowMap(rows);
  assert.equal(byRow.get(2).pointId, 'A1');
  assert.equal(byRow.get(3).pointId, 'A3');
});

test('duplicate ids after a skipped row still resolve to later rows', () => {
  // 两行都叫 A，第二行被跳过；成功行是 A3。若按下标对照，A3 会挂到被跳过的行上。
  const csv = [
    '点位编号,名称,楼层,房间号,X坐标,Y坐标,坐标来源,备注',
    'A1,一号点,1F,R101,100,200,,',
    'A1,坏行,1F,R102,300,,, X 只有一项',
    'A3,三号点,1F,R103,300,400,,',
  ].join('\r\n');
  const { next, rows } = importCsv(csv);
  assert.equal(next.length, 2);
  const byRow = rowMap(rows);
  assert.equal(byRow.get(2).pointId, 'A1');
  assert.equal(byRow.get(3).pointId, '');
  assert.equal(byRow.get(4).pointId, 'A3');
});

test('captureCsvDocument falls back to index mapping when sourceRows is absent', () => {
  // 兼容旧调用方/测试桩：没有 sourceRows 时仍需按原下标行为工作。
  const context = buildContext();
  const csv = [
    '点位编号,名称,楼层,房间号,X坐标,Y坐标,坐标来源,备注',
    'A1,一号点,1F,R101,100,200,,',
    'A3,三号点,1F,R103,300,400,,',
  ].join('\r\n');
  const raw = vm.runInContext('parseCSV', context)(csv);
  const next = [{ id: 'A1' }, { id: 'A3' }];
  vm.runInContext('captureCsvDocument', context)(raw, csv, next);
  const rows = vm.runInContext('dataFileRows', context);
  assert.equal(rows[0].pointId, 'A1');
  assert.equal(rows[1].pointId, 'A3');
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
