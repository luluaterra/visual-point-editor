// 空间数据集 2.0 适配回归（v1.88）：
// 2.0 一层一条、楼层局部左上原点 y 向下；1.0 兼容（按 represents 展开 + perLayer* 取值）；旧 2.0 兼容（y 向上）。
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
  extractFunction(appScript, 'datasetFloorToEditorFloor'),
  extractFunction(appScript, 'normalizeSpaceDataset'),
  extractFunction(appScript, 'buildSpaceFloorIndex'),
  extractFunction(appScript, 'parseSpaceDatasetText'),
  extractFunction(appScript, 'layerSpaceName'),
  extractFunction(appScript, 'layerSpacePositionId'),
  extractFunction(appScript, 'layerSpacePositionID'),
  extractFunction(appScript, 'currentSpaceAlign'),
  extractFunction(appScript, 'spacePointToImage'),
  'var W=1000,H=500;var floorFilter={value:\'F1\'};var spaceAlignByFloor=new Map();',
].join('\n'), context);

const norm = (data) => vm.runInContext('normalizeSpaceDataset', context)(data);
const ext = (name) => vm.runInContext(name, context);
// vm 里创建的对象原型属于另一个 realm，strict deepEqual 前转成普通对象。
const plain = (v) => JSON.parse(JSON.stringify(v));

// 2.0 正式格式样例：F1 独立层 + F3/F7 共用图纸（已展开成两条独立楼层记录）。
const ds2 = {
  formatVersion: '2.0',
  coordinateBasis: 'floor-local-left-top-y-down',
  project: '测试项目',
  generatedAt: '2026-12-15T00:00:00.000Z',
  unit: 'mm',
  extra: { coordinateSystem: null },
  building: { name: '1#宿舍楼', industry: 'school', parkCode: '01A01', regionCode: '01A01A01', buildingCode: '01A01A01A01', extra: { nameSource: null } },
  floors: [
    {
      floorKey: 'F1', floorOrder: 1, floorName: '一层', floorCode: 'C1',
      drawing: { drawingKey: 'F1', drawingName: '一层', represents: ['F1'], frame: { minx: 0, miny: 0, maxx: 1000, maxy: 500 }, drawingSize: { width: 1000, height: 500 }, drawingScale: 10 },
      extra: { background: null },
      spaces: [{
        locationNumber: '010001', locationId: '2098309502409437187', locationName: '送风井', locationType: '房间', spaceUse: null, spaceArea: 0.8,
        polygon: [[100, 50], [100, 100], [200, 100], [200, 50]], holes: [],
        extra: { bbox: null, textPos: null, source: 'closed', status: 'draft', mergedWarning: null, platformArea: null, match: null, numberSource: null },
      }],
    },
    {
      floorKey: 'F3', floorOrder: 2, floorName: '三层', floorCode: 'C3',
      drawing: { drawingKey: 'F3', drawingName: '三层（代表F3/F7）', represents: ['F3', 'F7'], frame: { minx: 0, miny: 0, maxx: 2000, maxy: 1000 }, drawingSize: { width: 2000, height: 1000 }, drawingScale: 10 },
      extra: { background: null },
      spaces: [{ locationNumber: '030001', locationId: '111', locationName: '三层房间', locationType: '房间', spaceUse: null, spaceArea: 20, polygon: [[0, 0], [0, 100], [100, 100], [100, 0]], holes: [], extra: { source: 'closed', status: 'draft' } }],
    },
    {
      floorKey: 'F7', floorOrder: 3, floorName: '七层', floorCode: 'C7',
      drawing: { drawingKey: 'F3', drawingName: '三层（代表F3/F7）', represents: ['F3', 'F7'], frame: { minx: 0, miny: 0, maxx: 2000, maxy: 1000 }, drawingSize: { width: 2000, height: 1000 }, drawingScale: 10 },
      extra: { background: null },
      spaces: [{ locationNumber: '070001', locationId: '222', locationName: '七层房间', locationType: '房间', spaceUse: null, spaceArea: 20, polygon: [[0, 0], [0, 100], [100, 100], [100, 0]], holes: [], extra: { source: 'closed', status: 'draft' } }],
    },
  ],
};
const raw2 = JSON.stringify(ds2);

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('2.0 归一：building 对象取 name，字段映射到编辑器模型', () => {
  const n = norm(ds2);
  assert.equal(n.formatVersion, '2.0');
  assert.equal(n.formatLabel, '2.0');
  assert.equal(n.buildingName, '1#宿舍楼');
  assert.equal(n.floors.length, 3);
  const f1 = n.floors[0];
  assert.equal(f1.floorKey, 'F1');
  assert.equal(f1.floorName, '一层');
  assert.equal(f1.yDown, true);
  assert.deepEqual(plain(f1.frame), { minx: 0, miny: 0, maxx: 1000, maxy: 500 });
  const sp = f1.spaces[0];
  assert.equal(sp.name, '送风井');
  assert.equal(sp.positionId, '010001');
  assert.equal(sp.positionID, '2098309502409437187');
  assert.equal(sp.area, 0.8);
  assert.equal(sp.type, '房间');
  assert.equal(sp.source, 'closed');
  assert.equal(sp.status, 'draft');
  // 原始对象只读：不写回任何归一字段/缓存字段
  assert.equal(n.rawDataset, ds2);
  assert.equal(JSON.stringify(ds2), raw2);
});

