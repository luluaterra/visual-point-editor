const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 楼栋识别（2026-12-09 重新启用）锁住四件事：
//   ① 表里的「楼栋」列是事实来源：列里写什么就认什么，设备名不能反过来盖掉它；
//   ② 列里认不出时才退回设备名**开头**的楼栋标识，名字中间的「9号客梯」不算楼栋；
//   ③ 列 / 文件名 / 设备名三种写法归一到同一个键（3号楼 / 3栋 / 3 → 3#），
//      否则同一栋楼会被拆成两个图纸集合；
//   ④ 「点位数据.csv」这类通用文件名不被当成楼栋，避免切进空图纸集合把画布清空。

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
  // 参数表里可能有解构默认值（{source='building-column'}）：先找到参数表的右括号，
  // 再找函数体的左花括号 —— 直接取第一个 { 会在解构处提前结束。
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
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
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

// 取生产代码里的 const 字面量（IMG_FLOOR_SPAN / 通用楼栋名词表），不复制一份到测试里。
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
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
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
      'const buildingOfPointCache=new WeakMap();',
      'let currentBuildingId="";const buildingImageSets=new Map();',
      extractFunction(appScript, 'basenameWithoutExtension'),
      extractFunction(appScript, 'stripBuildingQualifier'),
      extractFunction(appScript, 'buildingMarkersOf'),
      extractFunction(appScript, 'buildingGroupKeyOf'),
      extractFunction(appScript, 'buildingMarkerAtStart'),
      extractFunction(appScript, 'isGenericBuildingName'),
      extractFunction(appScript, 'customBuildingLabel'),
      extractFunction(appScript, 'resolveBuildingInput'),
      extractFunction(appScript, 'inferBuildingNameFromFile'),
      extractFunction(appScript, 'resolveBuildingId'),
      extractFunction(appScript, 'resolvePointBuilding'),
      extractFunction(appScript, 'buildingOfPoint'),
    ].join('\n'),
    context,
  );
  return context;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('楼栋列是事实来源：列里认得出就用列，设备名不能盖掉它', () => {
  const context = buildContext();
  const cases = [
    ['3号楼', '3#'],
    ['17#示例学院', '17#'],
    ['3', '3#'],
    ['3栋', '3#'],
    ['1#宿舍楼', '1#'],
    ['示例学院', '示例学院'],
    ['门诊楼', '门诊楼'],
    ['1号楼房间', '1#'],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(
      context.resolveBuildingInput(raw, { source: 'building-column' }).building,
      expected,
      `楼栋列 ${raw}`,
    );
  }
  // 列里没有楼栋号、名字开头有楼栋号时，必须听列的。
  assert.equal(
    context.buildingOfPoint({ building: '示例学院', name: '3号楼-1F-N301' }),
    '示例学院',
  );
  assert.equal(
    context.buildingOfPoint({ building: '3号楼', name: '21号楼-3F-N301' }),
    '3#',
  );
});

test('楼栋列为空 → 未识别楼栋，不退回设备名', () => {
  const context = buildContext();
  const names = [
    '21号楼-3F-N301',
    '12#2F206室JK272',
    '3栋-2F-东',
    '20#-E104-双联开关3',
    'B1层9号客梯对面步梯',
    '一层2号电梯前室',
    '消防泵01',
  ];
  for (const name of names) {
    assert.equal(context.buildingOfPoint({ building: '', name }), '', `设备名 ${name} 不能自己成为楼栋`);
  }
});

test('列里是无效值时归未识别，不退回设备名', () => {
  const context = buildContext();
  assert.equal(context.buildingOfPoint({ building: '-', name: '21号楼-3F-N301' }), '');
  assert.equal(context.buildingOfPoint({ building: '-', name: '消防泵01' }), '');
});

test('列 / 文件名 / 设备名归一到同一个楼栋键', () => {
  const context = buildContext();
  const keys = new Set([
    context.resolveBuildingInput('3号楼', { source: 'building-column' }).building,
    context.resolveBuildingInput('3栋', { source: 'building-column' }).building,
    context.resolveBuildingInput('3', { source: 'building-column' }).building,
    context.resolveBuildingInput('3#', { source: 'building-column' }).building,
    context.resolveBuildingInput('3号楼-1F-N301', { source: 'device-name' }).building,
    context.resolveBuildingInput('3号楼', { source: 'file-name' }).building,
  ]);
  assert.deepEqual([...keys], ['3#']);
});

test('图纸文件名推出楼栋时也归一：3号楼_1F.png → 3#', () => {
  const context = buildContext();
  assert.equal(context.resolveBuildingId('3号楼_1F.png'), '3#');
  assert.equal(context.resolveBuildingId('1#_B1F.png'), '1#');
  assert.equal(context.resolveBuildingId('门诊楼_3F.png'), '门诊楼');
  assert.equal(context.resolveBuildingId('病房楼_5-11F.png'), '病房楼');
});

test('通用文件名不当楼栋，避免切进空图纸集合', () => {
  const context = buildContext();
  for (const name of ['点位数据.csv', '点位数据_1F.csv', '数据.csv', '点位表.xlsx', '模板.csv']) {
    assert.equal(context.inferBuildingNameFromFile(name), '', name);
  }
});

test('楼栋号写法：N号 / N栋 / N幢 / N座 都归一成 N#', () => {
  const context = buildContext();
  assert.deepEqual(Array.from(context.buildingMarkersOf('17号示例学院')), ['17#']);
  assert.deepEqual(Array.from(context.buildingMarkersOf('3栋')), ['3#']);
  assert.deepEqual(Array.from(context.buildingMarkersOf('2幢')), ['2#']);
  assert.deepEqual(Array.from(context.buildingMarkersOf('1座')), ['1#']);
  assert.deepEqual(Array.from(context.buildingMarkersOf('SK_3HL')), []);
});

test('裸数字只在楼栋列里当楼栋号，文件名里的 3.png 是楼层图', () => {
  const context = buildContext();
  assert.equal(context.resolveBuildingInput('3', { source: 'building-column' }).building, '3#');
  assert.notEqual(context.resolveBuildingInput('3', { source: 'file-name' }).building, '3#');
});

test('连体楼 3#4#宿舍楼 整体一栋，统一成无分隔符 3#4#', () => {
  const context = buildContext();
  for (const raw of ['3#4#宿舍楼', '3#4#', '3#-4#', '3#~4#', '3#、4#', '3号楼4号楼']) {
    assert.equal(context.resolveBuildingInput(raw, { source: 'building-column' }).building, '3#4#', raw);
  }
  assert.equal(context.resolveBuildingId('3#4#公寓楼_3F.png'), '3#4#');
  // 单栋不能被连体楼吃掉
  assert.equal(context.resolveBuildingInput('3#宿舍楼', { source: 'building-column' }).building, '3#');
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
