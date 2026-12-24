// 设备名里的弱楼层写法回归（v1.92）：
// 裸数字楼层只认设备名开头，可跟中文（17主任办公室2 → F17、21护士长办公室 → F21），
// 纯数字限 1~2 位，不能把「206室配电箱」这类房间号认成楼层；「2号机房」的 2号 是楼栋前缀要剥掉。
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

function extractConst(source, name) {
  const marker = `const ${name}=`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing const ${name}`);
  let quote = '', escaped = false, depth = 0;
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

const context = vm.createContext({});
vm.runInContext([
  "const CN_NUMERALS={'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};",
  extractFunction(appScript, 'cnNumeral'),
  extractFunction(appScript, 'canonicalFloorToken'),
  extractConst(appScript, 'STRONG_FLOOR'),
  extractConst(appScript, 'WEAK_FLOOR'),
  extractFunction(appScript, 'customFloorLabel'),
  extractFunction(appScript, 'resolveFloorInput'),
].join('\n'), context);

const floorOfDevice = (name) => context.resolveFloorInput(name, { source: 'device-name' }).floor;

assert.equal(floorOfDevice('17主任办公室2'), 'F17');
assert.equal(floorOfDevice('21护士长办公室'), 'F21');
assert.equal(floorOfDevice('206室配电箱'), '', '三位数房间号不能当楼层');
assert.equal(floorOfDevice('2号机房'), '', '2号 是楼栋前缀要剥掉，不是楼层');
assert.equal(floorOfDevice('12#2F206室JK272'), 'F2');
assert.equal(floorOfDevice('21号楼-3F-N301后端'), 'B3', '楼栋前缀后的前导负号是地下层');
assert.equal(floorOfDevice('1号楼1F-侧厅北向南'), 'F1');
assert.equal(floorOfDevice('B1水泵房'), 'B1');
assert.equal(floorOfDevice('3-侧厅'), 'F3');
assert.equal(floorOfDevice('点位数据'), '');

// 源码锁：中文朝向（北/东/南/西/其他）不是数字角度，静默忽略且不逐行报警；像数字的脏值仍报警。
assert.ok(appScript.includes("else if(/^[+\\-.]?\\d/.test(dirText))reportWarning(rowNo,'方向','不是有效数字','已忽略');"));
console.log('floor-device-name checks passed');
