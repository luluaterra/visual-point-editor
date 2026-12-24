// 服务端资源记录按楼栋隔离：同一张图在 1#/2# 各存一条记录、各一份快照，互不覆盖。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-resource-building-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = localRoot;
const launcher = require(path.join(root, 'launcher.js'));

const dataFile = path.join(localRoot, '导入表.csv');
fs.writeFileSync(dataFile, '点位编号,名称\nP1,A\n', 'utf8');
const token = launcher.registerNativeFile(dataFile, { allowCreate: true }).token;

const imageFile = path.join(localRoot, 'F1.png');
fs.writeFileSync(imageFile, Buffer.from('fake-png-bytes-for-isolation', 'utf8'));

const rec1 = launcher.createResourceRecord(imageFile, 'drawing', '1#');
const rec2 = launcher.createResourceRecord(imageFile, 'drawing', '2#');
const rec1b = launcher.createResourceRecord(imageFile, 'drawing', '1#');

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(`     ${error && error.message ? error.message : error}`);
  }
}

check('same file in different buildings gets different ids and snapshots', () => {
  assert.notEqual(rec1.id, rec2.id);
  assert.notEqual(rec1.snapshot, rec2.snapshot);
  assert.equal(rec1.building, '1#');
  assert.equal(rec2.building, '2#');
});

check('same file in the same building is stable', () => {
  assert.equal(rec1.id, rec1b.id);
  assert.equal(rec1.snapshot, rec1b.snapshot);
});

check('binding keeps one record per building instead of overwriting', () => {
  launcher.updateResourceBindingForToken(token, { drawings: [rec1, rec2] });
  const binding = launcher.readResourceLinksFile(path.join(localRoot, 'resource-links.json')).bindings[launcher.resourceSourceKey(dataFile)];
  assert.ok(binding, 'binding should exist');
  assert.equal(binding.drawings.length, 2);
  assert.deepEqual(binding.drawings.map((item) => item.building).sort(), ['1#', '2#']);
  assert.deepEqual(binding.drawings.map((item) => item.id).sort(), [rec1.id, rec2.id].sort());
});

check('content reads the record by its building-scoped id', () => {
  const content1 = launcher.resourceContentForToken(token, 'drawing', rec1.id);
  const content2 = launcher.resourceContentForToken(token, 'drawing', rec2.id);
  assert.equal(content1.bytes.toString('utf8'), 'fake-png-bytes-for-isolation');
  assert.equal(content2.bytes.toString('utf8'), 'fake-png-bytes-for-isolation');
  assert.notEqual(content1.source, undefined);
});

try {
  fs.rmSync(localRoot, { recursive: true, force: true });
} catch (_) {}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
} else {
  console.log('\nall resource building isolation checks passed');
}
