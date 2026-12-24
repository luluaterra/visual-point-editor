const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {after, test} = require('node:test');

// 本地索引（图纸库 index.json / 资源关联 resource-links.json）读失败时不能当成空表再合并写回：
// 那会把其他窗口、其他数据表的记录静默清掉（T-49）。
const root = path.resolve(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-store-integrity-'));
const localData = path.join(sandbox, 'local-data');
process.env.XY_EDITOR_LOCAL_DATA_DIR = localData;
process.env.LOCALAPPDATA = path.join(sandbox, 'appdata');
const filename = path.join(root, 'launcher.js');
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(root);
loaded._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.storeTest = {updateDrawingsIndex,readDrawingsIndex,ensureDrawingsDir,DRAWINGS_INDEX,DRAWINGS_DIR,clearDrawingsStore,migrateLegacyDrawingsOnce,LEGACY_DRAWINGS_DIR,resetLegacyMigrationForTest:()=>{legacyDrawingsMigrated=false;}};', filename);
const launcher = loaded.exports;
const t = launcher.storeTest;
after(() => fs.rmSync(sandbox, {recursive: true, force: true}));

test('图纸索引带 BOM 时仍能读出，合并写入不丢记录', () => {
  t.ensureDrawingsDir();
  fs.writeFileSync(t.DRAWINGS_INDEX, '\uFEFF' + JSON.stringify([{id: 'a'}, {id: 'b'}]), 'utf8');
  assert.deepEqual(t.readDrawingsIndex().map(r => r.id), ['a', 'b']);
  const merged = t.updateDrawingsIndex([], [{id: 'c'}]);
  assert.deepEqual(merged.map(r => r.id).sort(), ['a', 'b', 'c']);
});

test('图纸索引损坏时合并写入中止，原文件保持不变', () => {
  t.ensureDrawingsDir();
  fs.writeFileSync(t.DRAWINGS_INDEX, '[{"id":"a"},', 'utf8');
  assert.throws(() => t.updateDrawingsIndex([], [{id: 'c'}]), /图纸库索引/);
  assert.equal(fs.readFileSync(t.DRAWINGS_INDEX, 'utf8'), '[{"id":"a"},');
  fs.rmSync(t.DRAWINGS_INDEX, {force: true});
});

test('资源关联文件带 BOM 时绑定新表不丢其他表的绑定', () => {
  fs.mkdirSync(localData, {recursive: true});
  const linksFile = path.join(localData, 'resource-links.json');
  fs.writeFileSync(linksFile, '\uFEFF' + JSON.stringify({version: 1, bindings: {OTHER: {dataPath: 'x', drawings: []}}}), 'utf8');
  const dataFile = path.join(sandbox, 'data.csv');
  fs.writeFileSync(dataFile, 'a,b\n1,2\n', 'utf8');
  const {token} = launcher.registerNativeFile(dataFile);
  launcher.updateResourceBindingForToken(token, {drawings: []});
  const keys = Object.keys(launcher.readResourceLinksFile(linksFile).bindings);
  assert.ok(keys.includes('OTHER'), '其他数据表的绑定被清掉了：' + keys.join(','));
  assert.equal(keys.length, 2);
});

test('资源关联文件损坏时写入中止，不覆盖原文件', () => {
  const linksFile = path.join(localData, 'resource-links.json');
  fs.writeFileSync(linksFile, '{bad json', 'utf8');
  const dataFile = path.join(sandbox, 'data2.csv');
  fs.writeFileSync(dataFile, 'a,b\n1,2\n', 'utf8');
  const {token} = launcher.registerNativeFile(dataFile);
  assert.throws(() => launcher.updateResourceBindingForToken(token, {drawings: []}), /资源关联记录/);
  assert.equal(fs.readFileSync(linksFile, 'utf8'), '{bad json');
  // 只读视图仍按空处理，不影响页面打开
  assert.deepEqual(launcher.readResourceLinksFile(linksFile), {version: 1, bindings: {}});
  fs.rmSync(linksFile, {force: true});
});

test('清空图纸库后重启不会把旧版图纸库再迁移回来', () => {
  fs.mkdirSync(t.LEGACY_DRAWINGS_DIR, {recursive: true});
  fs.writeFileSync(path.join(t.LEGACY_DRAWINGS_DIR, 'index.json'), JSON.stringify([{id: 'old'}]), 'utf8');
  fs.rmSync(t.DRAWINGS_DIR, {recursive: true, force: true});
  t.resetLegacyMigrationForTest();
  assert.deepEqual(t.readDrawingsIndex().map(r => r.id), ['old']);
  t.clearDrawingsStore();
  assert.deepEqual(t.readDrawingsIndex(), []);
  t.resetLegacyMigrationForTest();   // 模拟重启
  assert.deepEqual(t.readDrawingsIndex(), []);
});
