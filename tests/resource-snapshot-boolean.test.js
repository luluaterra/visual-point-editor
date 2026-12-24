// 资源关联回归：snapshot 字段必须是相对路径字符串，不能被「是否存在」的布尔值覆盖。
// 触发过的线上错误：空间数据集导入失败：The "path" argument must be of type string. Received type boolean (true)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-resource-bool-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = localRoot;
const launcher = require(path.join(root, 'launcher.js'));

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}

check('布尔 snapshot 不会传给 path.join（不再崩 path argument boolean）', () => {
  const result = launcher.resourceRecordAvailable({ snapshot: true, path: '' });
  assert.equal(result.snapshotAvailable, false);
  assert.equal(result.available, false);
});

check('落盘前把布尔 snapshot 按 id 找回真实快照相对路径', () => {
  const id = 'a'.repeat(64);
  const spaceDir = path.join(localRoot, 'space-datasets');
  fs.mkdirSync(spaceDir, { recursive: true });
  fs.writeFileSync(path.join(spaceDir, id + '.json'), '{}');
  const normalized = launcher.normalizeStoredResource(
    { id, snapshot: true, original: true, snapshotAvailable: true, available: true, path: 'C:\\源.json' },
    'space',
  );
  assert.equal(normalized.snapshot, 'space-datasets/' + id + '.json');
  assert.equal('original' in normalized, false);
  assert.equal('snapshotAvailable' in normalized, false);
  assert.equal('available' in normalized, false);
});

check('合法字符串 snapshot 原样保留，视图字段不落盘', () => {
  const id = 'b'.repeat(64);
  const keep = launcher.normalizeStoredResource(
    { id, snapshot: 'space-datasets/' + id + '.json', original: true, available: true },
    'space',
  );
  assert.equal(keep.snapshot, 'space-datasets/' + id + '.json');
  assert.equal('original' in keep, false);
  assert.equal('available' in keep, false);
});

check('快照存在时 snapshotAvailable 为 true', () => {
  const id = 'c'.repeat(64);
  const spaceDir = path.join(localRoot, 'space-datasets');
  fs.mkdirSync(spaceDir, { recursive: true });
  fs.writeFileSync(path.join(spaceDir, id + '.json'), '{}');
  const result = launcher.resourceRecordAvailable({ snapshot: 'space-datasets/' + id + '.json' });
  assert.equal(result.snapshotAvailable, true);
  assert.equal(result.available, true);
});

check('resourceBindingView 返回 snapshot 字符串与 snapshotAvailable 布尔，两者不互相覆盖', () => {
  const id = 'd'.repeat(64);
  const spaceDir = path.join(localRoot, 'space-datasets');
  fs.mkdirSync(spaceDir, { recursive: true });
  fs.writeFileSync(path.join(spaceDir, id + '.json'), '{}');
  const view = launcher.resourceBindingView({
    drawings: [],
    spaceDataset: { id, snapshot: 'space-datasets/' + id + '.json', name: '空间.json' },
  });
  assert.equal(view.spaceDataset.snapshot, 'space-datasets/' + id + '.json');
  assert.equal(view.spaceDataset.snapshotAvailable, true);
});

fs.rmSync(localRoot, { recursive: true, force: true });
if (failed) {
  console.error(`${failed}/5 tests failed`);
  process.exitCode = 1;
} else {
  console.log('5/5 tests passed');
}
