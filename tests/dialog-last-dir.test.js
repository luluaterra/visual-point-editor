// 「导入数据 / 导入底图 / 导入空间数据集」三个按钮各记各的上次目录。
// 以前三种用途共用对话框进程的默认目录，用户每次都要从头找一遍。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const launcherPath = path.join(root, 'launcher.js');
const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-dialog-dirs-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = storeRoot;

const launcher = require(launcherPath);
const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

function makeDir(name) {
  const dir = path.join(storeRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('三个导入入口各记各的目录，互不覆盖', () => {
  const dataDir = makeDir('数据表目录');
  const drawingDir = makeDir('底图目录');
  const spaceDir = makeDir('空间数据集目录');
  launcher.rememberDialogDir('open', path.join(dataDir, '点位表.xlsx'));
  launcher.rememberDialogDir('open-drawings', path.join(drawingDir, '3F.png'));
  launcher.rememberDialogDir('open-space', path.join(spaceDir, '空间数据集.json'));
  assert.equal(launcher.lastDialogDir('open'), dataDir);
  assert.equal(launcher.lastDialogDir('open-drawings'), drawingDir);
  assert.equal(launcher.lastDialogDir('open-space'), spaceDir);
  // 再导一次数据表，不能把底图/空间数据集的记录带走。
  launcher.rememberDialogDir('open', path.join(dataDir, '另一张表.csv'));
  assert.equal(launcher.lastDialogDir('open-drawings'), drawingDir);
  assert.equal(launcher.lastDialogDir('open-space'), spaceDir);
});

test('另存为对话框不参与目录记忆', () => {
  assert.equal(launcher.lastDialogDir('save'), '');
  launcher.rememberDialogDir('save', path.join(makeDir('保存目录'), 'x.csv'));
  assert.equal(launcher.lastDialogDir('save'), '');
});

test('目录被删除后不再返回，避免对话框退化成默认位置', () => {
  const dir = makeDir('会被删掉');
  launcher.rememberDialogDir('open-drawings', path.join(dir, '1F.png'));
  assert.equal(launcher.lastDialogDir('open-drawings'), dir);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(launcher.lastDialogDir('open-drawings'), '');
});

test('多选底图取第一张所在目录', () => {
  const dir = makeDir('多选底图');
  launcher.rememberDialogDir('open-drawings', path.join(dir, '2F.png'));
  assert.equal(launcher.lastDialogDir('open-drawings'), dir);
});

test('对话框协议把目录作为第 6 段传给 PowerShell', () => {
  const script = launcher.dialogHostScript();
  assert.match(script, /Split\(\[char\]9, 6\)/);
  assert.match(script, /\$parts\[5\]/);
  assert.match(script, /InitialDirectory/);
  const source = fs.readFileSync(launcherPath, 'utf8');
  assert.match(source, /const dir = initialDir === undefined \? lastDialogDir\(kind\) : String\(initialDir \|\| ''\);/);
  assert.match(source, /\[id, kind, b64\(title\), b64\(suggestedName\), fmt, b64\(dir\)\]/);
  // 选中之后要写回记忆，否则下次还是老目录。
  assert.match(source, /if \(picked\) rememberDialogDir\(kind, picked\);/);
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}
fs.rmSync(storeRoot, { recursive: true, force: true });
if (failed) {
  console.error(`${failed}/${tests.length} tests failed`);
  process.exitCode = 1;
} else {
  console.log(`${tests.length}/${tests.length} tests passed`);
}
