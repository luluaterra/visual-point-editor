const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const script=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(m=>m[1]).find(s=>s.includes('APP_TITLE_BASE'));
assert.ok(script);
function bodyOf(target,event){const start=script.indexOf(target+".addEventListener('"+event+"',");assert.notEqual(start,-1,target+' listener exists');const a=script.indexOf('{',start);let depth=0;for(let i=a;i<script.length;i++){if(script[i]==='{')depth++;else if(script[i]==='}'&&--depth===0)return script.slice(a,i+1)}throw Error('unclosed '+target)}
for(const target of ['spaceDxInput','spaceDyInput','spaceVisibleToggle','spaceLabelsToggle'])assert.match(bodyOf(target,target.endsWith('Input')?'input':'change'),/markProjectSettingsDirty/,target+' marks settings dirty');
assert.match(bodyOf("$('#radius')",'input'),/markProjectSettingsDirty/,'point radius marks settings dirty');
assert.match(bodyOf("$('#spaceAlignResetBtn')",'click'),/markProjectSettingsDirty/);
const clear=script.slice(script.indexOf('async function clearCurrentSpaceResourceLink'),script.indexOf('async function restoreLinkedResourcesForCurrentData'));assert.match(clear,/markProjectSettingsDirty/,'removal marks settings dirty');
const imp=script.slice(script.indexOf('async function importSpaceDatasetFile'),script.indexOf('function renderFrame'));assert.match(imp,/markProjectSettingsDirty/,'import marks settings dirty');
console.log('space-settings-dirty checks passed');
