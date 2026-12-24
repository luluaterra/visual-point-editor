const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 回归（v1.91）：打开以前做过的数据表时自动带底图，不能带出别的项目/别的表的图。
// 覆盖：图纸库按数据表来源隔离、旧记录不被跨栋改写、恢复按最近保存优先、
// 楼层图文件名不被误认成楼栋名，以及导入流程「关联资源优先、换表先清会话图纸」的源码锁。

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
  const found = source.indexOf(marker);
  if (found < 0) throw new Error(`Missing function ${name}`);
  const start = found >= 6 && source.slice(found - 6, found) === 'async ' ? found - 6 : found;
  let cursor = found + marker.length - 1;
  let depth = 0;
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
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const bodyStart = source.indexOf('{', cursor);
  depth = 0; quote = ''; escaped = false; let line = false, block = false;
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

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function buildRestoreContext({ index, sets = new Map(), bound = [] }) {
  const store = index.map((rec) => ({ ...rec }));
  const context = vm.createContext({
    buildingImageSets: sets,
    normalizeImageSetId: (value) => {
      const raw = String(value || '').trim();
      return !raw || raw === '__unassigned__' ? '__unassigned__' : raw;
    },
    effectiveDrawingRecordBuilding: (rec) => String(rec?.buildingKey || '').trim() || '__unassigned__',
    withDrawingStoreLock: (task) => task(),
    dsReadIndex: async () => store.map((rec) => ({ ...rec })),
    dsWriteIndex: async (list) => {
      store.length = 0;
      for (const rec of list) store.push({ ...rec });
      return true;
    },
    dsGetFile: async (rec) => ({
      name: rec.name,
      size: rec.size,
      lastModified: rec.lastModified,
    }),
    createImageMeta: (file, floors) => ({
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      floors,
    }),
    floorsFromImageName: () => [],
    normalizeFloorKey: (floor) => floor,
    imageSetFor: (id) => {
      if (!sets.has(id)) sets.set(id, { images: {}, conflicts: [], mappings: [] });
      return sets.get(id);
    },
    bindFloorImageInto: (images, floor, meta, conflicts) => {
      bound.push({ floor, name: meta.name });
      if (images[floor]) return false;
      images[floor] = meta;
      return true;
    },
  });
  vm.runInContext(
    [extractFunction(appScript, 'restorePersistedDrawingsForBuilding')].join('\n'),
    context,
  );
  return { context, store };
}

test('图纸库按数据表来源隔离：同名楼栋的其他项目图纸不会被恢复', async () => {
  const index = [
    { id: 'a', name: 'F1.png', size: 100, lastModified: 1, floors: ['F1'], buildingKey: '1#', dataSource: 'SRC_A', savedAt: 100 },
    { id: 'b', name: 'F1.png', size: 90, lastModified: 2, floors: ['F1'], buildingKey: '1#', dataSource: 'SRC_B', savedAt: 200 },
    { id: 'c', name: 'F1.png', size: 80, lastModified: 3, floors: ['F1'], buildingKey: '1#', dataSource: '', savedAt: 300 },
  ];
  const sets = new Map();
  const { context } = buildRestoreContext({ index, sets });
  const restored = await context.restorePersistedDrawingsForBuilding('1#', { sourceKey: 'SRC_A' });
  assert.equal(restored, 1);
  assert.equal(sets.get('1#').images.F1.size, 100, '只应恢复 SRC_A 自己的 F1');
});

test('有数据表来源时不拿旧版未归属记录跨项目兜底', async () => {
  const index = [
    { id: 'u1', name: 'F2.png', size: 1, lastModified: 1, floors: ['F2'], buildingKey: '', dataSource: '', savedAt: 10 },
    { id: 'u2', name: 'F2.png', size: 2, lastModified: 2, floors: ['F2'], buildingKey: '', dataSource: 'SRC_B', savedAt: 20 },
  ];
  const sets = new Map();
  const { context } = buildRestoreContext({ index, sets });
  const restored = await context.restorePersistedDrawingsForBuilding('2#', { sourceKey: 'SRC_C' });
  assert.equal(restored, 0);
  assert.equal(Object.keys(sets.get('2#')?.images || {}).length, 0);
});

