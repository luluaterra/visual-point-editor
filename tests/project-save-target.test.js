// JSON 工程备用打开入口没有文件句柄，首存时不能拿源文件指纹校验新目标。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const indexPath = path.resolve(__dirname, '..', 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const appScript = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  let start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  if (source.slice(start - 6, start) === 'async ') start -= 6;
  // 保存函数使用解构参数，先越过参数括号，再找函数体。
  let cursor = source.indexOf('(', start);
  let parentheses = 0;
  do {
    if (source[cursor] === '(') parentheses += 1;
    if (source[cursor] === ')') parentheses -= 1;
    cursor += 1;
  } while (parentheses && cursor < source.length);
  const bodyStart = source.indexOf('{', cursor);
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

const functions = [
  'saveProjectJSON',
  'writeProjectBlob',
  'setProjectTarget',
  'projectJsonName',
  'markProjectSaved',
  'hasUnsavedWork',
].map((name) => extractFunction(appScript, name)).join('\n');

function memoryHandle(name, initialContent = '', failure = '') {
  let bytes = Buffer.from(initialContent);
  let lastModified = 100;
  const stats = { opens: 0, writes: 0, closes: 0, aborts: 0 };
  return {
    name,
    stats,
    bytes: () => Buffer.from(bytes),
    replace(content) {
      bytes = Buffer.from(content);
      lastModified += 1;
    },
    async getFile() {
      return { size: bytes.length, lastModified };
    },
    async createWritable() {
      stats.opens += 1;
      let pending;
      return {
        async write(blob) {
          stats.writes += 1;
          assert.ok(blob instanceof Blob, '生产保存函数应写入真实 Blob');
          pending = Buffer.from(await blob.arrayBuffer());
          if (failure === 'write') throw new Error('磁盘写入失败');
        },
        async close() {
          stats.closes += 1;
          if (failure === 'close') throw new Error('磁盘关闭失败');
          bytes = pending;
          lastModified += 1;
        },
        async abort() {
          stats.aborts += 1;
        },
      };
    },
  };
}

function createHarness({ handle = null, signature = { size: 4321, lastModified: 10 }, pick } = {}) {
  const data = {
    format: 'xy-editor-project',
    points: [{ id: '2115352849034973192', name: '设备一', x: 12.25, y: 80.5 }],
    images: [{ data: 'data:image/png;base64,YWJj' }],
  };
  const context = vm.createContext({ Blob, data, initialHandle: handle, initialSignature: signature, pick });
  const app = vm.runInContext(`
    let points=data.points.map(p=>({...p}));
    let dirty=true,csvDirty=false,projectDirty=true,projectSettingsDirty=true;
    let lastDataSavedSnapshot='',lastProjectSavedSnapshot='';
    let projectFileHandle=initialHandle,projectSignature=initialSignature,projectFileName='源工程.json';
    let savingProject=false,savingData=false,openingProject=false,currentBuildingId='';
    let pickerCalls=0;
    const messages=[];
    const saveProjectBtn={},saveDataBtn={},saveDataAsBtn={},newProjectBtn={};
    const snapshot=()=>JSON.stringify(points.map(p=>({...p})));
    const $=()=>({textContent:''});
    function updateProjectStatus(){}
    function say(message,type){messages.push({message,type});}
    function flushCurrentPointEdits(){}
    async function buildProjectJSON(){return {...data,points:points.map(p=>({...p}))};}
    async function detectNativeFileBridge(){return false;}
    const window={async showSaveFilePicker(){pickerCalls+=1;return await pick();}};
    function downloadBlob(){throw new Error('测试应通过文件句柄保存');}
    ${functions}
    ({
      save:saveProjectJSON,
      edit(x){points[0].x=x;dirty=true;projectDirty=true;},
      state(){return {projectFileHandle,projectSignature,projectFileName,dirty,projectDirty,
        projectSettingsDirty,savingProject,pickerCalls,unsaved:hasUnsavedWork(),messages};}
    });
  `, context, { filename: indexPath });
  return { app, data };
}

function assertSavedBytes(handle, data) {
  assert.deepEqual(handle.bytes(), Buffer.from(JSON.stringify(data)), '必须完整写出 JSON 的 UTF-8 字节');
}

function assertSaved(app) {
  const state = app.state();
  assert.equal(state.messages.at(-1).type, 'success', state.messages.at(-1).message);
  assert.equal(state.unsaved, false);
  assert.equal(state.dirty, false);
  assert.equal(state.projectDirty, false);
  assert.equal(state.projectSettingsDirty, false);
  assert.equal(state.savingProject, false);
}

function assertUnsaved(app) {
  const state = app.state();
  assert.equal(state.unsaved, true);
  assert.equal(state.dirty, true);
  assert.equal(state.projectDirty, true);
  assert.equal(state.projectSettingsDirty, true);
  assert.equal(state.savingProject, false);
  assert.equal(state.messages.some((message) => message.type === 'success'), false);
}

