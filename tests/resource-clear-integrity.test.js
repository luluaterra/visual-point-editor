const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {after, test} = require('node:test');
const root = path.resolve(__dirname, '..');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-resource-clear-'));
const localData = path.join(sandbox, 'local-data');
const launcherPath = path.join(root, 'launcher.js');
after(() => fs.rmSync(sandbox, {recursive: true, force: true}));
function spawnNode(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {cwd: sandbox, env: {...env, XY_EDITOR_LOCAL_DATA_DIR: localData, LOCALAPPDATA: path.join(sandbox, 'appdata')}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes); child.stderr.on('data', bytes => stderr += bytes);
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve({child, stdout, stderr}) : reject(new Error(stderr || 'exit ' + code)));
  });
}
test('清理图纸库删除全局 drawing 绑定但保留所有 space 绑定与快照', async () => {
  const setup = [
    `const fs=require('node:fs'),path=require('node:path'),api=require(${JSON.stringify(launcherPath)});`,
    `const dir=${JSON.stringify(sandbox)},csv=path.join(dir,'table.csv');fs.writeFileSync(csv,'id');const token=api.registerNativeFile(csv).token;`,
    `const make=(name,kind,building,bytes)=>{const file=path.join(dir,name);fs.writeFileSync(file,bytes);return api.createResourceRecord(file,kind,building)};`,
    `const d1=make('d1.png','drawing','1#','draw1'),d2=make('d2.png','drawing','2#','draw2'),s1=make('s1.json','space','1#','space1'),s2=make('s2.json','space','2#','space2');`,
    `api.updateResourceBindingForToken(token,{drawings:[d1,d2],spaceDatasets:{'1#':s1,'2#':s2},spaceAlignByBuilding:{'1#':{F1:{dx:1}},'2#':{F2:{dy:2}}},spaceAlignByFloor:{F3:{dx:3}}});`,
  ].join('');
  await spawnNode(['-e', setup]);
  const child = spawn(process.execPath, [launcherPath, '--native'], {cwd: sandbox, env: {...process.env, XY_EDITOR_LOCAL_DATA_DIR: localData, LOCALAPPDATA: path.join(sandbox, 'appdata')}, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let stderr = ''; child.stderr.on('data', bytes => stderr += bytes);
  const base = await new Promise((resolve, reject) => {
    let output=''; const timer=setTimeout(()=>reject(new Error('startup timeout '+stderr)),15000);
    child.stdout.on('data',bytes=>{output+=bytes;const match=output.match(/XY_EDITOR_READY\s+(http:\/\/127\.0\.0\.1:\d+)/);if(match){clearTimeout(timer);resolve(match[1]);}});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('server exit '+code+' '+stderr));});
  });
  const headers={'X-XY-Native-File':'1',Origin:base};
  try {
    assert.equal((await fetch(base+'/api/resources/clear',{method:'POST',headers})).status,200);
    const links=JSON.parse(fs.readFileSync(path.join(localData,'resource-links.json'),'utf8'));
    assert.equal(Object.keys(links.bindings).length,1);
    const binding=Object.values(links.bindings)[0];
    assert.deepEqual(binding.drawings,[]);
    assert.deepEqual(Object.keys(binding.spaceDatasets).sort(),['1#','2#']);
    assert.deepEqual(binding.spaceAlignByBuilding,{'1#':{F1:{dx:1}},'2#':{F2:{dy:2}}});
    assert.deepEqual(binding.spaceAlignByFloor,{F3:{dx:3}});
    assert.equal(fs.readdirSync(path.join(localData,'space-datasets')).length,2);
    const drawingDir=path.join(localData,'drawings');assert.ok(!fs.existsSync(drawingDir)||fs.readdirSync(drawingDir).length===0);
  } finally {await fetch(base+'/__shutdown',{headers});if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));}
});
