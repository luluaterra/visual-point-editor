const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {spawn} = require('node:child_process');
const {after, test} = require('node:test');

const root = path.resolve(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-drawing-index-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = path.join(sandbox, 'local-data');
process.env.LOCALAPPDATA = path.join(sandbox, 'appdata');
const filename = path.join(root, 'launcher.js');
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(root);
loaded._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.drawingIndexTest = {mergeDrawingsIndex,updateDrawingsIndex,readDrawingsIndex,ensureDrawingsDir,drawingFilePath,removeUnreferencedDrawingFiles};', filename);
const {mergeDrawingsIndex,updateDrawingsIndex,readDrawingsIndex,ensureDrawingsDir,drawingFilePath,removeUnreferencedDrawingFiles} = loaded.exports.drawingIndexTest;
after(() => fs.rmSync(sandbox, {recursive: true, force: true}));

test('跨窗口合并保留独立新增，并删除未并发修改的旧记录', () => {
  const base = [{id: 'old', name: 'old.png', savedAt: 1}];
  const current = [...base, {id: 'window-a', name: 'a.png', savedAt: 2}];
  const next = [{id: 'window-b', name: 'b.png', savedAt: 3}];
  assert.deepEqual(mergeDrawingsIndex(base, next, current), [
    {id: 'window-a', name: 'a.png', savedAt: 2},
    {id: 'window-b', name: 'b.png', savedAt: 3},
  ]);
});

test('过期窗口删除旧记录时保留另一窗口刚更新的同一记录', () => {
  const base = [{id: 'shared', name: 'old.png', savedAt: 1}];
  const current = [{id: 'shared', name: 'updated.png', savedAt: 2}];
  assert.deepEqual(mergeDrawingsIndex(base, [], current), current);
});

test('过期窗口更新同一记录时保留当前窗口的并发更新', () => {
  const base = [{id: 'shared', name: 'old.png', savedAt: 1}];
  const next = [{id: 'shared', name: 'window-b.png', savedAt: 3}];
  const current = [{id: 'shared', name: 'window-a.png', savedAt: 2}];
  assert.deepEqual(mergeDrawingsIndex(base, next, current), current);
});

test('两个服务进程用同一旧索引并发新增时两条记录都保留', async () => {
  const initial = [{id: 'initial', name: 'initial.png'}];
  updateDrawingsIndex([], initial);
  const workerSource = `
    const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
    const filename=${JSON.stringify(filename)},loaded=new Module(filename,module);
    loaded.filename=filename;loaded.paths=Module._nodeModulePaths(path.dirname(filename));
    loaded._compile(fs.readFileSync(filename,'utf8')+'\\nmodule.exports.updateDrawingsIndex=updateDrawingsIndex;',filename);
    loaded.exports.updateDrawingsIndex(${JSON.stringify(initial)},[...${JSON.stringify(initial)},JSON.parse(process.argv[1])]);
  `;
  const records = [{id: 'window-a', name: 'a.png'}, {id: 'window-b', name: 'b.png'}];
  await Promise.all(records.map(record => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', workerSource, JSON.stringify(record)], {
      env: {...process.env, XY_EDITOR_LOCAL_DATA_DIR: path.join(sandbox, 'local-data'), LOCALAPPDATA: path.join(sandbox, 'appdata')},
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(stderr || `worker exited ${code}`)));
  })));
  assert.deepEqual(readDrawingsIndex().map(record => record.id).sort(), ['initial', 'window-a', 'window-b']);
});

test('删除清理前若另一个窗口重新登记同一图片，保留被索引引用的文件', () => {
  const record = {id: 'same-image', name: 'same.png', size: 4, savedAt: 1};
  updateDrawingsIndex([], [record]);
  ensureDrawingsDir();
  fs.writeFileSync(drawingFilePath(record.id), 'image');
  updateDrawingsIndex([record], []);
  updateDrawingsIndex([], [record]);
  removeUnreferencedDrawingFiles([record.id]);
  assert.equal(fs.readFileSync(drawingFilePath(record.id), 'utf8'), 'image');
});
