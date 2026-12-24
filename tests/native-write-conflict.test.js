const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {after, test} = require('node:test');

const root = path.resolve(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-native-conflict-'));
process.env.XY_EDITOR_LOCAL_DATA_DIR = path.join(sandbox, 'local-data');
const launcher = require(path.join(root, 'launcher.js'));
after(() => fs.rmSync(sandbox, {recursive: true, force: true}));

function createFile(name, contents = 'original') {
  const filename = path.join(sandbox, name);
  fs.writeFileSync(filename, contents);
  return filename;
}

function injectAfterTempWrite(filename, action, operation) {
  const originalWrite = fs.writeFileSync;
  let injected = false;
  fs.writeFileSync = function (target, ...args) {
    const result = originalWrite.call(this, target, ...args);
    if (!injected && String(target).includes('.' + path.basename(filename) + '.xyeditor-')) {
      injected = true;
      action(originalWrite);
    }
    return result;
  };
  try { return operation(); }
  finally { fs.writeFileSync = originalWrite; }
}

test('临时文件写完后发生的外部修改保留原文件并报冲突', () => {
  const filename = createFile('external.csv');
  const token = launcher.registerNativeFile(filename).token;
  injectAfterTempWrite(filename, write => write(filename, 'external-change'), () => {
    assert.throws(() => launcher.writeNativeFileBytes(token, Buffer.from('editor-change')), /修改|冲突/);
  });
  assert.equal(fs.readFileSync(filename, 'utf8'), 'external-change');
  const retry = launcher.registerNativeFile(filename).token;
  launcher.writeNativeFileBytes(retry, Buffer.from('after-conflict'));
  assert.equal(fs.readFileSync(filename, 'utf8'), 'after-conflict');
});

test('另存为目标从不存在变成已创建时拒绝覆盖，包括空文件', () => {
  for (const contents of ['', 'external-created']) {
    const filename = path.join(sandbox, 'new-' + contents.length + '.csv');
    const token = launcher.registerNativeFile(filename, {allowCreate: true}).token;
    injectAfterTempWrite(filename, write => write(filename, contents), () => {
      assert.throws(() => launcher.writeNativeFileBytes(token, Buffer.from('editor-change')), /修改|冲突|创建/);
    });
    assert.equal(fs.readFileSync(filename, 'utf8'), contents);
  }
});

test('原子替换及直写后备失败时释放写锁', () => {
  const filename = createFile('failure.csv');
  const token = launcher.registerNativeFile(filename).token;
  const originalRename = fs.renameSync;
  fs.renameSync = () => { const error = new Error('injected failure'); error.code = 'EIO'; throw error; };
  try { assert.throws(() => launcher.writeNativeFileBytes(token, Buffer.from('failed')), /写入失败/); }
  finally { fs.renameSync = originalRename; }
  launcher.writeNativeFileBytes(token, Buffer.from('retry'));
  assert.equal(fs.readFileSync(filename, 'utf8'), 'retry');
});

test('原子替换持续失败时不截断源文件并保留完整临时内容', () => {
  const filename = createFile('atomic-required.csv');
  const token = launcher.registerNativeFile(filename).token;
  const originalRename = fs.renameSync;
  const originalWrite = fs.writeFileSync;
  let sourceWriteAttempts = 0;
  fs.renameSync = () => { const error = new Error('destination busy'); error.code = 'EBUSY'; throw error; };
  fs.writeFileSync = function (target, ...args) {
    if (String(target) === filename) { sourceWriteAttempts += 1; const error = new Error('injected partial write'); error.code = 'EIO'; throw error; }
    return originalWrite.call(this, target, ...args);
  };
  try {
    assert.throws(() => launcher.writeNativeFileBytes(token, Buffer.from('complete-new-content')), /原子|占用|临时/);
  } finally { fs.renameSync = originalRename; fs.writeFileSync = originalWrite; }
  assert.equal(fs.readFileSync(filename, 'utf8'), 'original');
  assert.equal(sourceWriteAttempts, 0, 'must never open the source for direct/truncating write');
  const pending = fs.readdirSync(sandbox).filter(name => name.startsWith('.atomic-required.csv.xyeditor-') && name.endsWith('.tmp'));
  assert.equal(pending.length, 1);
  assert.equal(fs.readFileSync(path.join(sandbox, pending[0]), 'utf8'), 'complete-new-content');
});

test('双进程保存同一旧版本只允许一个成功，独立 local-data 仍互斥', async () => {
  const filename = createFile('concurrent.csv');
  const workerSource =
    'const fs=require("node:fs"),path=require("node:path");' +
    'process.env.XY_EDITOR_LOCAL_DATA_DIR=process.argv[3];' +
    'const launcher=require(process.argv[1]);' +
    'const token=launcher.registerNativeFile(process.argv[2]).token;' +
    'process.send({ready:true});process.on("message",()=>{' +
    'try{launcher.writeNativeFileBytes(token,Buffer.alloc(4*1024*1024,process.argv[4]));process.send({ok:true});}' +
    'catch(error){process.send({ok:false,error:error.message});}process.disconnect();});';
  const workers = ['A', 'B'].map(id => {
    const child = spawn(process.execPath, ['-e', workerSource, path.join(root, 'launcher.js'), filename, path.join(sandbox, 'worker-' + id), id], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
    });
    let readyResolve;
    const ready = new Promise(resolve => { readyResolve = resolve; });
    let result;
    child.on('message', message => { if (message.ready) readyResolve(); else result = message; });
    const done = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => code === 0 && result ? resolve(result) : reject(new Error('worker exit ' + code)));
    });
    return {child, ready, done};
  });
  try {
    await Promise.all(workers.map(worker => worker.ready));
    for (const worker of workers) worker.child.send('save');
    const results = await Promise.all(workers.map(worker => worker.done));
    assert.equal(results.filter(result => result.ok).length, 1, JSON.stringify(results));
    assert.match(results.find(result => !result.ok).error, /修改|冲突|其他窗口|正在/);
    const finalBytes = fs.readFileSync(filename);
    assert.equal(finalBytes.length, 4 * 1024 * 1024);
    assert.ok(finalBytes.every(byte => byte === finalBytes[0]));
  } finally {
    for (const worker of workers) if (worker.child.exitCode === null) worker.child.kill();
  }
});
