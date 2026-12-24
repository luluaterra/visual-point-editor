// 底图楼层范围匹配回归（v1.90）：v1.86 把楼层键统一成 F1/B1 后，
// 范围匹配里的正则仍只认 B 前缀，导致 F4-F12.png 只认出 F4/F12，F5~F11 丢底图。
// 运行：node tests/floor-range-match.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');
new vm.Script(appScript, { filename: path.join(root, 'index.html') });

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const bodyStart = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  let quote = '';
  let escaped = false;
  let line = false;
  let block = false;
  const backslash = String.fromCharCode(92);
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (line) { if (ch === '\n') line = false; continue; }
    if (block) { if (ch === '*' && next === '/') { block = false; i += 1; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === backslash) escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { line = true; i += 1; continue; }
    if (ch === '/' && next === '*') { block = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated ${name}`);
}

// matchImageFloorName 依赖的常量与辅助函数都在这段里；knownFloorTokensForMatching
// 在测试中通过显式传入 knownFloors 跳过（它依赖页面全局状态）。
const segStart = appScript.indexOf("const WRAP_CHARS='（");
const segEnd = appScript.indexOf('  function floorsFromImageName(');
if (segStart < 0 || segEnd <= segStart) throw new Error('matchImageFloorName segment not found');
const segment = appScript.slice(segStart, segEnd);

const context = vm.createContext({ console });
vm.runInContext([
  "const CN_NUMERALS={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};",
  extractFunction(appScript, 'cnNumeral'),
  extractFunction(appScript, 'canonicalFloorToken'),
  extractFunction(appScript, 'floorRank'),
  extractFunction(appScript, 'customFloorLabel'),
  extractFunction(appScript, 'imageFallbackFloorLabel'),
  segment,
].join('\n'), context);

const known = new Set(['B1', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9',
  'F10', 'F11', 'F12', 'F13', 'F14', 'F15', 'F16']);
const match = (name) => context.matchImageFloorName(name, { knownFloors: known });
const floorsOf = (name) => [...match(name).floors].join(',');

// 范围展开：新格式 F4-F12 / 15F-21F、旧格式 1F-3F、裸数字端 5-11F、地下 B1-B3。
assert.equal(floorsOf('F4-F12.png'), 'F4,F5,F6,F7,F8,F9,F10,F11,F12');
assert.equal(floorsOf('15F-21F.png'), 'F15,F16,F17,F18,F19,F20,F21');
assert.equal(floorsOf('5-11F.png'), 'F5,F6,F7,F8,F9,F10,F11');
assert.equal(floorsOf('1F-3F.png'), 'F1,F2,F3');
assert.equal(floorsOf('B1-B3.png'), 'B3,B2,B1');

// 倒序范围仍然不支持（整张图不导入），不能静默拆成两个单层。
const reversed = match('F12-F4.png');
assert.equal([...reversed.floors].length, 0);
assert.ok(reversed.unknown.includes('F12-F4'));

// 连写公用层与空名单层不受影响。
assert.equal(floorsOf('F9F10F12F13.png'), 'F9,F10,F12,F13');
assert.equal(floorsOf('F14 F15.png'), 'F14,F15');
assert.equal(floorsOf('F5JCF6.png'), 'F5JC,F6');

// 真实截图整套：B1/F1/F2/F3/F4-F12/F13/F14 F15/F16 覆盖全部 17 层。
const shots = ['B1', 'F1', 'F2', 'F3', 'F4-F12', 'F13', 'F14 F15', 'F16'];
const covered = new Set();
for (const shot of shots) {
  const res = match(`${shot}.png`);
  assert.equal(res.unknown.length + res.ambiguous.length + res.missing.length, 0, `${shot}.png 不应被拦停`);
  for (const floor of res.floors) covered.add(floor);
}
assert.equal([...covered].sort().join(','),
  [...known].sort().join(','), '整套截图应覆盖 B1 + F1~F16');

console.log('floor-range-match checks passed');
