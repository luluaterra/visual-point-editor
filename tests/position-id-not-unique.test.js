const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 位置ID（平台空间的位置标识）不是点位身份：同一个位置ID下挂多台设备是正常业务形态。
// 这个测试锁住两件事：
//   ① COLUMN_ALIASES.id 里不能出现「位置ID」，否则它会被当成点位唯一键；
//   ② 导入重复位置ID 时不加 `#2` 后缀、不报「点位编号重复」，同时 positionID 原值保留；
//   ③ 真正的编号列（点位编号）重复仍按原逻辑加后缀，避免这次修改误伤。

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
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

// 取生产代码里真实的列别名表（不是测试桩），否则改别名表的回归测不出来。
function extractColumnAliasesLiteral(source) {
  const marker = 'const COLUMN_ALIASES=';
  const start = source.indexOf(marker);
  if (start < 0) throw new Error('Missing COLUMN_ALIASES');
  const literalStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = literalStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(literalStart, i + 1);
    }
  }
  throw new Error('unterminated COLUMN_ALIASES');
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function buildContext() {
  const context = vm.createContext({
    colors: ['#000'],
    isPlatformImportHeaders: () => true,
    floorFromPlatformName: () => '',
    // 位置ID 测试不关心楼层归一；给 normalizeImported 一个最小桩，避免拉进整条楼层词法链。
    resolveFloorInput: (raw) => ({ floor: String(raw ?? '') }),
    parseLooseNumber: (value) => Number(value),
    siteModeEnabled: () => false,
  });
  vm.runInContext(
    `globalThis.COLUMN_ALIASES=${extractColumnAliasesLiteral(appScript)};`,
    context,
  );
  vm.runInContext(
    extractFunction(appScript, 'importRowHasContent') +
      '\n' +
      extractFunction(appScript, 'parsePlatformCoordinate') +
      '\n' +
      extractFunction(appScript, 'normalizeImported'),
    context,
  );
  return context;
}

test('COLUMN_ALIASES keeps 位置ID out of the point-id aliases', () => {
  const context = buildContext();
  const aliases = context.COLUMN_ALIASES;
  const lowered = aliases.id.map((name) => String(name).toLowerCase());
  for (const bad of ['位置id', '位置id*', '平台位置id', '平台位置id*', 'positionid']) {
    assert.ok(!lowered.includes(bad), `id 别名里不应有 ${bad}`);
  }
  // 位置ID 仍然要能被读到（写回、空间数据集核对都要用），只是不做唯一键。
  const posLowered = aliases.pos.map((name) => String(name).toLowerCase());
  assert.ok(posLowered.includes('位置id'));
});

test('repeated 位置ID imports without #2 suffix and keeps the original positionID', () => {
  const context = buildContext();
  const issues = [];
  const warnings = [];
  const raw = [
    { __row: 2, 设备名称: '消防泵房', 位置ID: '2096883153518624800', 数据坐标: '2161,924', 楼层: 'F2' },
    { __row: 3, 设备名称: '消防泵房入口', 位置ID: '2096883153518624800', 数据坐标: '2671,924', 楼层: 'F2' },
    { __row: 4, 设备名称: '消防泵房出口', 位置ID: '2096883153518624800', 数据坐标: '3000,1000', 楼层: 'F3' },
  ];
  raw.headers = ['设备名称', '位置ID', '数据坐标', '楼层'];
  const points = context.normalizeImported(raw, {
    strictStandard: false,
    collectIssues: true,
    issues,
    warnings,
  });

  assert.equal(points.length, 3);
  // 注意：points 来自 vm 上下文，数组原型与宿主不同，比较前先落到宿主数组。
  assert.deepEqual(Array.from(points, (point) => point.name), ['消防泵房', '消防泵房入口', '消防泵房出口']);
  // 内部键必须仍然唯一，只是不再从位置ID 派生。
  assert.equal(new Set(Array.from(points, (point) => point.id)).size, 3);
  for (const point of points) assert.ok(!point.id.includes('#'), `id 不应带 # 后缀：${point.id}`);
  // 位置ID 原值必须原样保留，供「跟随所在房间」回写。
  assert.deepEqual(
    Array.from(points, (point) => point.positionID),
    ['2096883153518624800', '2096883153518624800', '2096883153518624800'],
  );
  assert.equal(issues.length, 0);
  assert.equal(warnings.length, 0);
});

test('a real 点位编号 column still de-duplicates with #2', () => {
  const context = buildContext();
  const issues = [];
  const warnings = [];
  const raw = [
    { __row: 2, 点位编号: 'D001', 名称: 'A', 数据坐标: '10,20', 楼层: '1F' },
    { __row: 3, 点位编号: 'D001', 名称: 'B', 数据坐标: '30,40', 楼层: '1F' },
  ];
  raw.headers = ['点位编号', '名称', '数据坐标', '楼层'];
  const points = context.normalizeImported(raw, {
    strictStandard: false,
    collectIssues: true,
    issues,
    warnings,
  });

  assert.deepEqual(Array.from(points, (point) => point.id), ['D001', 'D001#2']);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].field, '点位编号');
});

test('a row that only carries 位置ID still imports instead of being skipped', () => {
  const context = buildContext();
  const issues = [];
  const warnings = [];
  const raw = [{ __row: 2, 位置ID: '2096883153518624800', 数据坐标: '2161,924', 楼层: 'F2' }];
  raw.headers = ['位置ID', '数据坐标', '楼层'];
  const points = context.normalizeImported(raw, {
    strictStandard: false,
    collectIssues: true,
    issues,
    warnings,
  });

  assert.equal(points.length, 1);
  assert.equal(points[0].positionID, '2096883153518624800');
  assert.equal(issues.length, 0);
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
