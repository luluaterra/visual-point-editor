
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');const {withApp}=require('./harness');
(async()=>{await withApp(async app=>{
const f=path.join(app.tmp,'space-points.csv');fs.writeFileSync(f,'点位编号,名称,楼层,X坐标,Y坐标\nP1,设备,F1,10,10\n');
const d=path.join(app.tmp,'space.json');fs.writeFileSync(d,JSON.stringify({formatVersion:'2.0',coordinateBasis:'floor-local-left-top-y-down',building:{name:'测试楼'},floors:[{floorKey:'F1',floorName:'F1',drawing:{frame:{minx:0,miny:0,maxx:100,maxy:100}},spaces:[{locationName:'房间',locationNumber:'001',locationId:'1234567890123456789',polygon:[[0,0],[100,0],[100,100],[0,100]]}]}]}));
await app.setFiles('#dataInput',[f]);await app.waitFor("document.title.includes('space-points.csv')");
await app.setFiles('#spaceInput',[d]);await app.waitFor("!document.querySelector('#spaceCard').hidden");await app.setValue('#floorFilter','F1',['change']);
const unsaved=()=>app.eval("(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()");
const save=async()=>{await app.click('#saveProjectBtn');const file=await app.waitDownload(/\.json$/);fs.unlinkSync(file);await app.waitFor("document.querySelector('#projectStatus').title.includes('项目已保存')");assert.equal(await unsaved(),false,'保存后应无关闭提醒');};
for(const [label,action]of [
 ['对齐左右',()=>app.setValue('#spaceDx','20')],
 ['对齐上下',()=>app.setValue('#spaceDy','30')],
 ['对齐复位',()=>app.click('#spaceAlignResetBtn')],
 ['隐藏名称',()=>app.click('#spaceLabelsToggle')],
 ['隐藏数据集',()=>app.click('#spaceVisibleToggle')],
 ['移除数据集',()=>app.click('#spaceClearBtn')],
 ['重新导入数据集',()=>app.setFiles('#spaceInput',[d])]
]){await save();await action();if(label==='移除数据集')await app.waitFor("document.querySelector('#spaceCard').hidden");assert.equal(await unsaved(),true,label+'：未保存设置必须触发关闭提醒');console.log('PASS '+label+'关闭保护');}
await save();assert.deepEqual(app.state.errors,[]);assert.deepEqual(app.state.consoleLogs,[]);console.log('S10_OK');
});})().catch(e=>{console.error('S10_FAILED',e.stack);process.exitCode=1});