test('2.0 一层一条：同图各层各自独立，F7 拿到自己的位置ID而不是 F3 的', () => {
  const n = norm(ds2);
  const index = ext('buildSpaceFloorIndex')(n);
  assert.deepEqual([...index.keys()].sort(), ['F1', 'F3', 'F7']);
  assert.notEqual(index.get('F3'), index.get('F7'));
  assert.equal(index.get('F3').spaces[0].positionID, '111');
  assert.equal(index.get('F7').spaces[0].positionID, '222');
  assert.equal(index.get('F7').spaces[0].name, '七层房间');
  // 不按 drawing.represents 把 F3 的记录挂到 F7 上
  assert.equal(index.get('F7').raw.drawing.drawingKey, 'F3');
});

test('2.0 坐标：楼层局部左上原点 y 向下，不再翻转', () => {
  const n = norm(ds2);
  const f1 = n.floors[0]; // frame 1000×500，底图 1000×500 px
  const toPx = ext('spacePointToImage');
  assert.deepEqual(plain(toPx(f1, [100, 50])), { x: 100, y: 50 });
  assert.deepEqual(plain(toPx(f1, [250, 125])), { x: 250, y: 125 });
  assert.deepEqual(plain(toPx(f1, [0, 500])), { x: 0, y: 500 });
});

test('对齐量仍按楼层生效（2.0）', () => {
  const n = norm(ds2);
  const toPx = ext('spacePointToImage');
  const alignMap = vm.runInContext('spaceAlignByFloor', context);
  alignMap.set('F1', { dx: 10, dy: 20 });
  assert.deepEqual(plain(toPx(n.floors[0], [100, 50])), { x: 110, y: 70 });
  alignMap.delete('F1');
});

test('parseSpaceDatasetText 走归一，错误提示明确', () => {
  const parse = ext('parseSpaceDatasetText');
  const n = parse(raw2);
  assert.equal(n.buildingName, '1#宿舍楼');
  assert.throws(() => parse('{bad json'), /JSON 解析失败/);
  assert.throws(() => parse('{}'), /不是有效的空间数据集/);
  assert.throws(() => parse(JSON.stringify({ formatVersion: '3.0', floors: [{ floorKey: 'F1' }] })), /不支持的空间数据集格式版本/);
  assert.throws(() => parse(JSON.stringify({ formatVersion: '2.0', coordinateBasis: 'cad-absolute', floors: [{ floorKey: 'F1' }] })), /坐标基准不支持/);
  assert.throws(() => parse(JSON.stringify({ floors: [{ floorKey: 'F1', drawing: { frame: { minx: 0, miny: 0, maxx: 10, maxy: 10 } } }] })), /缺少 formatVersion/);
});