test('旧版无来源记录命中后补上来源标识，别的项目不会再次捞走', async () => {
  const index = [
    { id: 'l1', name: 'F3.png', size: 1, lastModified: 1, floors: ['F3'], buildingKey: '3#', dataSource: '', savedAt: 10 },
  ];
  const sets = new Map();
  const { context, store } = buildRestoreContext({ index, sets });
  assert.equal(await context.restorePersistedDrawingsForBuilding('3#', { sourceKey: 'SRC_D' }), 1);
  assert.equal(store[0].dataSource, 'SRC_D');
  sets.delete('3#');
  assert.equal(await context.restorePersistedDrawingsForBuilding('3#', { sourceKey: 'SRC_E' }), 0);
});

test('同一层有多张候选图时，最近保存的先绑定（新图不被旧图顶掉）', async () => {
  const index = [
    { id: 'old', name: 'F5.png', size: 1, lastModified: 1, floors: ['F5'], buildingKey: '5#', dataSource: 'SRC_F', savedAt: 100 },
    { id: 'new', name: 'F5_修正.png', size: 2, lastModified: 2, floors: ['F5'], buildingKey: '5#', dataSource: 'SRC_F', savedAt: 200 },
  ];
  const sets = new Map();
  const bound = [];
  const { context } = buildRestoreContext({ index, sets, bound });
  assert.equal(await context.restorePersistedDrawingsForBuilding('5#', { sourceKey: 'SRC_F' }), 2);
  assert.equal(bound[0].name, 'F5_修正.png');
  assert.equal(sets.get('5#').images.F5.name, 'F5_修正.png');
});

test('同一张图两栋共用：rekey 不改写已归属另一栋的记录', async () => {
  const index = [
    { id: 'A', name: 'F1.png', size: 100, lastModified: 1, buildingKey: '1#' },
    { id: 'B', name: 'F1.png', size: 100, lastModified: 1, buildingKey: '2#' },
    { id: 'C', name: 'F1.png', size: 100, lastModified: 1, buildingKey: '' },
  ];
  let written = null;
  const context = vm.createContext({
    withDrawingStoreLock: (task) => task(),
    dsReadIndex: async () => index.map((rec) => ({ ...rec })),
    dsWriteIndex: async (list) => { written = list.map((rec) => ({ ...rec })); return written; },
  });
  vm.runInContext(extractFunction(appScript, 'rekeyPersistedDrawings'), context);
  const changed = await context.rekeyPersistedDrawings(
    [{ name: 'F1.png', size: 100, lastModified: 1 }],
    '2#',
  );
  assert.equal(changed, 1, '只应收编未归属记录');
  const byId = new Map(written.map((rec) => [rec.id, rec.buildingKey]));
  assert.equal(byId.get('A'), '1#', '1# 的记录不能被改成 2#');
  assert.equal(byId.get('B'), '2#');
  assert.equal(byId.get('C'), '2#');
});