const tests = [];
function test(name, run) {
  tests.push({ name, run });
}

test('无句柄打开工程后，首次保存到新文件并绑定目标', async () => {
  const target = memoryHandle('新工程.json');
  const { app, data } = createHarness({ pick: async () => target });
  await app.save();
  assertSaved(app);
  assertSavedBytes(target, data);
  assert.equal(app.state().projectFileHandle, target);
  assert.equal(app.state().pickerCalls, 1);
  assert.equal(app.state().projectSignature.size, target.bytes().length);
});

test('首次保存后再次保存复用已绑定句柄，写出新点位', async () => {
  const target = memoryHandle('新工程.json');
  const { app, data } = createHarness({ pick: async () => target });
  await app.save();
  assertSaved(app);
  app.edit(56.75);
  await app.save();
  assertSavedBytes(target, { ...data, points: [{ ...data.points[0], x: 56.75 }] });
  assertSaved(app);
  assert.equal(target.stats.closes, 2);
  assert.equal(app.state().pickerCalls, 1);
});

for (const extension of ['xyp', 'xyproj']) {
  test(`已绑定旧 .${extension} 工程时首次 JSON 保存使用新目标`, async () => {
    const source = memoryHandle(`源工程.${extension}`, '旧格式内容');
    const target = memoryHandle('新工程.json');
    const { app, data } = createHarness({ handle: source, signature: await source.getFile(), pick: async () => target });
    await app.save();
    assertSaved(app);
    assertSavedBytes(target, data);
    assert.equal(app.state().projectFileHandle, target);
    assert.equal(source.bytes().toString(), '旧格式内容');
    assert.equal(source.stats.opens, 0);
    assert.equal(app.state().pickerCalls, 1);
  });
}

test('已绑定目标遭外部修改时拒绝覆盖并保留未保存状态', async () => {
  const target = memoryHandle('源工程.json', '原工程');
  const signature = await target.getFile();
  target.replace('外部更新');
  const before = target.bytes();
  const { app } = createHarness({ handle: target, signature, pick: async () => assert.fail('不应重新选文件') });
  await app.save();
  assert.deepEqual(target.bytes(), before);
  assert.equal(target.stats.opens, 0);
  assertUnsaved(app);
  assert.equal(app.state().projectFileHandle, target);
  assert.match(app.state().messages.at(-1).message, /已被外部修改或替换/);
});

test('取消另存为保留原绑定、原文件内容和未保存状态', async () => {
  const source = memoryHandle('源工程.json', '原工程');
  const signature = await source.getFile();
  const { app } = createHarness({
    handle: source,
    signature,
    pick: async () => { throw Object.assign(new Error('取消'), { name: 'AbortError' }); },
  });
  await app.save({ saveAs: true });
  assert.equal(app.state().projectFileHandle, source);
  assert.equal(app.state().projectFileName, '源工程.json');
  assert.equal(source.bytes().toString(), '原工程');
  assert.equal(source.stats.opens, 0);
  assert.equal(app.state().projectSignature, signature);
  assertUnsaved(app);
  assert.equal(app.state().messages.at(-1).message, '已取消保存');
});

for (const failure of ['write', 'close']) {
  test(`新目标 ${failure} 失败时保留旧绑定和未保存状态`, async () => {
    const source = memoryHandle('源工程.json', '原工程');
    const signature = await source.getFile();
    const target = memoryHandle('新工程.json', '', failure);
    const { app } = createHarness({ handle: source, signature, pick: async () => target });
    await app.save({ saveAs: true });
    assert.equal(target.stats.writes, 1, '应先到达真实写入路径');
    assert.equal(target.bytes().length, 0);
    assert.equal(target.stats.aborts, 1);
    assert.equal(app.state().projectFileHandle, source);
    assert.equal(app.state().projectFileName, '源工程.json');
    assert.equal(app.state().projectSignature, signature);
    assert.equal(source.bytes().toString(), '原工程');
    assertUnsaved(app);
    assert.match(app.state().messages.at(-1).message, /项目保存失败：磁盘/);
  });
}

test('另存为可写入新选目标并更新绑定', async () => {
  const source = memoryHandle('源工程.json', '原工程');
  const target = memoryHandle('副本.json', '对话框已确认覆盖的内容');
  const { app, data } = createHarness({ handle: source, signature: await source.getFile(), pick: async () => target });
  await app.save({ saveAs: true });
  assertSavedBytes(target, data);
  assert.equal(source.bytes().toString(), '原工程');
  assert.equal(app.state().projectFileHandle, target);
  assertSaved(app);
});

(async () => {
  let failed = 0;
  for (const item of tests) {
    try {
      await item.run();
      console.log(`ok - ${item.name}`);
    } catch (error) {
      failed += 1;
      console.error(`not ok - ${item.name}`);
      console.error(error.stack);
    }
  }
  if (failed) process.exitCode = 1;
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
})();
