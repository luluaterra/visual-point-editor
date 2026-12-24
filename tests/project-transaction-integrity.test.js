const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const {after, test} = require('node:test');

const root = path.resolve(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-project-integrity-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = path.join(sandbox, 'local-data');
const filename = path.join(root, 'launcher.js');
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(root);
// 保持生产导出接口不变，在隔离模块内调用工程事务的真实实现。
loaded._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.projectAudit = {projectCreate, projectApplyPoints, projectApplyState, projectSnapshot, projectExport, closeProjectDb};', filename);
const project = loaded.exports.projectAudit;
after(() => {
  project.closeProjectDb();
  fs.rmSync(sandbox, {recursive: true, force: true});
});

test('无效坐标拒绝整批替换并保留原有点位', () => {
  const invalidPairs = [
    ['bad', 'bad'], [Infinity, Infinity], [NaN, NaN], ['', ''],
    [' ', ' '], [true, false], [[], []], [{}, {}], [1, null],
  ];
  for (const [x, y] of invalidPairs) {
    project.projectCreate('原工程');
    project.projectApplyPoints({points: [{id: 'original', x: 10, y: 20}]});
    assert.throws(() => project.projectApplyPoints({points: [
      {id: 'valid-first', x: 1, y: 2}, {id: 'invalid', x, y},
    ]}), /坐标|X\/Y/, JSON.stringify({x, y}));
    assert.deepEqual(project.projectSnapshot().points.map(point => [point.id, point.x, point.y]), [['original', 10, 20]]);
  }
});

test('无效增量更新回滚同批已经执行的更新', () => {
  project.projectCreate('原工程');
  project.projectApplyPoints({points: [{id: 'original', x: 10, y: 20}]});
  assert.throws(() => project.projectApplyPoints({updates: [
    {id: 'original', x: 30, y: 40}, {id: 'invalid', x: 'oops', y: 'oops'},
  ]}), /坐标|X\/Y/);
  assert.deepEqual(project.projectSnapshot().points.map(point => [point.id, point.x, point.y]), [['original', 10, 20]]);
});

test('有限数字字符串与空坐标保持兼容', () => {
  project.projectCreate('原工程');
  project.projectApplyPoints({points: [
    {id: 'numeric', x: ' -1.25 ', y: '2e3'}, {id: 'empty', x: null, y: null},
  ]});
  assert.deepEqual(project.projectSnapshot().points.map(point => [point.x, point.y]), [[-1.25, 2000], [null, null]]);
});

test('状态事务失败后的导出与下一次保存保留成功提交的工程名', () => {
  project.projectCreate('原工程');
  assert.throws(() => project.projectApplyState({
    projectName: '失败的新名字', imageFloorMap: [{imageId: 999, floor: 'F1'}],
  }), /FOREIGN KEY/);
  assert.equal(project.projectSnapshot().projectName, '原工程');
  assert.equal(project.projectExport().name, '原工程.xyproj');
  project.projectApplyState({imageFloorMap: []});
  assert.equal(project.projectSnapshot().projectName, '原工程');
  project.projectApplyState({projectName: '成功的新名字', imageFloorMap: []});
  assert.equal(project.projectSnapshot().projectName, '成功的新名字');
});
