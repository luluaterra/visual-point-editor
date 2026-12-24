
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {withApp}=require('./harness');
let checks=0;function ok(name,a,b){assert.deepEqual(a,b,name);console.log('PASS '+name);checks++;}
(async()=>{await withApp(async app=>{
const f=path.join(app.tmp,'audit.csv');
fs.writeFileSync(f,'\ufeff点位编号,名称,楼栋,楼层,房间号,X坐标,Y坐标,位置ID,方向,坐标来源,备注\nA1,F1-摄像机,1#,F1,001,100,150,9876543210987654321,17,AI,原备注\nA2,F2-摄像机,1#,F2,001,300,350,,23,AI,另一层备注\nB1,F1-摄像机,2#,F1,001,700,750,,29,AI,别栋\nU1,设备甲,1#,,,40,50,,33,AI,\nU2,设备乙,1#,,,,,,,AI,\nN1,无坐标设备,1#,F1,003,,,,,AI,\n');
const read=sel=>app.eval('document.querySelector('+JSON.stringify(sel)+').value');
const exp=async()=>{await app.click('#exportJson');const file=await app.waitDownload(/points\.json$/);const data=JSON.parse(fs.readFileSync(file,'utf8'));fs.unlinkSync(file);return data.points;};
const select=async id=>{await app.click('#pointList .row[data-id="'+id+'"]');};
await app.setFiles('#dataInput',[f]);await app.waitFor("document.title.includes('audit.csv')");
await app.setValue('#buildingFilter','1#',['change']);await app.setValue('#floorFilter','F1',['change']);
const img=await app.eval("(()=>{const c=document.createElement('canvas');c.width=1000;c.height=800;c.getContext('2d').fillRect(0,0,1000,800);return c.toDataURL().split(',')[1]})()");
const png=path.join(app.tmp,'F1F2.png');fs.writeFileSync(png,Buffer.from(img,'base64'));await app.setFiles('#imageInput',[png]);
await app.waitFor("document.querySelector('#sharedSourceFloor').options.length>=2");
await select('A1');
for(const n of [0,45,90,135,180,225,270,315]){await app.click('#directionPresetGrid [data-dir="'+n+'"]');ok('方向显示 '+n,Number(await read('#selectedDirInput')),n);ok('方向导出 '+n,(await exp()).find(p=>p.id==='A1').dir,n);}
for(const [raw,n]of [['721',1],['-45',315],['360',0],['12.7',13]]){await app.setValue('#selectedDirInput',raw);ok('角度归一 '+raw,Number(await read('#selectedDirInput')),n);}
await app.setValue('#selectedDirInput','oops');ok('非法方向保留',Number(await read('#selectedDirInput')),13);
await app.setValue('#selectedDirInput','');ok('空方向保留',Number(await read('#selectedDirInput')),13);
await app.click('#clearDirectionBtn');ok('删除方向',(await exp()).find(p=>p.id==='A1').dir,null);await app.click('#undoBtn');await select('A1');ok('方向撤销',Number(await read('#selectedDirInput')),13);await app.click('#redoBtn');await select('A1');ok('方向重做',await read('#selectedDirInput'),'');
await app.setValue('#selectedRoomInput','000007');await app.setValue('#selectedNameInput','F1-测试摄像机');await app.setValue('#selectedPositionIdInput','');
let p=(await exp()).find(p=>p.id==='A1');ok('房间前导零',p.room,'000007');ok('名称修改',p.name,'F1-测试摄像机');ok('位置ID空值保留',p.positionID,'9876543210987654321');
for(const v of ['1','1,','abc, 2']){await app.setValue('#selectedXYInput',v);p=(await exp()).find(p=>p.id==='A1');ok('非法XY保留 '+v,[p.rawX,p.rawY],[100,150]);await select('A1');}
await app.setValue('#selectedXYInput','');p=(await exp()).find(p=>p.id==='A1');ok('清空XY',[p.rawX,p.rawY],[null,null]);await app.click('#undoBtn');await select('A1');ok('XY撤销',await read('#selectedXYInput'),'100, 150');
await app.setValue('#selectedNameInput','F1-摄像机');await app.setValue('#selectedRoomInput','001');await app.setValue('#sharedSourceFloor','F1',['change']);await app.click('#copySharedCoordsBtn');
let all=await exp();ok('公用组复制',[all.find(p=>p.id==='A2').rawX,all.find(p=>p.id==='A2').rawY],[100,150]);ok('公用组备注保留',all.find(p=>p.id==='A2').note,'另一层备注');ok('不跨栋',[all.find(p=>p.id==='B1').rawX,all.find(p=>p.id==='B1').rawY],[700,750]);
await app.eval("document.querySelector('#sharedLinkToggle').checked=true;document.querySelector('#sharedLinkToggle').dispatchEvent(new Event('change',{bubbles:true}))");
await app.setValue('#selectedXYInput','123，234');all=await exp();ok('关联调整',[all.find(p=>p.id==='A2').rawX,all.find(p=>p.id==='A2').rawY],[123,234]);
await app.setValue('#selectedXYInput','');all=await exp();ok('关联清空',[all.find(p=>p.id==='A2').rawX,all.find(p=>p.id==='A2').rawY],[null,null]);await app.click('#undoBtn');
await app.setValue('#floorFilter','__unresolved__',['change']);await app.waitFor("!document.querySelector('#unresolvedAssignBar').hidden");await app.click('#selectAllUnresolvedBtn');ok('未识别全选',await app.eval("document.querySelector('#unresolvedSelectedCount').textContent"),'已选 2 / 2 个');
await app.setValue('#unresolvedFloorInput','B1F');await app.click('#assignUnresolvedBtn');all=await exp();ok('批量归层',[all.find(p=>p.id==='U1').floor,all.find(p=>p.id==='U2').floor],['B1','B1']);await app.click('#undoBtn');all=await exp();ok('批量归层撤销',[all.find(p=>p.id==='U1').floor,all.find(p=>p.id==='U2').floor],['','']);
await app.setValue('#floorFilter','F1',['change']);await select('A1');await app.setValue('#selectedFloorInput','M0');all=await exp();ok('单点自定义楼层',all.find(p=>p.id==='A1').floor,'M0');await app.setValue('#selectedFloorInput','');all=await exp();ok('清空楼层按既有设计从名称回推',all.find(p=>p.id==='A1').floor,'F1');
for(const s of ['#settingsToggleBtn','#hintToggleBtn']){await app.click(s);ok('展开 '+s,await app.eval('document.querySelector('+JSON.stringify(s)+').getAttribute("aria-expanded")'),'true');await app.click(s);ok('折叠 '+s,await app.eval('document.querySelector('+JSON.stringify(s)+').getAttribute("aria-expanded")'),'false');}
await app.click('#rotateRightBtn');ok('右转90',Number(await read('#rotation')),90);await app.click('#rotateLeftBtn');ok('左转90',Number(await read('#rotation')),0);await app.setValue('#rotation','45');await app.click('#rotationResetBtn');ok('旋转复位',Number(await read('#rotation')),0);await app.setValue('#brightness','60');await app.click('#brightnessResetBtn');ok('亮度复位',Number(await read('#brightness')),100);await app.click('#actualBtn');ok('1比1缩放',Number(await read('#zoom')),100);await app.setValue('#zoom','175',['input']);ok('缩放滑块',Number(await read('#zoom')),175);
ok('页面无异常',app.state.errors,[]);ok('console无异常',app.state.consoleLogs,[]);
});console.log('S9_OK count='+checks);})().catch(e=>{console.error('S9_FAILED',e.stack);process.exitCode=1});
