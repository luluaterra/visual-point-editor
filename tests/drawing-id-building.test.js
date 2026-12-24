const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 楼栋底图隔离：图纸库记录 id 必须带楼栋（同一文件两栋各存一份），
// 并用源码锁防止导入归属/恢复过滤/资源 id 回退成“按文件名跨栋”。

const root = path.resolve(__dirname, '..');
const indexPath = path.join(root, 'index.html');
const launcherPath = path.join(root, 'launcher.js');
const html = fs.readFileSync(indexPath, 'utf8');
const launcherSource = fs.readFileSync(launcherPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());
const appScript = scripts.find((source) => source.includes('APP_TITLE_BASE'));
if (!appScript) throw new Error('Application script not found');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const parenEnd = source.indexOf(')', start);
  const bodyStart = source.indexOf('{', parenEnd);
  let depth = 0, quote = '', escaped = false, lineComment = false, blockComment = false;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (lineComment) { if (ch === '\n') lineComment = false; continue; }
    if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i += 1; } continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') { lineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i += 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated function ${name}`);
}

const context = vm.createContext({});
vm.runInContext([
  extractFunction(appScript, 'stableDirName'),
  extractFunction(appScript, 'drawingRecordId'),
].join('\n'), context);
const drawingRecordId = context.drawingRecordId;

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('same file in the same building gets the same record id', () => {
  assert.equal(
    drawingRecordId('F1.png', 1000, 1700000000000, '1#'),
    drawingRecordId('F1.png', 1000, 1700000000000, '1#'),
  );
});

test('same file in different buildings gets different record ids', () => {
  const a = drawingRecordId('F1.png', 1000, 1700000000000, '1#');
  const b = drawingRecordId('F1.png', 1000, 1700000000000, '2#');
  assert.notEqual(a, b, 'a shared file must be stored per building');
});

test('unassigned and a real building are isolated', () => {
  assert.notEqual(
    drawingRecordId('F1.png', 1000, 0, '__unassigned__'),
    drawingRecordId('F1.png', 1000, 0, '1#'),
  );
});

test('legacy 4-argument call stays stable', () => {
  assert.equal(
    drawingRecordId('F1.png', 1000, 0),
    drawingRecordId('F1.png', 1000, 0, ''),
  );
});

test('source lock: explicit import only goes to the current building', () => {
  assert.ok(
    appScript.includes("const key=site?'__unassigned__':(currentBuildingId||'__unassigned__');"),
    'importDrawingFiles must key by currentBuildingId',
  );
  assert.ok(
    !appScript.includes('resolveBuildingId(file.name)||currentBuildingId'),
    'importDrawingFiles must not infer another building from the filename',
  );
  assert.ok(
    appScript.includes('replaceSameGroup:!fromLinked'),
    'linked restore must not replace session images',
  );
});

test('source lock: drawing store id carries the building key', () => {
  assert.ok(appScript.includes('drawingRecordId(file.name,file.size,file.lastModified,entry.key)'));
});

test('source lock: linked restore filters by the record building only', () => {
  assert.ok(appScript.includes(
    "const recordKey=normalizeImageSetId(String(record.building||'').trim()||inferredBuildingFromRecordName(record.name));",
  ));
});

test('source lock: unrecognized building cannot import drawings or space datasets', () => {
  assert.ok(appScript.includes(
    "if(!siteModeEnabled()&&currentBuildingFilter()===UNRECOGNIZED_BUILDING){",
  ));
  assert.ok(appScript.includes(
    "if(currentBuildingFilter()===UNRECOGNIZED_BUILDING)throw new Error('当前是「未识别楼栋」，请先切到具体楼栋再导入空间数据集');",
  ));
});

test('source lock: resource record id carries the building key', () => {
  assert.ok(launcherSource.includes("const buildingKey = String(building || '').trim().toUpperCase();"));
  assert.ok(launcherSource.includes("kind + '\\0' + buildingKey + '\\0' + absolute"));
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    console.log(`      ${error && error.message ? error.message : error}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exitCode = failed ? 1 : 0;
