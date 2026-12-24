const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, 'import-row-alignment.test.js'), 'utf8');
const setup = source.slice(0, source.indexOf('const tests = [];'));
const { buildContext, extractFunction, appScript } = new Function('require', '__dirname', setup + '\nreturn {buildContext, extractFunction, appScript};')(require, __dirname);
function harness() {
  const c = buildContext();
  vm.runInContext("let points=[],history=[],future=[],selected=null,multiSelected=new Set(),restoredHistorySourceIdentity=null;let lastDataSavedSnapshot='',dirty=false,csvDirty=false,projectDirty=false,projectSettingsDirty=false;let dataFileKind='csv',projectFileName='',xlsxCoordFormat='comma';const snapshot=()=>JSON.stringify(points.map(p=>({...p})));const hasXY=p=>p.x!=null&&p.y!=null;const floorOf=p=>p.floor||'';const formatPlatformCoordinate=(x,y)=>String(Number(Number(x).toFixed(3)))+','+String(Number(Number(y).toFixed(3)));const $=()=>({textContent:''});const say=()=>{};const updateProjectStatus=()=>{};const setDirty=()=>{};const markPointsSaved=()=>{};const refreshFloorFilter=()=>{};const refreshUI=()=>{};const scheduleDraw=()=>{};",c);
  for (const name of ['standardColumnIndexes','planRowValues','escapeCsvCell','buildCsvText','sourceRowIdentityByPointId','historyState','assertRestoredSourceIdentity','pushHistoryState','pushHistory','restore','performUndo','performRedo']) {
    if (appScript.includes('function '+name+'(')) vm.runInContext(extractFunction(appScript,name),c);
  }
  function load(text) { const raw=c.parseCSV(text);const next=c.normalizeImported(raw,{collectIssues:true,issues:[],warnings:[]});c.captureCsvDocument(raw,text,next);c.next=next;vm.runInContext('points=next',c); }
  return {c,run:code=>vm.runInContext(code,c),load,save(){return vm.runInContext("buildCsvText({},'save')",c);}};
}
function test(name,fn){try{fn();console.log('PASS '+name);}catch(error){console.error('FAIL '+name+'\n'+error.stack);process.exitCode=1;}}
test('duplicate IDs reordered by external refresh block undo writeback',()=>{const h=harness();h.load('编号,名称,楼层,X坐标,Y坐标,资产标签\nD,设备甲,F1,10,20,ASSET-A\nD,设备乙,F1,30,40,ASSET-B');h.run('pushHistory()');h.load('编号,名称,楼层,X坐标,Y坐标,资产标签\nD,设备乙,F1,31,41,ASSET-B\nD,设备甲,F1,11,21,ASSET-A');h.run('performUndo()');assert.throws(()=>h.save(),/身份不一致/);h.run('performRedo()');assert.doesNotThrow(()=>h.save());});
test('unique IDs reordered by external refresh can undo and write to matching source rows',()=>{const h=harness();h.load('编号,名称,楼层,X坐标,Y坐标,资产标签\nA,设备甲,F1,10,20,ASSET-A\nB,设备乙,F1,30,40,ASSET-B');h.run('pushHistory()');h.load('编号,名称,楼层,X坐标,Y坐标,资产标签\nB,设备乙,F1,31,41,ASSET-B\nA,设备甲,F1,11,21,ASSET-A');h.run('performUndo()');const rows=h.c.parseCSV(h.save());assert.equal(rows[0]['资产标签'],'ASSET-B');assert.equal(rows[0]['X坐标'],'30.000');assert.equal(rows[1]['资产标签'],'ASSET-A');assert.equal(rows[1]['X坐标'],'10.000');});
test('generated IDs reordered across external refresh are blocked after undo',()=>{const h=harness();h.load('设备名称*,数据坐标\n设备甲,"1,2"\n设备乙,"3,4"');h.run('pushHistory()');h.load('设备名称*,数据坐标\n设备乙,"3,4"\n设备甲,"1,2"');h.run('performUndo()');assert.throws(()=>h.save(),/身份不一致/);});
test('duplicate ID, name and position rows reordered across refresh are blocked after undo',()=>{const h=harness();h.load('编号,名称,位置ID,楼层,X坐标,Y坐标,资产标签\nD,同名,POS-1,F1,10,20,ASSET-A\nD,同名,POS-1,F1,30,40,ASSET-B');h.run('pushHistory()');h.load('编号,名称,位置ID,楼层,X坐标,Y坐标,资产标签\nD,同名,POS-1,F1,31,41,ASSET-B\nD,同名,POS-1,F1,11,21,ASSET-A');h.run('performUndo()');assert.throws(()=>h.save(),/身份不一致/);});
