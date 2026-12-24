const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const launcherPath = path.join(root, 'launcher.js');
const resourceTestRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-resource-store-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = resourceTestRoot;
const html = fs.readFileSync(indexPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));

if (!appScript) throw new Error('Application script not found');
new vm.Script(appScript, { filename: indexPath });

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function toolbarMarkup() {
  const start = html.indexOf('<div class="toolbar">');
  const end = html.indexOf('<div class="layout">', start);
  if (start < 0 || end < 0) throw new Error('Toolbar markup not found');
  return html.slice(start, end);
}

test('toolbar uses the requested action order', () => {
  const markup = toolbarMarkup();
  const markers = [
    'id="importDataBtn"',
    'id="drawingButton"',
    'id="importSpaceBtn"',
    'id="refreshDataBtn"',
    'id="saveDataBtn"',
    'id="newProjectBtn"',
    'id="openProjectBtn"',
    'id="saveProjectBtn"',
  ];
  const positions = markers.map((marker) => markup.indexOf(marker));
  positions.forEach((position, index) => {
    assert.notEqual(position, -1, `Missing toolbar marker ${markers[index]}`);
  });
  for (let i = 1; i < positions.length; i += 1) {
    assert.ok(positions[i] > positions[i - 1], `${markers[i]} is out of order`);
  }
  assert.match(markup, /id="importDataBtn"[^>]*>导入数据<\/button>/);
  assert.match(markup, /id="drawingButton"[^>]*>导入底图<\/button>/);
  assert.match(markup, /id="importSpaceBtn"[^>]*>导入空间数据集<\/button>/);
  assert.match(markup, /id="refreshDataBtn"[^>]*>刷新数据<\/button>/);
  assert.match(markup, /id="saveDataBtn"[^>]*>保存数据<\/button>/);
  assert.match(markup, /id="saveProjectBtn"[^>]*>保存项目<\/button>/);
  assert.match(markup, /id="addMode"[^>]*>加点功能<\/button>/);
  assert.match(markup, /id="searchBtn"[^>]*>🔍 查找<\/button>/);
});

test('save data is the only primary toolbar action', () => {
  const markup = toolbarMarkup();
  const primaryButtons = [...markup.matchAll(/<button\b([^>]*)class="[^"]*\bprimary\b[^"]*"([^>]*)>/g)]
    .map((match) => match[0]);
  assert.equal(primaryButtons.length, 1);
  assert.match(primaryButtons[0], /id="saveDataBtn"/);
  assert.doesNotMatch(markup, /id="saveProjectBtn"[^>]*class="[^"]*\bprimary\b/);
});

test('disabled primary buttons do not show a waiting cursor', () => {
  assert.doesNotMatch(html, /button\.primary:disabled[^}]*cursor:wait/);
  assert.match(html, /button\.primary:disabled[^}]*cursor:not-allowed/);
});

test('large-image mode is removed from the application', () => {
  assert.doesNotMatch(html, /id="bigViewBtn"/);
  assert.doesNotMatch(html, /big-view/);
  assert.doesNotMatch(html, /大图模式/);
});

