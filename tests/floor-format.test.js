// 楼层格式回归（v1.85）：所有楼层键统一为 B1 / F1，旧写法 1F / B1F 仍可识别。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(s => s.trim());
const appScript = scripts.find(s => s.includes('APP_TITLE_BASE'));
new vm.Script(appScript, { filename: path.join(root, 'index.html') });

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const bodyStart = source.indexOf('{', source.indexOf(')', start));
  let depth = 0, quote = '', escaped = false, line = false, block = false;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (line) { if (ch === '\n') line = false; continue; }
    if (block) { if (ch === '*' && next === '/') { block = false; i += 1; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { line = true; i += 1; continue; }
    if (ch === '/' && next === '*') { block = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`unterminated ${name}`);
}

const context = vm.createContext({});
vm.runInContext([
  "const CN_NUMERALS={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};",
  extractFunction(appScript, 'cnNumeral'),
  extractFunction(appScript, 'canonicalFloorToken'),
  extractFunction(appScript, 'floorRank'),
  extractFunction(appScript, 'normalizeFloorKey'),
  extractFunction(appScript, 'datasetFloorToEditorFloor'),
  extractFunction(appScript, 'editorFloorToDatasetLayer'),
  extractFunction(appScript, 'stripFloorHints'),
].join('\n'), context);

const cases = [
  ['B1', 'B1'], ['B1F', 'B1'], ['b1', 'B1'], ['B01F', 'B1'],
  ['F1', 'F1'], ['1F', 'F1'], ['f1', 'F1'], ['F01', 'F1'], ['01F', 'F1'],
  ['5FJC', 'F5JC'], ['F5JC', 'F5JC'], ['1FJC', 'F1JC'],
  ['B1FJC', 'B1JC'], ['B1JC', 'B1JC'],
  ['1J', 'F1JC'], ['1JF', 'F1JC'],
  ['负一', 'B1'], ['地下一层', 'B1'],
  ['一层', 'F1'], ['十二层', 'F12'],
  ['RF', 'RF'], ['JF', 'JF'],
  ['0F', ''], ['B0', ''], ['', ''],
];
for (const [input, expected] of cases) {
  assert.equal(context.canonicalFloorToken(input), expected, `canonicalFloorToken(${input})`);
}
assert.equal(context.canonicalFloorToken('M0'), '', '自定义层名交给 resolveFloorInput 兜底');

assert.ok(context.floorRank('B3') < context.floorRank('B2'));
assert.ok(context.floorRank('B2') < context.floorRank('B1'));
assert.ok(context.floorRank('B1') < context.floorRank('F1'));
assert.ok(context.floorRank('F1') < context.floorRank('F2'));
assert.ok(context.floorRank('F1') < context.floorRank('F1JC'));
assert.ok(context.floorRank('F1JC') < context.floorRank('F2'));
assert.ok(context.floorRank('JF') < context.floorRank('RF'));
// 旧格式仍能排序（迁移前的工程/缓存）
assert.equal(context.floorRank('B1F'), context.floorRank('B1'));
assert.equal(context.floorRank('1F'), context.floorRank('F1'));

assert.equal(context.datasetFloorToEditorFloor('F1'), 'F1');
assert.equal(context.datasetFloorToEditorFloor('B1'), 'B1');
assert.equal(context.datasetFloorToEditorFloor('1F'), 'F1');
assert.equal(context.datasetFloorToEditorFloor('B1F'), 'B1');
assert.equal(context.datasetFloorToEditorFloor('M0'), 'M0');

assert.equal(context.editorFloorToDatasetLayer('F1'), 'F1');
assert.equal(context.editorFloorToDatasetLayer('B1'), 'B1');
assert.equal(context.editorFloorToDatasetLayer('F5JC'), 'F5JC');
assert.equal(context.editorFloorToDatasetLayer('M0'), 'M0');

// 旧工程 / 旧图纸库加载时的键迁移：只迁标准写法，自定义层名与内部键原样保留。
assert.equal(context.normalizeFloorKey('1F'), 'F1');
assert.equal(context.normalizeFloorKey('B1F'), 'B1');
assert.equal(context.normalizeFloorKey('5FJC'), 'F5JC');
assert.equal(context.normalizeFloorKey('M0'), 'M0');
assert.equal(context.normalizeFloorKey('__default__'), '__default__');
assert.equal(context.normalizeFloorKey(''), '');

// 公用层跨层匹配要剥掉设备名里的楼层提示：新格式（F1/B1）和旧格式（1F/B1F）都得剥掉，
// 否则「F1-东厅」/「F2-东厅」会被当成两个不同位置，公用层联动失效。
assert.equal(context.stripFloorHints('F3-东厅'), '东厅');
assert.equal(context.stripFloorHints('B1-西厅'), '西厅');
assert.equal(context.stripFloorHints('1F-东厅'), '东厅');
assert.equal(context.stripFloorHints('B1F-西厅'), '西厅');
assert.equal(context.stripFloorHints('F5JC-南'), '南');
assert.equal(context.stripFloorHints('B1JC-北'), '北');

// 源码锁：导入时楼层列要先归一；保存写回不再出现 1F/B1F 的构造。
assert.match(appScript, /rawFloor=.*resolveFloorInput\(rawFloor,\{source:'floor-column'\}\)/);
assert.match(appScript, /function planRowValues/);
// 源码锁：打开旧工程时「当前楼层 / 正在显示的楼层」也要先迁移，否则和下拉里的新格式选项对不上。
assert.match(appScript, /const wantedFloor=normalizeFloorKey\(String\(view\.currentFloor\|\|'all'\)\)/);
assert.match(appScript, /const wantedFloor=normalizeFloorKey\(String\(state\.currentFloor\|\|'all'\)\)/);
assert.match(appScript, /imageFloor=normalizeFloorKey\(String\(state\.imageFloor/);
assert.match(appScript, /imageFloor=normalizeFloorKey\(String\(view\.imageFloor/);

console.log(`${cases.length + 31} floor-format checks passed`);
