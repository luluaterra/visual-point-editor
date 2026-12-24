// 点位保存后的脏标记回归：保存数据必须让「关闭窗口」不再提示未保存。
// 背景：v1.74 拆分保存数据 / 保存项目时，点位改动同时置脏 projectDirty，
// 而只有保存项目能清它 —— CSV/XLSX 用户保存完数据后关窗口仍被判「有未保存修改」。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');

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

const dirtyFunctions = [
  'markProjectDirty',
  'markProjectSettingsDirty',
  'markCsvDirty',
  'setDirty',
  'markDataSaved',
  'markProjectSaved',
  'markStateSaved',
  'markPointsSaved',
  'hasUnsavedWork',
].map((name) => extractFunction(appScript, name));

// 用最小上下文复刻这组函数的闭包变量，不加载整个页面。
function createHarness() {
  return new Function(`
    let points=[],dirty=false,csvDirty=false,projectDirty=false,projectSettingsDirty=false;
    let lastDataSavedSnapshot='',lastProjectSavedSnapshot='';
    let dataFileKind='csv',projectFileName='';
    const snapshot=()=>JSON.stringify(points.map(p=>({...p})));
    const $=()=>({textContent:''});
    function updateProjectStatus(){}
    ${dirtyFunctions.join('\n')}
    return {
      setDataKind(kind){dataFileKind=kind;},
      setProjectName(name){projectFileName=name;},
      addPoint(id){points.push({id});setDirty(true);},
      rotate(){markProjectSettingsDirty();},
      saveData(written){markDataSaved(written);},
      saveProject(){markProjectSaved();},
      reset(){markStateSaved();},
      undoToSaved(){markPointsSaved();},
      snapshotOf(n){return JSON.stringify(points.slice(0,n).map(p=>({...p})));},
      state(){return{dirty,csvDirty,projectDirty,projectSettingsDirty,unsaved:hasUnsavedWork()};}
    };
  `)();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('空白启动不算有未保存修改', () => {
  const app = createHarness();
  assert.equal(app.state().unsaved, false);
});

test('CSV 来源：加点后保存数据，关闭前不再判未保存', () => {
  const app = createHarness();
  app.addPoint('A1');
  assert.equal(app.state().unsaved, true, '加点后应判未保存');
  app.saveData();
  const state = app.state();
  assert.equal(state.dirty, false);
  assert.equal(state.csvDirty, false);
  assert.equal(state.projectDirty, false);
  assert.equal(state.unsaved, false);
});

test('CSV 来源：保存数据不能清掉旋转 / 亮度这类只有保存项目才写得出的改动', () => {
  const app = createHarness();
  app.addPoint('A1');
  app.rotate();
  app.saveData();
  assert.equal(app.state().projectSettingsDirty, true);
  assert.equal(app.state().unsaved, true, '旋转未写进工程，关闭仍应提示');
  app.saveProject();
  assert.equal(app.state().unsaved, false);
});

test('无表格工程：保存项目后关闭不再判未保存', () => {
  const app = createHarness();
  app.setDataKind('json');
  app.addPoint('A1');
  assert.equal(app.state().unsaved, true);
  app.saveProject();
  assert.equal(app.state().dirty, false);
  assert.equal(app.state().unsaved, false);
});

test('CSV 来源：只保存项目也能安全关闭，但 CSV 仍标记未保存', () => {
  const app = createHarness();
  app.addPoint('A1');
  app.saveProject();
  const state = app.state();
  assert.equal(state.unsaved, false, '点位已在工程文件里，关闭不丢数据');
  assert.equal(state.csvDirty, true, 'CSV 没写回，数据侧仍应显示未保存');
});

test('保存数据跳过了源表里没有的新点位时，仍判未保存', () => {
  const app = createHarness();
  app.addPoint('A1');
  app.addPoint('A2');
  app.saveData(app.snapshotOf(1)); // 只写回源表里存在的 A1
  const state = app.state();
  assert.equal(state.dirty, true);
  assert.equal(state.projectDirty, true);
  assert.equal(state.unsaved, true);
});

test('已绑定工程文件时，保存数据保留项目侧未保存提示，但关闭不误报', () => {
  const app = createHarness();
  app.setProjectName('点位项目.json');
  app.addPoint('A1');
  app.saveData();
  const state = app.state();
  assert.equal(state.projectDirty, true, '工程文件里的点位快照已过期');
  assert.equal(state.unsaved, false, '点位已写回数据源，关闭不会丢数据');
});

test('撤销回到已保存的点位时不再判未保存', () => {
  const app = createHarness();
  app.addPoint('A1');
  app.saveData();
  app.addPoint('A2');
  assert.equal(app.state().unsaved, true);
  app.undoToSaved();
  assert.equal(app.state().unsaved, false);
});

test('重新导入 / 新建工程后所有脏标记归零', () => {
  const app = createHarness();
  app.addPoint('A1');
  app.rotate();
  app.reset();
  const state = app.state();
  assert.deepEqual(
    { dirty: state.dirty, csvDirty: state.csvDirty, projectDirty: state.projectDirty, projectSettingsDirty: state.projectSettingsDirty },
    { dirty: false, csvDirty: false, projectDirty: false, projectSettingsDirty: false }
  );
});

let failed = 0;
for (const item of tests) {
  try {
    item.fn();
    console.log(`ok - ${item.name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok - ${item.name}`);
    console.error(error.message);
  }
}
if (failed) process.exit(1);
console.log(`\n${tests.length}/${tests.length} passed`);
