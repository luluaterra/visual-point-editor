// 公用楼层点位匹配回归（v1.93+）：同一张底图对应多层时，按「剥掉楼层提示后的编号 / 名称+房间 / 名称 / 房间」
// 逐级唯一匹配；不同楼栋互不串配，目标层同一键出现多个候选时不猜。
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

const context = vm.createContext({
  points: [],
  floorOf: (p) => p.floor || '',
  pointInBuilding: (p, building) => !building || p.building === building,
  currentBuildingFilter: () => '',
});
vm.runInContext([
  extractFunction(appScript, 'stripFloorHints'),
  extractFunction(appScript, 'roomTailKey'),
  extractFunction(appScript, 'pointMatchCandidates'),
  extractFunction(appScript, 'buildUniqueCandidateMaps'),
  extractFunction(appScript, 'matchSharedPoints'),
].join('\n'), context);

const p = (id, name, room, floor, building = '3#') => ({ id, name, room, floor, building });

const pts = [
  p('D15-1', '15F走道烟感1', '15001', 'F15'),
  p('D15-2', '15F电梯厅烟感', '15002', 'F15'),
  p('D15-3', '15F重复名', '15003', 'F15'),
  p('D16-1', '16F走道烟感1', '16001', 'F16'),
  p('D16-2', '16F电梯厅烟感', '16002', 'F16'),
  p('D16-3A', '16F重复名', '16003', 'F16'),
  p('D16-3B', '16F重复名', '16004', 'F16'),
  // 另一栋同楼层同名，必须隔离
  p('X15-1', '15F走道烟感1', '15001', 'F15', '2#'),
  p('X16-1', '16F走道烟感1', '16001', 'F16', '2#'),
  p('X15-2', '15F电梯厅烟感', '15002', 'F15', '2#'),
  p('X16-2', '16F电梯厅烟感', '16002', 'F16', '2#'),
];

context.points = pts;
const pairs = context.matchSharedPoints('F15', 'F16', '3#');
const map = new Map(pairs.map(([s, t]) => [s.id, t.id]));
assert.equal(map.get('D15-1'), 'D16-1', '15F走道烟感1 应配到同栋 16F 同名点');
assert.equal(map.get('D15-2'), 'D16-2', '15F电梯厅烟感 应配到同栋 16F 同名点');
assert.equal(map.has('D15-3'), false, '目标层「重复名」有两个唯一性冲突候选时不应乱配');
assert.equal(map.has('D15-1') && map.get('D15-1').startsWith('X'), false, '不能跨楼栋匹配');

// 房间号后四位也能作为唯一匹配键：名称不同但编号/房间尾号相同
const pts2 = [
  p('A15', '15F旧名称', '15001', 'F15'),
  p('B16', '16F新名称', '15001', 'F16'),
];
context.points = pts2;
const pairs2 = context.matchSharedPoints('F15', 'F16', '3#');
assert.equal(pairs2.length, 1, '名称不同时房间号尾四位 0001 应唯一匹配');
assert.equal(pairs2[0][1].id, 'B16');

console.log('shared-floor-match checks passed');


