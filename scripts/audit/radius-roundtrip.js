const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');const{withApp}=require('./harness');
(async()=>{await withApp(async app=>{
const f=path.join(app.tmp,'radius.csv');fs.writeFileSync(f,'编号,名称,楼层,X坐标,Y坐标'+String.fromCharCode(10)+'A,设备,F1,100,100');
await app.setFiles('#dataInput',[f]);await app.waitFor("document.title.includes('radius.csv')");await app.setValue('#radius','14',['input']);await app.click('#saveProjectBtn');
const file=await app.waitDownload(/json$/);const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(saved.view.pointRadius,14,'JSON 工程必须保存点位半径');
await app.click('#newProjectBtn');await app.waitFor("document.querySelector('#countStat').textContent==='0'");await app.setFiles('#projectInput',[file]);await app.waitFor("document.querySelector('#countStat').textContent==='1'");assert.equal(await app.eval("Number(document.querySelector('#radius').value)"),14,'重开工程恢复点位半径');
await app.setValue('#radius','12',['input']);assert.equal(await app.eval("(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented})()"),true,'半径修改后应提示未保存项目');
const legacy=path.join(app.tmp,'legacy-project.json');delete saved.view.pointRadius;fs.writeFileSync(legacy,JSON.stringify(saved));await app.click('#newProjectBtn');await app.waitFor("document.querySelector('#countStat').textContent==='0'");await app.setFiles('#projectInput',[legacy]);await app.waitFor("document.querySelector('#countStat').textContent==='1'");assert.equal(await app.eval("Number(document.querySelector('#radius').value)"),8,'旧 JSON 工程使用半径默认值 8');
console.log('RADIUS_OK');
});})().catch(e=>{console.error(e.stack);process.exitCode=1});
