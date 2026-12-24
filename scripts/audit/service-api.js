const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = process.cwd();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function waitReady(child) {
  return new Promise((resolve, reject) => {
    let err = ''; const timer = setTimeout(() => reject(new Error('launcher timeout ' + err)), 20000);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', c => { const m = c.match(/XY_EDITOR_READY\s+(http:\/\/127\.0\.0\.1:\d+\/\?[^\s]+)/); if (m) { clearTimeout(timer); resolve(new URL(m[1]).origin); } });
    child.stderr.on('data', c => { err += c; });
    child.once('exit', code => { clearTimeout(timer); reject(new Error('launcher exit ' + code + ' ' + err)); });
  });
}
const results = [];
function check(name, cond, detail = '') { if (!cond) throw new Error('FAIL ' + name + (detail ? ' :: ' + detail : '')); results.push('PASS ' + name); }
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-api-'));
  const localData = path.join(tmp, 'local-data');
  fs.mkdirSync(path.join(localData, 'drawings'), { recursive: true });
  fs.writeFileSync(path.join(localData, 'drawings', 'index.json'), '[]');
  const launcher = spawn(process.execPath, ['launcher.js', '--native'], { cwd: ROOT, env: { ...process.env, XY_EDITOR_LOCAL_DATA_DIR: localData }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    const base = await waitReady(launcher);
    const H = { 'X-XY-Native-File': '1' };
    const J = { ...H, 'Content-Type': 'application/json' };
    const raw = async (method, p, { headers = {}, body } = {}) => {
      const res = await fetch(base + p, { method, headers, body });
      const buf = Buffer.from(await res.arrayBuffer());
      let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (_) {}
      return { status: res.status, headers: res.headers, buf, json, text: buf.toString('utf8') };
    };
    const rawHost = (method, p, headers = {}, body = '') => new Promise((resolve, reject) => {
      const u = new URL(base + p);
      const rq = http.request({ host: '127.0.0.1', port: Number(u.port), path: u.pathname + u.search, method, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') })); });
      rq.on('error', reject); if (body) rq.write(body); rq.end();
    });
    // 1 capabilities/version
    let r = await raw('GET', '/__xy_version'); check('version endpoint', r.status === 200 && r.text.trim() === '可视化点位编辑器-v1.98', r.text);
    r = await raw('GET', '/api/capabilities'); check('capabilities sqlite+nativeFile', r.status === 200 && r.json.sqlite === true && r.json.nativeFile === true && r.json.native === true, JSON.stringify(r.json));
    // 2 security 403s
    r = await raw('POST', '/api/project/new', { body: '{"name":"x"}', headers: { 'Content-Type': 'application/json' } }); check('project/new requires header (403)', r.status === 403, r.status + ' ' + r.text);
    r = await raw('POST', '/api/project/new', { body: '{"name":"x"}', headers: { ...J, Origin: 'http://evil.example' } }); check('project/new rejects evil Origin (403)', r.status === 403, r.status + ' ' + r.text);
    r = await rawHost('POST', '/api/project/new', { ...J, Host: 'evil.example' }, '{"name":"x"}'); check('project/new rejects evil Host (403)', r.status === 403, r.status + ' ' + r.text);
    r = await raw('GET', '/__shutdown'); check('shutdown requires header (403)', r.status === 403, r.status + ' ' + r.text);
    r = await rawHost('GET', '/api/drawings/index', { ...H, Host: 'evil.example' }); check('drawings rejects evil Host (403)', r.status === 403, r.status + ' ' + r.text);
    // 3 SQLite project roundtrip
    r = await raw('POST', '/api/project/new', { headers: J, body: JSON.stringify({ name: '接口测试工程' }) });
    check('project/new ok', r.status === 200 && r.json.formatVersion === 1 && r.json.projectName === '接口测试工程', r.status + ' ' + r.text.slice(0,120));
    const png = Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A,1,2,3,4,5]);
    r = await raw('POST', '/api/project/image?filename=' + encodeURIComponent('测试图.png') + '&format=' + encodeURIComponent('image/png') + '&width=100&height=80', { headers: { ...H, 'Content-Type': 'image/png' }, body: png });
    check('project/image upload', r.status === 200 && r.json.id > 0 && r.json.size === png.length && /^[a-f0-9]{64}$/.test(r.json.sha256), r.status + ' ' + r.text.slice(0,160));
    const imageId = r.json.id;
    r = await raw('POST', '/api/project/image?filename=dup.png&format=image/png&width=100&height=80', { headers: { ...H, 'Content-Type': 'image/png' }, body: png });
    check('project/image dedupes identical bytes', r.status === 200 && r.json.id === imageId, r.status + ' ' + r.text.slice(0,160));
    r = await raw('GET', '/api/project/image/' + imageId, { headers: H }); check('project/image GET bytes', r.status === 200 && r.buf.equals(png) && r.headers.get('cache-control') === 'no-store', r.status);
    r = await raw('GET', '/api/project/image/' + imageId); check('project/image GET requires header (403)', r.status === 403, r.status + ' ' + r.text);
    r = await raw('GET', '/api/project/image/99999', { headers: H }); check('project/image missing id -> 400', r.status === 400, r.status + ' ' + r.text);
    const pts = { points: [
      { id: 'P1', name: '点1', floor: 'F1', room: '101', x: 1.5, y: 2.5, source: 'AI', note: '备注A', color: '#ff0000', sortOrder: 0 },
      { id: 'P2', name: '点2', floor: 'F1', room: '102', x: null, y: null, source: '', note: '', color: '', sortOrder: 1 },
    ] };
    r = await raw('POST', '/api/project/points', { headers: J, body: JSON.stringify(pts) }); check('project/points ok', r.status === 200 && r.json.ok === true, r.status + ' ' + r.text);
    r = await raw('POST', '/api/project/points', { headers: J, body: JSON.stringify({ points: [{ id: 'BAD', name: 'bad', x: 1, y: null }] }) });
    check('project/points rejects half XY (400)', r.status === 400 && r.text.includes('X/Y'), r.status + ' ' + r.text);
    // rollback verify: prior points still intact via export/open later
    r = await raw('POST', '/api/project/points', { headers: J, body: 'not json' }); check('project/points malformed json -> 400', r.status === 400, r.status + ' ' + r.text);
    const state = { projectName: '改名工程', imageFloorMap: [{ imageId, floor: 'F1' }], sharedFloorGroups: [{ groupId: 1, imageId, floor: 'F1' }, { groupId: 1, imageId, floor: 'F2' }], viewState: { floorMode: 'floor', currentFloor: 'F1', rotation: 45, cameraX: 12.5, cameraY: -3, zoom: 1.5, coordMode: 'normalized', pointRadius: 9, brightness: 80, sharedLinkEnabled: true, autoFit: false, sourceWidth: 1600, sourceHeight: 1000 }, calibration: { type: 'affine', ax: 1.1, bx: 0.1, tx: 5, ay: -0.1, by: 1.2, ty: 6 } };
    r = await raw('POST', '/api/project/state', { headers: J, body: JSON.stringify(state) }); check('project/state ok', r.status === 200 && r.json.ok === true, r.status + ' ' + r.text);
    r = await raw('GET', '/api/project/export', { headers: H });
    check('project/export ok sqlite', r.status === 200 && r.buf.slice(0, 16).toString('latin1') === 'SQLite format 3\u0000' && /attachment;/.test(r.headers.get('content-disposition') || ''), r.status + ' ' + String(r.headers.get('content-disposition')));
    const exported = r.buf;
    r = await raw('GET', '/api/project/image/99999', { headers: H }); // still current db
    // bad open must keep old project db
    r = await raw('POST', '/api/project/open?name=bad.xyproj', { headers: { ...H, 'Content-Type': 'application/vnd.sqlite3' }, body: 'garbage-not-sqlite-bytes' });
    check('project/open bad bytes -> 400', r.status === 400, r.status + ' ' + r.text);
    r = await raw('GET', '/api/project/image/' + imageId, { headers: H }); check('bad open keeps previous project alive', r.status === 200 && r.buf.equals(png), r.status);
    r = await raw('POST', '/api/project/open?name=reopen.xyproj', { headers: { ...H, 'Content-Type': 'application/vnd.sqlite3' }, body: exported });
    const snap = r.json || {};
    check('project/open exported bytes ok', r.status === 200 && snap.formatVersion === 1 && snap.projectName === '改名工程', r.status + ' ' + r.text.slice(0,160));
    check('snapshot points roundtrip', Array.isArray(snap.points) && snap.points.length === 2 && snap.points[0].x === 1.5 && snap.points[0].y === 2.5 && snap.points[1].x === null && snap.points[0].note === '备注A' && snap.points[0].color === '#ff0000', JSON.stringify(snap.points));
    check('snapshot image/map/groups roundtrip', snap.images?.length === 1 && snap.images[0].sha256 && snap.imageFloorMap?.length === 1 && snap.imageFloorMap[0].floor === 'F1' && snap.sharedFloorGroups?.length === 2, JSON.stringify({img:snap.images?.length,map:snap.imageFloorMap?.length,grp:snap.sharedFloorGroups?.length}));
    check('snapshot viewState roundtrip', snap.viewState && snap.viewState.rotation === 45 && snap.viewState.zoom === 1.5 && snap.viewState.coordMode === 'normalized' && snap.viewState.brightness === 80 && snap.viewState.autoFit === false && snap.viewState.sharedLinkEnabled === true && snap.viewState.sourceWidth === 1600, JSON.stringify(snap.viewState));
    check('snapshot calibration roundtrip', snap.calibration && snap.calibration.ax === 1.1 && snap.calibration.ty === 6, JSON.stringify(snap.calibration));
    // state update deletes unreferenced images: add another image, map only first, verify second image removed from snapshot
    r = await raw('POST', '/api/project/image?filename=extra.png&format=image/png&width=10&height=10', { headers: { ...H, 'Content-Type': 'image/png' }, body: Buffer.from([1,2,3]) });
    const extraId = r.json.id;
    r = await raw('POST', '/api/project/state', { headers: J, body: JSON.stringify(state) }); // map only imageId
    const exp2 = await raw('GET', '/api/project/export', { headers: H });
    const reopen2 = await raw('POST', '/api/project/open?name=r2.xyproj', { headers: { ...H, 'Content-Type': 'application/vnd.sqlite3' }, body: exp2.buf });
    check('unreferenced image purged on state save', reopen2.json.images.length === 1 && reopen2.json.images[0].id === imageId, JSON.stringify(reopen2.json.images));
    // 4 drawings API
    r = await raw('POST', '/api/drawings/index', { headers: J, body: JSON.stringify([{ id: 'draw_1', name: 'F1.png', size: 3, lastModified: 123, floors: ['F1'], buildingKey: '1#' }]) });
    check('drawings index write', r.status === 200 && r.json.count === 1, r.status + ' ' + r.text);
    r = await raw('GET', '/api/drawings/index', { headers: H }); check('drawings index read', r.status === 200 && r.json.list.length === 1 && r.json.list[0].name === 'F1.png', r.text);
    r = await raw('POST', '/api/drawings/save?id=draw_1', { headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: Buffer.from([9,8,7]) }); check('drawings save', r.status === 200 && r.json.size === 3, r.status + ' ' + r.text);
    r = await raw('GET', '/api/drawings/file?id=draw_1', { headers: H }); check('drawings file bytes', r.status === 200 && r.buf.equals(Buffer.from([9,8,7])), r.status);
    r = await raw('POST', '/api/drawings/save?id=' + encodeURIComponent('../evil'), { headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: Buffer.from([1]) }); check('drawings rejects path traversal id', r.status === 400, r.status + ' ' + r.text);
    r = await raw('GET', '/api/drawings/file?id=missing', { headers: H }); check('drawings missing file -> 404', r.status === 404, r.status + ' ' + r.text);
    r = await raw('POST', '/api/drawings/remove', { headers: J, body: JSON.stringify({ ids: ['draw_1'] }) }); check('referenced drawing cannot be removed', r.status === 200 && r.json.removed === 0, r.text);
    r = await raw('GET', '/api/drawings/file?id=draw_1', { headers: H }); check('referenced drawing still readable', r.status === 200 && r.buf.equals(Buffer.from([9,8,7])), r.status);
    const baseIndex = (await raw('GET', '/api/drawings/index', { headers: H })).json.list;
    r = await raw('POST', '/api/drawings/index', { headers: J, body: JSON.stringify({base:baseIndex,list:[]}) }); check('drawing reference removed by baseline update', r.status === 200 && r.json.count === 0, r.text);
    r = await raw('POST', '/api/drawings/remove', { headers: J, body: JSON.stringify({ids:['draw_1']}) }); check('unreferenced drawing removed', r.status === 200 && r.json.removed === 1, r.text);
    r = await raw('GET', '/api/drawings/file?id=draw_1', { headers: H }); check('removed drawing returns 404', r.status === 404, r.status);
    r = await raw('POST', '/api/drawings/clear', { headers: J }); check('drawings clear', r.status === 200 && r.json.ok === true, r.text);
    // 5 resources without session
    r = await raw('GET', '/api/resources/get?token=nope', { headers: H }); check('resources/get invalid token -> 400', r.status === 400 && /文件会话/.test(r.text), r.status + ' ' + r.text);
    // 6 server still alive
    r = await raw('GET', '/__xy_version'); check('server alive after malformed requests', r.status === 200, r.status);
    console.log(results.join('\n'));
    console.log('API_OK count=' + results.length);
    // 7 shutdown
    r = await raw('GET', '/__shutdown', { headers: H });
    check('shutdown ok', r.status === 200 && r.text === 'ok', r.status + ' ' + r.text);
    await sleep(500);
    console.log('launcherExited=' + (launcher.exitCode !== null || launcher.killed));
  } finally {
    try { launcher.kill(); } catch (_) {}
  }
})().catch(e => { console.error('API_FAILED', e.message || e); console.log(results.join('\n')); process.exitCode = 1; });
