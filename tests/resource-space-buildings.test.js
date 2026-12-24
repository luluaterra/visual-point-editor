// 空间数据集按楼栋隔离的服务端回归：一份表里多栋楼，各有各的 spaceDatasets 记录。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-space-buildings-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = localRoot;
const launcher = require(path.join(root, 'launcher.js'));

const dataFile = path.join(localRoot, '导入表.csv');
fs.writeFileSync(dataFile, '点位编号,名称\nP1,A\n', 'utf8');
const token = launcher.registerNativeFile(dataFile, { allowCreate: true }).token;

const space1 = path.join(localRoot, '空间数据集-1#.json');
const space34 = path.join(localRoot, '空间数据集-3#4#.json');
fs.writeFileSync(space1, JSON.stringify({ building: '1#', floors: [{ floorId: '1F', spaces: [] }] }), 'utf8');
fs.writeFileSync(space34, JSON.stringify({ building: '3#4#', floors: [{ floorId: '1F', spaces: [] }, { floorId: '2F', spaces: [] }] }), 'utf8');
const rec1 = launcher.createResourceRecord(space1, 'space', '1#');
const rec34 = launcher.createResourceRecord(space34, 'space', '3#4#');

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

check('资源记录带 building 字段', () => {
  assert.equal(rec1.building, '1#');
  assert.equal(rec34.building, '3#4#');
});

check('bind replace 保存多栋空间数据集与各自对齐量', () => {
  const view = launcher.updateResourceBindingForToken(token, {
    spaceDatasets: { '1#': rec1, '3#4#': rec34 },
    spaceDatasetsMode: 'replace',
    spaceAlignByBuilding: { '1#': { '1F': { dx: 1, dy: 2 } }, '3#4#': { '1F': { dx: 3, dy: 4 } } },
    spaceDataset: rec1,
    spaceAlignByFloor: { '1F': { dx: 1, dy: 2 } },
  });
  assert.equal(view.spaceDatasets['1#'].id, rec1.id);
  assert.equal(view.spaceDatasets['3#4#'].id, rec34.id);
  assert.deepEqual(view.spaceAlignByBuilding['3#4#']['1F'], { dx: 3, dy: 4 });
  assert.equal(view.spaceDataset.id, rec1.id);
  // 视图字段不能覆盖 snapshot 路径
  assert.equal(view.spaceDatasets['1#'].snapshot, rec1.snapshot);
});

check('content 接口能按 id 读取任意一栋的空间数据集', () => {
  const item1 = launcher.resourceContentForToken(token, 'space', rec1.id);
  const item34 = launcher.resourceContentForToken(token, 'space', rec34.id);
  assert.equal(JSON.parse(item1.bytes.toString('utf8')).building, '1#');
  assert.equal(JSON.parse(item34.bytes.toString('utf8')).building, '3#4#');
});

check('pick 式 merge 只加当前栋，不覆盖其他栋', () => {
  const rec1b = launcher.createResourceRecord(space1, 'space', '1#');
  const view = launcher.updateResourceBindingForToken(token, {
    spaceDatasets: { '1#': rec1b },
    spaceDataset: rec1b,
  });
  assert.equal(view.spaceDatasets['1#'].id, rec1b.id);
  assert.equal(view.spaceDatasets['3#4#'].id, rec34.id, '其他栋不能被 merge 掉');
});

check('replace 可以删除指定栋，其他栋保留', () => {
  const view = launcher.updateResourceBindingForToken(token, {
    spaceDatasets: { '1#': rec1 },
    spaceDatasetsMode: 'replace',
  });
  assert.equal(view.spaceDatasets['1#'].id, rec1.id);
  assert.equal(view.spaceDatasets['3#4#'], undefined);
});

fs.rmSync(localRoot, { recursive: true, force: true });
if (failed) {
  console.error(`${failed}/5 tests failed`);
  process.exitCode = 1;
} else {
  console.log('5/5 tests passed');
}