test('1.0 兼容：按 represents 展开一层一条，perLayer* 取本层值，y 向上翻转保留', () => {
  const ds1 = {
    schemaVersion: '1.0',
    building: '1#宿舍楼',
    floors: [{
      floorId: 'F13', floorName: '十三层', represents: ['F13', 'F17', 'F18'],
      frame: { minx: 156001, miny: 97443, maxx: 195801, maxy: 135993 },
      spaces: [{
        name: '宿舍01', area: 29.1, source: 'closed', status: 'draft',
        polygon: [[158230, -511537], [158230, -502683], [161519, -502683], [161519, -511537]],
        positionId: '130001', positionID: '2098309502770147329',
        perLayerPositionId: { F13: '130001', F17: '170001', F18: '180001' },
        perLayerPositionID: { F17: '2098309502791118854', F18: '2098309502816284674' },
      }],
    }],
  };
  const n = norm(ds1);
  assert.equal(n.formatVersion, '1.0');
  assert.equal(n.buildingName, '1#宿舍楼');
  assert.equal(n.floors.length, 3);
  const index = ext('buildSpaceFloorIndex')(n);
  assert.deepEqual([...index.keys()].sort(), ['F13', 'F17', 'F18']);
  assert.equal(index.get('F13').yDown, false);
  assert.equal(index.get('F13').spaces[0].name, '宿舍01');
  assert.equal(index.get('F13').spaces[0].positionID, '2098309502770147329');
  assert.equal(index.get('F17').spaces[0].positionId, '170001');
  assert.equal(index.get('F17').spaces[0].positionID, '2098309502791118854');
  assert.equal(index.get('F18').spaces[0].positionId, '180001');
  assert.equal(index.get('F18').spaces[0].positionID, '2098309502816284674');
  assert.equal(index.get('F17').spaces[0].area, 29.1);
  // 1.0 的 y 向上：CAD maxy 对应底图顶部、miny 对应底图底部（frame 39800×38550）
  const toPx = ext('spacePointToImage');
  const floor13 = index.get('F13');
  assert.deepEqual(plain(toPx(floor13, [156001, 135993])), { x: 0, y: 0 });
  assert.deepEqual(plain(toPx(floor13, [156001, 97443])), { x: 0, y: 500 });
});

test('旧 2.0（floor-local-left-bottom-y-up）兼容：局部 y 向上翻转', () => {
  const oldDs = {
    formatVersion: '2.0',
    coordinateBasis: 'floor-local-left-bottom-y-up',
    building: { name: '1#宿舍楼' },
    floors: [{
      floorKey: 'F1', floorOrder: 1, floorName: '一层',
      drawing: {
        drawingKey: 'F1', drawingName: '一层', represents: ['F1'],
        frame: { minx: 0, miny: 0, maxx: 1000, maxy: 500 },
        cadFrame: { minx: 156001, miny: 97443, maxx: 195801, maxy: 135993 },
        drawingSize: { width: 1000, height: 500 }, drawingScale: 10,
      },
      spaces: [{ locationNumber: '010001', locationId: '2098309502409437187', locationName: '送风井', locationType: '房间', spaceUse: null, spaceArea: 0.8, polygon: [[100, 450], [100, 400], [200, 400], [200, 450]], holes: [], extra: { source: 'closed', status: 'draft' } }],
    }],
  };
  const n = norm(oldDs);
  assert.equal(n.formatVersion, '2.0');
  assert.equal(n.formatLabel, '2.0（旧坐标）');
  const f = n.floors[0];
  assert.equal(f.yDown, false);
  assert.equal(f.spaces[0].positionID, '2098309502409437187');
  const toPx = ext('spacePointToImage');
  assert.deepEqual(plain(toPx(f, [100, 450])), { x: 100, y: 50 });
});

test('源码锁：索引不再用 represents；搜索不再遍历 perLayer；工程保存/导出写原始数据集', () => {
  assert.match(appScript, /const ny=floor\.yDown===false\?\(fr\.maxy-pt\[1\]\):\(pt\[1\]-fr\.miny\)/);
  assert.match(appScript, /function buildSpaceFloorIndex\(data\)\{[\s\S]*?datasetFloorToEditorFloor\(f\.floorKey\?\?f\.floorId\)/);
  assert.doesNotMatch(appScript, /const keys=new Set\(\[f\.floorId/);
  assert.doesNotMatch(appScript, /const layerList=layers\.length\?layers:\[fl\.floorId\]/);
  assert.match(appScript, /spaceDataset:rawSpaceDatasetForSave\(spaceDataset\)\|\|null/);
  assert.match(appScript, /dataset:rawSpaceDatasetForSave\(entry\.dataset\)/);
  assert.match(appScript, /const sd=project\.spaceDataset\?normalizeSavedSpaceDataset\(project\.spaceDataset\):null/);
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error && error.stack ? error.stack.split('\n').slice(0, 3).join('\n      ') : error}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exitCode = failed ? 1 : 0;