test('persistDrawings 给记录写入数据表来源，不同来源同名文件互不覆盖', async () => {
  let store = [];
  const context = vm.createContext({
    dataFileHandle: { __nativeSourceKey: 'SRC_A' },
    dataFileName: 'A.xlsx',
    DRAWING_STORE_LIMIT: 60,
    DRAWING_STORE_MAX_BYTES: 800 * 1024 * 1024,
    withDrawingStoreLock: (task) => task(),
    dsReadIndex: async () => store.map((rec) => ({ ...rec })),
    dsWriteIndex: async (list) => { store = list.map((rec) => ({ ...rec })); return store; },
    dsPutFile: async () => true,
    dsRemoveFiles: async (ids) => {
      const drop = new Set(ids || []);
      store = store.filter((rec) => !drop.has(rec.id));
      return true;
    },
    stableDirName: (key) => 'id_' + Buffer.from(key).toString('hex').slice(0, 24),
    drawingRecordId: (name, size, mtime, buildingKey) => `id_${buildingKey}_${name}_${size}_${mtime}`,
  });
  vm.runInContext(extractFunction(appScript, 'persistDrawings'), context);
  const entry = (name, size, mtime) => [{
    key: '1#',
    meta: {
      floors: ['F1'],
      file: { name, size, lastModified: mtime, type: 'image/png', arrayBuffer: async () => new ArrayBuffer(1) },
    },
  }];
  await context.persistDrawings(entry('F1.png', 100, 1));
  assert.equal(store[0].dataSource, 'SRC_A');
  context.dataFileHandle = { __nativeSourceKey: 'SRC_B' };
  context.dataFileName = 'B.xlsx';
  await context.persistDrawings(entry('F1.png', 200, 2));
  assert.equal(store.length, 2, '不同数据表的同名图纸应各留一条');
  assert.equal(store.map((rec) => rec.dataSource).sort().join(','), 'SRC_A,SRC_B');
});

test('楼层图文件名不被误认成楼栋名（F5_模型 / F5_网络机房）', () => {
  const context = vm.createContext({});
  vm.runInContext([
    extractConstStatement(appScript, 'BUILDING_QUALIFIER_RE'),
    extractConstStatement(appScript, 'BUILDING_MARK_RE'),
    extractConstStatement(appScript, 'IMG_FLOOR_TOKEN'),
    extractConstStatement(appScript, 'IMG_BARE_FLOOR'),
    extractConstStatement(appScript, 'IMG_FLOOR_SPAN'),
    extractConstStatement(appScript, 'GENERIC_BUILDING_NAME_RE'),
    extractFunction(appScript, 'basenameWithoutExtension'),
    extractFunction(appScript, 'stripBuildingQualifier'),
    extractFunction(appScript, 'isGenericBuildingName'),
    extractFunction(appScript, 'inferBuildingNameFromFile'),
  ].join('\n'), context);
  assert.equal(context.inferBuildingNameFromFile('F5_模型.png'), '');
  assert.equal(context.inferBuildingNameFromFile('F5_网络机房.png'), '');
  assert.equal(context.inferBuildingNameFromFile('门诊楼_3F.png'), '门诊楼');
  assert.equal(context.inferBuildingNameFromFile('3号楼_1F.png'), '3#');
});

test('源码锁：换数据表清会话图纸、关联资源优先、关联恢复按最新选择优先', () => {
  assert.ok(appScript.includes('const switchedDataSource=hadPreviousData&&!(incomingSourceKey&&incomingSourceKey===previousSourceKey);'));
  assert.ok(appScript.includes('if(switchedDataSource){\n    cancelTilePipeline();\n    allBuildingImageMetas().forEach(meta=>releaseMeta(meta,{force:true}));'));
  assert.ok(appScript.includes('if(hasBuildingInfo&&!(linkedRestore&&linkedRestore.drawings>0)){'));
  assert.ok(appScript.includes('for(const record of [...linkedDrawingRecords].reverse()){'));
  assert.ok(appScript.includes('keepExisting:fromLinked'));
  assert.ok(appScript.includes('const set=id?imageSetFor(id):null;'), 'activateBuildingImageSet must create and attach an empty building set');
  assert.ok(appScript.includes('async function clearHiresCache(){\n  try{\n    cancelTilePipeline();'), 'clearing local cache must cancel tile pipeline');
  assert.ok(appScript.includes('for(const meta of allBuildingImageMetas())resetHiresMetaState(meta);'), 'clearing local cache must reset every building');
});

(async () => {
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`PASS  ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL  ${name}`);
      console.log(`      ${error && error.message ? error.message : error}`);
    }
  }
  console.log(`${tests.length - failed}/${tests.length} drawing-restore-source checks passed`);
  if (failed) process.exit(1);
})();