test('save and save-project use separate functions', () => {
  assert.match(appScript, /async function saveData\(/);
  assert.match(appScript, /async function saveProjectJSON\(/);
  assert.match(appScript, /saveDataBtn\.addEventListener\('click',\(\)=>\{void saveData\(\);\}\);/);
  assert.match(appScript, /saveProjectBtn\.addEventListener\('click',\(\)=>\{void saveProjectJSON\(\);\}\);/);
  assert.match(
    appScript,
    /if\(key==='s'\)\{e\.preventDefault\(\);commitCurrentPointEdits\(\);if\(e\.shiftKey\)void saveData\(\{saveAs:true\}\);else void saveData\(\);\}/,
  );
});

test('data and project statuses are grouped on one row', () => {
  const markup = toolbarMarkup();
  assert.match(markup, /class="toolbar-status-group"[\s\S]*id="dataStatus"[\s\S]*id="projectStatus"[\s\S]*<\/div>/);
  assert.match(html, /#xy-editor \.toolbar-status-group\{[^}]*display:flex/);
});

test('save-as supports only CSV and XLSX source formats', () => {
  assert.match(appScript, /function saveAsFormatForData\(/);
  const context = vm.createContext({});
  vm.runInContext(extractFunction(appScript, 'saveAsFormatForData'), context);
  assert.equal(context.saveAsFormatForData('csv', 'csv'), 'csv');
  assert.equal(context.saveAsFormatForData('xlsx', 'xlsx'), 'xlsx');
  assert.equal(context.saveAsFormatForData('platform', 'xlsx'), 'xlsx');
  assert.equal(context.saveAsFormatForData('platform', 'csv'), 'csv');
  assert.equal(context.saveAsFormatForData('json', 'json'), '');
});

test('platform xlsx save-as reuses the platform writer and switches to the copy', () => {
  assert.doesNotMatch(appScript, /平台表不支持另存为/);
  const saveXlsx = extractFunction(appScript, 'saveXlsxSource');
  assert.match(saveXlsx, /if\(saveAs\)dataFileHandle=target;/);
  assert.match(appScript, /dataFileHandle=await refreshCsvFileHandle\(handle\);/);
  assert.match(appScript, /if\(currentNativeDataToken\(\)&&linkedResourceStateReady\)await bindCurrentDataResources/);
});

test('import audit counts rows, skips and warnings', () => {
  assert.match(appScript, /function buildImportAudit\(/);
  const context = vm.createContext({});
  vm.runInContext(
    extractFunction(appScript, 'importRowHasContent') +
      '\n' +
      extractFunction(appScript, 'buildImportAudit'),
    context,
  );
  const audit = context.buildImportAudit({
    raw: [
      { __row: 2, name: 'A', x: '1', y: '2' },
      { __row: 3, name: '', x: '', y: '' },
      { __row: 4, name: 'B', x: 'bad', y: '2' },
      { __row: 5, name: 'C', x: '3', y: '4' },
    ],
    points: [{ id: 'A' }, { id: 'C' }],
    issues: [{ row: 4, field: 'X坐标', severity: 'error', message: '不是有效数字', action: '已跳过' }],
    warnings: [{ row: 5, field: '楼层', severity: 'warning', message: '未识别' }],
  });
  assert.equal(audit.sourceTotal, 4);
  assert.equal(audit.dataRows, 3);
  assert.equal(audit.imported, 2);
  assert.equal(audit.skipped, 1);
  assert.equal(audit.warnings, 1);
  assert.equal(audit.needsReport, true);
  assert.equal(audit.fatal, false);
});

test('complete import does not require a report', () => {
  const context = vm.createContext({});
  vm.runInContext(
    extractFunction(appScript, 'importRowHasContent') +
      '\n' +
      extractFunction(appScript, 'buildImportAudit'),
    context,
  );
  const audit = context.buildImportAudit({
    raw: [
      { __row: 2, name: 'A', x: '1', y: '2' },
      { __row: 3, name: 'B', x: '3', y: '4' },
    ],
    points: [{ id: 'A' }, { id: 'B' }],
  });
  assert.equal(audit.imported, 2);
  assert.equal(audit.skipped, 0);
  assert.equal(audit.needsReport, false);
  assert.equal(audit.fatal, false);
});

test('zero imported rows is fatal', () => {
  const context = vm.createContext({});
  vm.runInContext(
    extractFunction(appScript, 'importRowHasContent') +
      '\n' +
      extractFunction(appScript, 'buildImportAudit'),
    context,
  );
  const audit = context.buildImportAudit({
    raw: [{ __row: 2, name: '', x: '', y: '' }],
    points: [],
    issues: [{ row: 2, field: '点位编号', severity: 'error', message: '为空', action: '已跳过' }],
  });
  assert.equal(audit.imported, 0);
  assert.equal(audit.fatal, true);
  assert.equal(audit.needsReport, true);
});

test('row-level coordinate errors are collected without dropping valid rows', () => {
  const context = vm.createContext({
    COLUMN_ALIASES: {
      id: ['点位编号'],
      name: ['名称'],
      room: ['房间号'],
      x: ['X坐标'],
      y: ['Y坐标'],
      floor: ['楼层'],
      source: ['坐标来源'],
      note: ['备注'],
      dir: ['方向'],
      building: ['楼栋'],
      pos: ['位置ID'],
      coord: ['数据坐标'],
    },
    colors: ['#000'],
    isPlatformImportHeaders: () => false,
    floorFromPlatformName: () => '1F',
    // 这个用例只验证坐标错误行被收集而好行不丢；楼层归一给最小桩，避免拉进整条楼层词法链。
    resolveFloorInput: (raw) => ({ floor: String(raw ?? '') }),
    parseLooseNumber: (value) => Number(value),
    siteModeEnabled: () => false,
  });
  vm.runInContext(
    extractFunction(appScript, 'importRowHasContent') +
      '\n' +
      extractFunction(appScript, 'parsePlatformCoordinate') +
      '\n' +
      extractFunction(appScript, 'normalizeImported'),
    context,
  );
  const issues = [];
  const warnings = [];
  const raw = [
    { __row: 2, 点位编号: 'P1', 名称: 'A', 楼层: '1F', X坐标: '10', Y坐标: '20', __values: ['P1', 'A', '1F', '', '10', '20'] },
    { __row: 3, 点位编号: 'P2', 名称: 'B', 楼层: '1F', X坐标: 'bad', Y坐标: '20', __values: ['P2', 'B', '1F', '', 'bad', '20'] },
  ];
  raw.headers = ['点位编号', '名称', '楼层', '房间号', 'X坐标', 'Y坐标'];
  const points = context.normalizeImported(raw, {strictStandard: false, collectIssues: true, issues, warnings});
  assert.equal(points.length, 1);
  assert.equal(points[0].id, 'P1');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].row, 3);
  assert.equal(issues[0].field, 'X坐标');
});

test('resource source keys isolate paths and are stable', () => {
  const launcher = require(launcherPath);
  assert.equal(typeof launcher.resourceSourceKey, 'function');
  const a1 = launcher.resourceSourceKey('D:\\项目\\A\\导入表.xlsx');
  const a2 = launcher.resourceSourceKey('d:\\项目\\A\\导入表.xlsx');
  const b = launcher.resourceSourceKey('D:\\项目\\B\\导入表.xlsx');
  assert.equal(a1, a2);
  assert.notEqual(a1, b);
  assert.match(a1, /^[a-f0-9]{64}$/);
});

test('resource link file is written atomically and survives a damaged source read', () => {
  const launcher = require(launcherPath);
  assert.equal(typeof launcher.readResourceLinksFile, 'function');
  assert.equal(typeof launcher.writeResourceLinksFileAtomic, 'function');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-resource-links-'));
  const file = path.join(dir, 'resource-links.json');
  const value = {
    version: 1,
    bindings: {
      demo: { dataPath: 'D:\\项目\\导入表.xlsx', drawings: [] },
    },
  };
  launcher.writeResourceLinksFileAtomic(file, value);
  assert.deepEqual(launcher.readResourceLinksFile(file), value);
  fs.writeFileSync(file, '{bad json', 'utf8');
  assert.deepEqual(launcher.readResourceLinksFile(file), { version: 1, bindings: {} });
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad json');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('native resource records create stable path-bound snapshots', () => {
  const launcher = require(launcherPath);
  assert.equal(typeof launcher.createResourceRecord, 'function');
  const source = path.join(resourceTestRoot, '源图.png');
  fs.mkdirSync(path.dirname(source), {recursive: true});
  fs.writeFileSync(source, Buffer.from([1, 2, 3, 4]));
  const first = launcher.createResourceRecord(source, 'drawing');
  assert.equal(first.path, path.resolve(source));
  assert.equal(first.name, '源图.png');
  assert.match(first.id, /^[a-f0-9]{64}$/);
  assert.ok(fs.existsSync(path.join(resourceTestRoot, first.snapshot)));
  fs.writeFileSync(source, Buffer.from([5, 6, 7, 8]));
  const second = launcher.createResourceRecord(source, 'drawing');
  assert.equal(second.id, first.id);
  assert.notEqual(second.hash, first.hash);
  assert.deepEqual([...fs.readFileSync(path.join(resourceTestRoot, second.snapshot))], [5, 6, 7, 8]);
});

test('data import restores linked resources and native pickers record paths', () => {
  assert.match(appScript, /const linkedRestore=await restoreLinkedResourcesForCurrentData\(\);/);
  assert.match(appScript, /pickLinkedResourceFiles\('drawing'\)/);
  assert.match(appScript, /pickLinkedResourceFiles\('space'\)/);
  const launcherSource = fs.readFileSync(launcherPath, 'utf8');
  assert.match(launcherSource, /path\.join\(ROOT, 'local-data'\)/);
  assert.match(launcherSource, /pathname === '\/api\/resources\/get'/);
  assert.match(launcherSource, /pathname === '\/api\/resources\/content'/);
  const launcher = require(launcherPath);
  const dialogScript = launcher.dialogHostScript();
  assert.match(dialogScript, /open-drawings/);
  assert.match(dialogScript, /open-space/);
});

// v1.74 的真实故障：导入数据表 → 第一次导入底图/空间数据集，必然报「当前数据表没有关联资源」。
// 原因：内容接口按「当前数据表的关联记录」定位文件，而前端要等导入成功后才 bind —— 首次导入时关联还不存在。
// 修法：/api/resources/pick 带上 token，服务端先落关联再让前端读字节。这条测试锁住「先 bind 再读」这个顺序。
test('first-time drawing import binds the picked record before reading its bytes', () => {
  const launcher = require(launcherPath);
  assert.equal(typeof launcher.resourceContentForToken, 'function');
  assert.equal(typeof launcher.updateResourceBindingForToken, 'function');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-first-import-'));
  const dataFile = path.join(dir, '点位数据.csv');
  const drawingFile = path.join(dir, '3F.png');
  fs.writeFileSync(dataFile, '名称,楼层\n点位A,3F\n', 'utf8');
  fs.writeFileSync(drawingFile, Buffer.from([9, 8, 7, 6]));
  const { token } = launcher.registerNativeFile(dataFile);
  const record = launcher.createResourceRecord(drawingFile, 'drawing');
  // 旧行为：没有关联记录就直接读 → 正是用户看到的报错。
  assert.throws(
    () => launcher.resourceContentForToken(token, 'drawing', record.id),
    /当前数据表没有关联资源/,
  );
  // 新行为：pick 里先落关联，再按 id 读字节。
  launcher.updateResourceBindingForToken(token, { drawings: [record] });
  const content = launcher.resourceContentForToken(token, 'drawing', record.id);
  assert.deepEqual([...content.bytes], [9, 8, 7, 6]);
  assert.equal(content.name, '3F.png');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pick endpoint receives the data token and binds before returning records', () => {
  const launcherSource = fs.readFileSync(launcherPath, 'utf8');
  // v1.84 起 pick 带楼栋键：底图/空间数据集要按当前楼栋绑定，不再落到裸 token 上。
  assert.match(launcherSource, /pickNativeResourceRecords\(body\.kind, body\.token, body\.building\)/);
  assert.match(launcherSource, /async function pickNativeResourceRecords\(kind, token, building = ''\)/);
  const pickBody = launcherSource.slice(
    launcherSource.indexOf('async function pickNativeResourceRecords'),
    launcherSource.indexOf('function updateResourceBindingForToken'),
  );
  // v1.84 起空间数据集按楼栋存：pick 只 merge 当前栋这一份，同时保留旧版单份字段。
  assert.match(pickBody, /spaceDatasets: \{\[key\]: records\[0\] \|\| null\}/);
  assert.match(pickBody, /spaceDataset: records\[0\] \|\| null/);
  assert.match(pickBody, /updateResourceBindingForToken\(token, \{drawings:/);
  // 前端必须把 token 和楼栋键送过去，否则服务端只能返回裸记录，读字节仍然会撞「没有关联资源」。
  assert.match(appScript, /body:JSON\.stringify\(\{kind,token,building:currentSpaceBuildingKey\(\)\}\)/);
  assert.match(appScript, /if\(!token\)throw new Error\('请先导入点位数据表/);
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
fs.rmSync(resourceTestRoot, {recursive: true, force: true});

if (failed) {
  console.error(`${failed}/${tests.length} tests failed`);
  process.exitCode = 1;
} else {
  console.log(`${tests.length}/${tests.length} tests passed`);
}