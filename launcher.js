const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const {execFileSync, spawn} = require('child_process');
const crypto = require('crypto');
let DatabaseSync = null;
try { ({DatabaseSync} = require('node:sqlite')); } catch (_) {}

// 兜底：任何未处理的 Promise 拒绝只记日志，不再让整个本地服务直接退出。
// 真正会抛错的路由已经各自包了 try（见 createServer），这一层只防止以后新增路由时重演「一个请求打崩服务」。
process.on('unhandledRejection', error => {
  console.error('未处理的异步错误：', error && error.stack ? error.stack : error);
});
// 进程退出时顺手杀掉常驻对话框宿主（process.exit 会同步执行 exit 监听）。
process.on('exit', () => {
  try { if (pendingDialogKill) pendingDialogKill.kill(); } catch (_) {}
  try { if (dialogHost && dialogHost.child) dialogHost.child.kill(); } catch (_) {}
});

const NATIVE_FILE_SESSION_TTL = 12 * 60 * 60 * 1000;
const nativeFileSessions = new Map();
let lastNativeCsvToken = '';

const DEFAULT_PORT = 48731;
const PORT_CANDIDATES = Array.from({length: 8}, (_, index) => DEFAULT_PORT + index);
let port = DEFAULT_PORT;
const VERSION = '可视化点位编辑器-v1.98';
// 原生桌面壳（WebView2）使用此模式复用同一套网页 UI 和本地数据服务，
// 但不再启动 Chrome/Edge 应用窗口。默认保持旧的网页版启动行为。
const NATIVE_MODE = process.argv.includes('--native') || process.env.XY_EDITOR_NATIVE === '1';
// 原生外壳下本进程是 exe 的子进程：C# 被强杀/崩溃时收不到正常关闭，node 会变成孤儿一直占着端口
// （下次启动因端口被占而换端口，孤儿越积越多）。这里每 4 秒确认一次父进程还在，连续两次探测不到就退出。
// 只在 --native 下启用：浏览器模式与多开模式的父进程是 bat/cmd，本来就会立刻退出，不能拿它当判据。
function watchParentProcess() {
  if (!NATIVE_MODE) return;
  const parentPid = process.ppid;
  if (!parentPid) return;
  let misses = 0;
  const timer = setInterval(() => {
    let alive = true;
    try { process.kill(parentPid, 0); } catch (_) { alive = false; }
    if (alive) { misses = 0; return; }
    misses += 1;
    if (misses >= 2) { clearInterval(timer); console.warn('父进程已退出，本地服务随之关闭'); process.exit(0); }
  }, 4000);
  if (timer.unref) timer.unref();
}
// 多开：浏览器模式下，同一版本已在运行时会复用已有窗口并直接退出（见下面的端口探测）。
// --multi 跳过复用，改为另占一个端口 + 一个独立的用户数据目录，开出一个完全独立的新窗口。
const MULTI_MODE = process.argv.includes('--multi') || process.env.XY_EDITOR_MULTI === '1';
// 原生模式下 stdout 只允许输出 XY_EDITOR_READY 行（C# 按行读取），其他日志一律走 stderr，避免 READY 被误吞导致 20s 超时。
if (NATIVE_MODE && console.log !== console.error) { console.log = (...args) => console.error(...args); }
const ROOT = __dirname;
const INDEX = fs.readFileSync(path.join(ROOT, 'index.html'));
const ICON_SVG = fs.existsSync(path.join(ROOT, 'icon.svg')) ? fs.readFileSync(path.join(ROOT, 'icon.svg')) : Buffer.from('');
const ICON_ICO = fs.existsSync(path.join(ROOT, '可视化点位编辑器.ico')) ? fs.readFileSync(path.join(ROOT, '可视化点位编辑器.ico')) : Buffer.from('');
const MANIFEST = fs.existsSync(path.join(ROOT, 'manifest.webmanifest')) ? fs.readFileSync(path.join(ROOT, 'manifest.webmanifest')) : Buffer.from('');
const CENTER_WINDOW_SCRIPT = path.join(ROOT, 'src', 'legacy', 'center_window.ps1');
const APP_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'AI图片点位编辑器');
const LOCAL_DATA_DIR = path.resolve(process.env.XY_EDITOR_LOCAL_DATA_DIR || path.join(ROOT, 'local-data'));
const LOCAL_DRAWINGS_DIR = path.join(LOCAL_DATA_DIR, 'drawings');
const LOCAL_SPACE_DIR = path.join(LOCAL_DATA_DIR, 'space-datasets');
const RESOURCE_LINKS_FILE = path.join(LOCAL_DATA_DIR, 'resource-links.json');
// 三个「导入」按钮各自记住上次选文件的目录（数据表 / 楼层底图 / 空间数据集）。
// 以前三种用途共用对话框进程的默认目录，用户每次都得从头找一遍。
const DIALOG_DIRS_FILE = path.join(LOCAL_DATA_DIR, 'dialog-last-dirs.json');
// 图纸库（跨启动记住「CSV ↔ 底图」的那份数据）放在**进程外的共享目录**里，不放在浏览器里。
// 原因（实测）：浏览器侧的 OPFS 按「协议 + 主机 + **端口**」隔离，而多开窗口会各占一个端口
// （48731 / 48732 …），浏览器用户数据目录也是按槽位分开的 —— 于是第二个窗口、或 48731 被占时，
// 图纸库看起来是空的，表现就是「打开 CSV 不再自动带出底图」。放到这里以后所有窗口共享同一份。
const DRAWINGS_DIR = LOCAL_DRAWINGS_DIR;
const DRAWINGS_INDEX = path.join(DRAWINGS_DIR, 'index.json');
const LEGACY_DRAWINGS_DIR = path.join(APP_DIR, 'Drawings');
const DRAWING_ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
// 迁移标记放在图纸库目录之外：清空图纸库会删掉整个 DRAWINGS_DIR，若仍以「index.json 不存在」判断，
// 每次清空后重启都会把旧版 %LOCALAPPDATA% 下的图纸库再复制回来（已清掉的旧图又被自动带出）。
const LEGACY_DRAWINGS_MIGRATED_MARK = path.join(LOCAL_DATA_DIR, '.legacy-drawings-migrated');
let legacyDrawingsMigrated = false;
function migrateLegacyDrawingsOnce() {
  if (legacyDrawingsMigrated) return;
  legacyDrawingsMigrated = true;
  try {
    if (fs.existsSync(LEGACY_DRAWINGS_MIGRATED_MARK)) return;
    if (fs.existsSync(LEGACY_DRAWINGS_DIR) && !fs.existsSync(DRAWINGS_INDEX)) {
      fs.mkdirSync(DRAWINGS_DIR, { recursive: true });
      fs.cpSync(LEGACY_DRAWINGS_DIR, DRAWINGS_DIR, { recursive: true, force: false, errorOnExist: false });
    }
    fs.mkdirSync(LOCAL_DATA_DIR, { recursive: true });
    fs.writeFileSync(LEGACY_DRAWINGS_MIGRATED_MARK, new Date().toISOString(), 'utf8');
  } catch (error) {
    console.warn('旧图纸库迁移失败：', error?.message || error);
  }
}
function ensureDrawingsDir() { migrateLegacyDrawingsOnce(); fs.mkdirSync(DRAWINGS_DIR, { recursive: true }); return DRAWINGS_DIR; }
function drawingIdOf(raw) { const id = String(raw || ''); if (!DRAWING_ID_RE.test(id)) throw new Error('图纸记录 id 不合法'); return id; }
function drawingFilePath(id) { return path.join(DRAWINGS_DIR, drawingIdOf(id) + '.bin'); }
// 本地 JSON 索引统一读法：去掉 UTF-8 BOM（被记事本等另存过的文件会带上）。
function readLocalJson(filePath) { return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')); }
// strict：给「读-合并-写」用。只有文件不存在才算空；读不出 / 解析失败必须抛错中止写入，
// 否则会拿空表当合并基础写回，把其他窗口、其他数据表的记录静默清掉。只读展示仍按空处理。
function readDrawingsIndex({strict = false} = {}) {
  migrateLegacyDrawingsOnce();
  try { const list = readLocalJson(DRAWINGS_INDEX); if (Array.isArray(list)) return list; if (strict) throw new Error('内容不是数组'); return []; }
  catch (error) {
    if (!strict || error?.code === 'ENOENT') return [];
    throw new Error('图纸库索引读取失败，已中止写入以免覆盖现有记录：' + (error?.message || error));
  }
}
function writeDrawingsIndex(list) {
  ensureDrawingsDir();
  const payload = JSON.stringify(Array.isArray(list) ? list : []);
  const tmp = DRAWINGS_INDEX + "." + process.pid + "." + Date.now() + ".tmp";
  fs.writeFileSync(tmp, payload, "utf8");
  fs.renameSync(tmp, DRAWINGS_INDEX);   // 先写临时文件再改名，避免写到一半留下半截 index
  return true;
}
function mergeDrawingsIndex(base, next, current) {
  const baseById = new Map((Array.isArray(base) ? base : []).filter(record => record && typeof record.id === 'string').map(record => [record.id, record]));
  const nextById = new Map((Array.isArray(next) ? next : []).filter(record => record && typeof record.id === 'string').map(record => [record.id, record]));
  const merged = new Map((Array.isArray(current) ? current : []).filter(record => record && typeof record.id === 'string').map(record => [record.id, record]));
  for (const [id, before] of baseById) {
    const after = nextById.get(id);
    const live = merged.get(id);
    if (!after) {
      if (live && JSON.stringify(live) === JSON.stringify(before)) merged.delete(id);
    } else if (JSON.stringify(after) !== JSON.stringify(before) && (!live || JSON.stringify(live) === JSON.stringify(before))) {
      merged.set(id, after);
    }
  }
  for (const [id, record] of nextById) {
    if (!baseById.has(id) && !merged.has(id)) merged.set(id, record);
  }
  return [...merged.values()];
}
function updateDrawingsIndex(base, next) {
  ensureDrawingsDir();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return withNativeWriteLock(DRAWINGS_INDEX, () => {
        const merged = mergeDrawingsIndex(base, next, readDrawingsIndex({strict: true}));
        writeDrawingsIndex(merged);
        return merged;
      });
    } catch (error) {
      if (!String(error?.message || '').includes('源文件正在被另一个编辑器窗口保存') || attempt >= 9) throw error;
      sleepMs(40 + attempt * 20);
    }
  }
}
// 图纸库接口的来源校验：缺标记 / 来源不符时直接回 403（与本地文件接口保持一致）。
function requireDrawingsRequest(req, res) {
  try { requireNativeFileRequest(req); return true; }
  catch (error) { sendProjectError(res, 403, error); return false; }
}
function removeDrawingFiles(ids) {
  let removed = 0;
  for (const id of ids || []) { try { fs.rmSync(drawingFilePath(id), { force: true }); removed++; } catch (_) { } }
  return removed;
}
function removeUnreferencedDrawingFiles(ids) {
  return withNativeWriteLock(DRAWINGS_INDEX, () => {
    const referenced = new Set(readDrawingsIndex({strict: true}).map(record => record?.id).filter(Boolean));
    return removeDrawingFiles((ids || []).filter(id => !referenced.has(id)));
  });
}
// 清空图纸库：在索引锁内先删 index.json 再删图片文件，避免与其他窗口的合并写交错；
// 删不掉的文件（被杀软 / 看图软件独占）如实报给调用方，不再静默当成功。
function clearDrawingsStore() {
  ensureDrawingsDir();
  return withNativeWriteLock(DRAWINGS_INDEX, () => {
    const failed = [];
    try { fs.rmSync(DRAWINGS_INDEX, {force: true}); } catch (error) { failed.push('index.json：' + (error?.code || error?.message || error)); }
    for (const name of fs.readdirSync(DRAWINGS_DIR)) {
      if (name.startsWith('.xyeditor-') && name.endsWith('.lock')) continue;   // 正持有的锁由 withNativeWriteLock 自己释放
      try { fs.rmSync(path.join(DRAWINGS_DIR, name), {recursive: true, force: true}); }
      catch (error) { failed.push(name + '：' + (error?.code || error?.message || error)); }
    }
    return {failed};
  });
}
function resourceSourceKey(filePath) {
  const normalized = path.resolve(String(filePath || '')).replace(/\//g, '\\').toLowerCase();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}
function emptyResourceLinks() { return {version: 1, bindings: {}}; }
// strict 同 readDrawingsIndex：写入路径读不出 / 不认识版本时中止，不能拿空表覆盖其他数据表的关联。
function readResourceLinksFile(filePath, {strict = false} = {}) {
  try {
    const value = readLocalJson(filePath);
    if (!value || typeof value !== 'object' || Number(value.version) !== 1 || !value.bindings || typeof value.bindings !== 'object') {
      if (strict) throw new Error('格式或版本不认识');
      return emptyResourceLinks();
    }
    return value;
  } catch (error) {
    if (!strict || error?.code === 'ENOENT') return emptyResourceLinks();
    throw new Error('资源关联记录读取失败，已中止写入以免覆盖其他数据表的关联：' + (error?.message || error));
  }
}
function writeResourceLinksFileAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, {recursive: true});
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value || emptyResourceLinks()), 'utf8');
    fs.renameSync(tmp, filePath);
  } finally {
    try { if (fs.existsSync(tmp)) fs.rmSync(tmp, {force: true}); } catch (_) {}
  }
}
function withResourceLinksLock(task) {
  fs.mkdirSync(LOCAL_DATA_DIR, {recursive: true});
  const lock = path.join(LOCAL_DATA_DIR, 'resource-links.lock');
  let acquired = false;
  for (let attempt = 0; attempt < 40 && !acquired; attempt += 1) {
    try {
      try {
        const lockStat = fs.statSync(lock);
        if (Date.now() - Number(lockStat.mtimeMs) > 30000) fs.rmSync(lock, {force: true});
      } catch (_) {}
      const fd = fs.openSync(lock, 'wx');
      fs.closeSync(fd);
      acquired = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      sleepMs(25 + attempt * 5);
    }
  }
  if (!acquired) throw new Error('资源关联记录正在被其他窗口使用，请稍后重试');
  try {
    return task();
  } finally {
    try { fs.rmSync(lock, {force: true}); } catch (_) {}
  }
}
function resourceExtension(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}
function resourceMime(name, kind) {
  const ext = resourceExtension(name);
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.json' || kind === 'space') return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}
function resourceSnapshotPath(kind, id) {
  if (!/^[a-f0-9]{32,64}$/i.test(String(id || ''))) throw new Error('资源记录 id 不合法');
  const dir = kind === 'space' ? LOCAL_SPACE_DIR : LOCAL_DRAWINGS_DIR;
  fs.mkdirSync(dir, {recursive: true});
  const prefix = path.join(dir, id);
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp', '.json', '.bin']) {
    if (fs.existsSync(prefix + ext)) return prefix + ext;
  }
  return '';
}
function createResourceRecord(filePath, kind, building = '') {
  const absolute = path.resolve(String(filePath || ''));
  const stat = fs.statSync(absolute);
  if (!stat.isFile()) throw new Error('所选资源不是文件：' + absolute);
  const bytes = fs.readFileSync(absolute);
  const hash = crypto.createHash('sha256').update(bytes).digest('hex');
  // 资源记录 id 带上楼栋键：同一张图在两栋使用时要各存一份快照、各有一条关联记录，
  // 否则后导入的栋会用同 id 覆盖前一条的 building，切回前一栋就丢图（用户要求楼栋隔离）。
  const buildingKey = String(building || '').trim().toUpperCase();
  const id = crypto.createHash('sha256').update(kind + '\0' + buildingKey + '\0' + absolute.replace(/\//g, '\\').toLowerCase()).digest('hex');
  const dir = kind === 'space' ? LOCAL_SPACE_DIR : LOCAL_DRAWINGS_DIR;
  fs.mkdirSync(dir, {recursive: true});
  const ext = resourceExtension(absolute);
  const snapshot = path.join(dir, id + ext);
  fs.writeFileSync(snapshot, bytes);
  return {
    id,
    path: absolute,
    name: path.basename(absolute),
    size: Number(stat.size) || bytes.length,
    lastModified: Number(stat.mtimeMs) || 0,
    type: resourceMime(absolute, kind),
    hash,
    building: String(building || '').trim(),
    snapshot: path.relative(LOCAL_DATA_DIR, snapshot).replace(/\\/g, '/')
  };
}
function resourceRecordAvailable(record) {
  const original = record?.path && fs.existsSync(record.path);
  // ★ snapshot 是相对路径（字符串）。旧版把「快照是否存在」的布尔值也写进同名字段，
  //   下一次 path.join 就会收到 true 并抛 ERR_INVALID_ARG_TYPE。这里只认字符串，
  //   视图里用 snapshotAvailable 表达布尔值，绝不再覆盖 snapshot 本身。
  const snapshotRel = typeof record?.snapshot === 'string' ? record.snapshot.trim() : '';
  const snapshot = snapshotRel ? fs.existsSync(path.join(LOCAL_DATA_DIR, snapshotRel)) : false;
  return {original: !!original, snapshotAvailable: !!snapshot, available: !!original || snapshot};
}
// 落盘前清理前端回传的视图字段；旧记录里布尔 snapshot 按 id 反查本地快照恢复成相对路径。
function normalizeStoredResource(record, kind) {
  if (!record || typeof record !== 'object') return record;
  const next = {...record};
  delete next.original;
  delete next.snapshotAvailable;
  delete next.available;
  if (typeof next.snapshot !== 'string' || !next.snapshot.trim()) {
    const resolved = next.id ? resourceSnapshotPath(kind, next.id) : '';
    if (resolved) next.snapshot = path.relative(LOCAL_DATA_DIR, resolved).replace(/\\/g, '/');
    else delete next.snapshot;
  }
  return next;
}
function getResourceBinding(filePath) {
  const all = readResourceLinksFile(RESOURCE_LINKS_FILE);
  return {all, key: resourceSourceKey(filePath), binding: all.bindings[resourceSourceKey(filePath)] || null};
}
function resourceBindingView(binding) {
  if (!binding) return null;
  // 空间数据集按楼栋存：每条记录同样要带可用性视图，但不能再覆盖 snapshot 路径。
  const spaceDatasets = binding.spaceDatasets && typeof binding.spaceDatasets === 'object'
    ? Object.fromEntries(Object.entries(binding.spaceDatasets).map(([key,item]) => [key, item ? {...item, ...resourceRecordAvailable(item)} : null]))
    : {};
  return {
    drawings: (Array.isArray(binding.drawings) ? binding.drawings : []).map(item => ({...item, ...resourceRecordAvailable(item)})),
    spaceDataset: binding.spaceDataset ? {...binding.spaceDataset, ...resourceRecordAvailable(binding.spaceDataset)} : null,
    spaceDatasets,
    spaceAlignByFloor: binding.spaceAlignByFloor || {},
    spaceAlignByBuilding: binding.spaceAlignByBuilding || {},
    spaceVisible: binding.spaceVisible !== false,
    spaceLabels: binding.spaceLabels !== false,
    updatedAt: binding.updatedAt || ''
  };
}
function clearResourceLinksStore() {
  return withResourceLinksLock(() => {
    const all = readResourceLinksFile(RESOURCE_LINKS_FILE, {strict: true});
    for (const binding of Object.values(all.bindings)) {
      if (binding && typeof binding === 'object') binding.drawings = [];
    }
    writeResourceLinksFileAtomic(RESOURCE_LINKS_FILE, all);
    // LOCAL_DRAWINGS_DIR 与图纸库是同一个目录：走同一套加锁清空，失败如实返回。
    return clearDrawingsStore();
  });
}
// 多开窗口会把它换成 ChromeAppProfile-2 / -3 …：
// 浏览器用户数据目录不能被两个进程共用，多开必须各占一个目录。
let PROFILE_DIR = path.join(APP_DIR, 'ChromeAppProfile');
let activeSessions = 0;
let zeroSince = 0;
let closing = false;
let projectDb = null;
let projectDbPath = '';
let projectName = '';

function sendText(res, text, type = 'text/plain; charset=utf-8', status = 200) {
  res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store'});
  res.end(text);
}
function sendAsset(res, bytes, type) {
  res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': bytes.length});
  res.end(bytes);
}

const PROJECT_SCHEMA = `
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=DELETE;
CREATE TABLE IF NOT EXISTS project(
  id INTEGER PRIMARY KEY CHECK(id=1),
  project_name TEXT NOT NULL,
  format_version INTEGER NOT NULL,
  app_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS points(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  floor TEXT NOT NULL,
  room TEXT,
  x REAL NULL,
  y REAL NULL,
  source TEXT,
  note TEXT,
  color TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  CHECK((x IS NULL AND y IS NULL) OR (x IS NOT NULL AND y IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS points_floor_idx ON points(floor);
CREATE INDEX IF NOT EXISTS points_room_idx ON points(room);
CREATE TABLE IF NOT EXISTS images(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  original_format TEXT NOT NULL DEFAULT '',
  sha256 TEXT NOT NULL,
  original_blob BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS images_sha256_idx ON images(sha256);
CREATE TABLE IF NOT EXISTS image_floor_map(
  image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  floor TEXT NOT NULL,
  PRIMARY KEY(image_id,floor)
);
CREATE INDEX IF NOT EXISTS image_floor_map_floor_idx ON image_floor_map(floor);
CREATE TABLE IF NOT EXISTS shared_floor_groups(
  group_id INTEGER NOT NULL,
  floor TEXT NOT NULL,
  image_id INTEGER NOT NULL REFERENCES images(id) ON DELETE CASCADE,
  PRIMARY KEY(group_id,floor)
);
CREATE TABLE IF NOT EXISTS view_state(
  id INTEGER PRIMARY KEY CHECK(id=1),
  floor_mode TEXT NOT NULL DEFAULT 'floor',
  current_floor TEXT NOT NULL DEFAULT 'all',
  rotation REAL NOT NULL DEFAULT 0,
  camera_x REAL NOT NULL DEFAULT 0,
  camera_y REAL NOT NULL DEFAULT 0,
  zoom REAL NOT NULL DEFAULT 1,
  coord_mode TEXT NOT NULL DEFAULT 'pixel',
  point_radius REAL NOT NULL DEFAULT 8,
  brightness REAL NOT NULL DEFAULT 100,
  shared_link_enabled INTEGER NOT NULL DEFAULT 0,
  auto_fit INTEGER NOT NULL DEFAULT 1,
  source_width INTEGER NOT NULL DEFAULT 0,
  source_height INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS calibration(
  id INTEGER PRIMARY KEY CHECK(id=1),
  type TEXT NOT NULL,
  ax REAL NOT NULL,
  bx REAL NOT NULL,
  tx REAL NOT NULL,
  ay REAL NOT NULL,
  by REAL NOT NULL,
  ty REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
PRAGMA user_version=1;`;

function sqliteUnavailable() {
  if (!DatabaseSync) throw new Error('当前 Node.js 不支持 node:sqlite，请安装 Node.js 22+ 或使用 Go 编译版');
}
function projectNow() { return new Date().toISOString(); }
function projectTempPath() {
  // Windows 上 node:sqlite 对包含中文的目录偶发返回 SQLITE_CANTOPEN；
  // 会话库放到系统临时目录，最终导出的 .xyproj 仍由用户选择保存位置。
  return path.join(os.tmpdir(), `xyproj-session-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.xyproj`);
}
function closeProjectDb() {
  if (projectDb) { try { projectDb.close(); } catch (_) {} }
  projectDb = null;
  if (projectDbPath) { try { fs.unlinkSync(projectDbPath); } catch (_) {} }
  projectDbPath = '';
  projectName = '';
}
function requireProjectDb() { sqliteUnavailable(); if (!projectDb) throw new Error('当前没有打开的工程'); return projectDb; }
function projectCoordinate(value, pointId, axis) {
  if (value == null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('点位 ' + pointId + ' 的 ' + axis + ' 坐标必须是有限数值');
  if (typeof value === 'string' && !value.trim()) throw new Error('点位 ' + pointId + ' 的 ' + axis + ' 坐标必须是有限数值');
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error('点位 ' + pointId + ' 的 ' + axis + ' 坐标必须是有限数值');
  return number;
}
function projectNormalizeFilename(name) {
  let value = path.basename(String(name || '').trim()).replace(/[\\/:*?"<>|]+/g, '_').replace(/[\u0000-\u001f\u007f]+/g, '_');
  if (!value) value = '点位项目.xyproj';
  if (!/\.xyproj$/i.test(value)) value = value.replace(/\.[^.]+$/, '') + '.xyproj';
  return value;
}
function projectContentDisposition(name) {
  const normalized = projectNormalizeFilename(name);
  const fallback = normalized.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'project.xyproj';
  const encoded = encodeURIComponent(normalized).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
function projectConfigure(db) { db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE;'); }
function projectCreate(name) {
  sqliteUnavailable();
  const oldDb = projectDb, oldPath = projectDbPath, oldName = projectName;
  const tempPath = projectTempPath();
  let db;
  try {
    db = new DatabaseSync(tempPath); db.exec(PROJECT_SCHEMA);
    const value = String(name || '').trim() || '未命名项目', stamp = projectNow();
    db.prepare('INSERT INTO project(id,project_name,format_version,app_version,created_at,updated_at) VALUES(1,?,?,?,?,?)').run(value, 1, VERSION, stamp, stamp);
    db.prepare("INSERT INTO view_state(id,floor_mode,current_floor,rotation,camera_x,camera_y,zoom,coord_mode,point_radius,brightness,shared_link_enabled,source_width,source_height) VALUES(1,'floor','all',0,0,0,1,'pixel',8,100,0,0,0)").run();
    projectDb = db; projectDbPath = tempPath; projectName = value;
    const snap = projectSnapshot();
    if (oldDb) { try { oldDb.close(); } catch (_) {} }
    if (oldPath) { try { fs.unlinkSync(oldPath); } catch (_) {} }
    return snap;
  } catch (error) {
    try { db?.close(); } catch (_) {} try { fs.unlinkSync(tempPath); } catch (_) {}
    projectDb = oldDb; projectDbPath = oldPath; projectName = oldName;
    throw error;
  }
}
function projectValidate(db) {
  const version = Number(db.prepare('PRAGMA user_version').get().user_version || 0);
  if (version !== 1) throw new Error(`不支持的 xyproj schema 版本：${version}`);
  const row = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('project','points','images','image_floor_map','shared_floor_groups','view_state','calibration','metadata')").get();
  if (Number(row?.count) !== 8) throw new Error('工程缺少必要的 SQLite 表');
  const hasAutoFit = Number(db.prepare("SELECT COUNT(*) AS count FROM pragma_table_info('view_state') WHERE name='auto_fit'").get()?.count || 0);
  if (!hasAutoFit) db.exec('ALTER TABLE view_state ADD COLUMN auto_fit INTEGER NOT NULL DEFAULT 1');
  const hasFloorMode = Number(db.prepare("SELECT COUNT(*) AS count FROM pragma_table_info('view_state') WHERE name='floor_mode'").get()?.count || 0);
  if (!hasFloorMode) db.exec("ALTER TABLE view_state ADD COLUMN floor_mode TEXT NOT NULL DEFAULT 'floor'");
  if (!db.prepare('SELECT id FROM project WHERE id=1').get()) throw new Error('工程缺少主 project 记录');
}
function projectOpenBytes(bytes, name) {
  sqliteUnavailable();
  if (!Buffer.isBuffer(bytes) || bytes.length < 16) throw new Error('项目文件过小，不是有效的 SQLite 工程');
  const oldDb = projectDb, oldPath = projectDbPath, oldName = projectName, tempPath = projectTempPath();
  let db;
  try {
    fs.writeFileSync(tempPath, bytes); db = new DatabaseSync(tempPath); projectConfigure(db); projectValidate(db);
    projectDb = db; projectDbPath = tempPath; projectName = String(name || '').trim();
    const snap = projectSnapshot(); if (!projectName) projectName = snap.projectName;
    if (oldDb) { try { oldDb.close(); } catch (_) {} } if (oldPath) { try { fs.unlinkSync(oldPath); } catch (_) {} }
    return snap;
  } catch (error) {
    try { db?.close(); } catch (_) {} try { fs.unlinkSync(tempPath); } catch (_) {}
    projectDb = oldDb; projectDbPath = oldPath; projectName = oldName;
    throw error;
  }
}
function projectSnapshot() {
  const db = requireProjectDb();
  const p = db.prepare('SELECT project_name,format_version,app_version,created_at,updated_at FROM project WHERE id=1').get();
  if (!p) throw new Error('工程缺少主 project 记录');
  const points = db.prepare('SELECT id,name,floor,COALESCE(room,\'\') AS room,x,y,COALESCE(source,\'\') AS source,COALESCE(note,\'\') AS note,COALESCE(color,\'\') AS color,sort_order AS sortOrder FROM points ORDER BY sort_order,id').all().map(v => ({...v, x: v.x == null ? null : Number(v.x), y: v.y == null ? null : Number(v.y), sortOrder: Number(v.sortOrder)}));
  const maps = db.prepare('SELECT image_id AS imageId,floor FROM image_floor_map ORDER BY image_id,floor').all().map(v => ({imageId: Number(v.imageId), floor: String(v.floor)}));
  const imageFloors = new Map(); for (const item of maps) { const list = imageFloors.get(item.imageId) || []; list.push(item.floor); imageFloors.set(item.imageId, list); }
  const images = db.prepare('SELECT id,filename,width,height,original_format AS originalFormat,sha256,length(original_blob) AS size FROM images ORDER BY id').all().map(v => ({id: Number(v.id), filename: String(v.filename), width: Number(v.width), height: Number(v.height), originalFormat: String(v.originalFormat || ''), sha256: String(v.sha256), size: Number(v.size), floors: imageFloors.get(Number(v.id)) || []}));
  const groups = db.prepare('SELECT group_id AS groupId,floor,image_id AS imageId FROM shared_floor_groups ORDER BY group_id,floor').all().map(v => ({groupId: Number(v.groupId), floor: String(v.floor), imageId: Number(v.imageId)}));
  const v = db.prepare('SELECT floor_mode AS floorMode,current_floor AS currentFloor,rotation,camera_x AS cameraX,camera_y AS cameraY,zoom,coord_mode AS coordMode,point_radius AS pointRadius,brightness,shared_link_enabled AS sharedLinkEnabled,auto_fit AS autoFit,source_width AS sourceWidth,source_height AS sourceHeight FROM view_state WHERE id=1').get();
  const viewState = v ? {...v, rotation: Number(v.rotation), cameraX: Number(v.cameraX), cameraY: Number(v.cameraY), zoom: Number(v.zoom), pointRadius: Number(v.pointRadius), brightness: Number(v.brightness), sharedLinkEnabled: Number(v.sharedLinkEnabled) !== 0, autoFit: Number(v.autoFit) !== 0, sourceWidth: Number(v.sourceWidth), sourceHeight: Number(v.sourceHeight)} : null;
  const c = db.prepare('SELECT type,ax,bx,tx,ay,by,ty FROM calibration WHERE id=1').get();
  const calibration = c ? {...c, ax: Number(c.ax), bx: Number(c.bx), tx: Number(c.tx), ay: Number(c.ay), by: Number(c.by), ty: Number(c.ty)} : null;
  const sourceSize = viewState && viewState.sourceWidth > 0 && viewState.sourceHeight > 0 ? {w: viewState.sourceWidth, h: viewState.sourceHeight} : null;
  return {projectName: String(p.project_name), formatVersion: Number(p.format_version), appVersion: String(p.app_version), createdAt: String(p.created_at), updatedAt: String(p.updated_at), points, images, imageFloorMap: maps, sharedFloorGroups: groups, viewState, calibration, sourceSize};
}
function projectApplyPoints(body) {
  const db = requireProjectDb(); db.exec('BEGIN');
  try {
    const points = body && Array.isArray(body.points) ? body.points : null;
    const validate = p => {
      const id = String(p?.id || '').trim();
      if (!id) throw new Error('点位编号不能为空');
      if ((p.x == null) !== (p.y == null)) throw new Error('点位 ' + id + ' 的 X/Y 必须同时存在或同时为空');
      projectCoordinate(p.x, id, 'X');
      projectCoordinate(p.y, id, 'Y');
    };
    if (points) { points.forEach(validate); db.exec('DELETE FROM points'); const stmt = db.prepare('INSERT INTO points(id,name,floor,room,x,y,source,note,color,sort_order) VALUES(?,?,?,?,?,?,?,?,?,?)'); points.forEach((p, i) => { stmt.run(String(p.id), String(p.name || p.id), String(p.floor || ''), String(p.room || ''), p.x == null ? null : projectCoordinate(p.x, String(p.id), 'X'), p.y == null ? null : projectCoordinate(p.y, String(p.id), 'Y'), String(p.source || ''), String(p.note || ''), String(p.color || ''), Number(p.sortOrder ?? i)); }); }
    const updates = Array.isArray(body?.updates) ? body.updates : []; updates.forEach(validate); const up = db.prepare('INSERT INTO points(id,name,floor,room,x,y,source,note,color,sort_order) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,floor=excluded.floor,room=excluded.room,x=excluded.x,y=excluded.y,source=excluded.source,note=excluded.note,color=excluded.color,sort_order=excluded.sort_order'); updates.forEach((p, i) => { up.run(String(p.id), String(p.name || p.id), String(p.floor || ''), String(p.room || ''), p.x == null ? null : projectCoordinate(p.x, String(p.id), 'X'), p.y == null ? null : projectCoordinate(p.y, String(p.id), 'Y'), String(p.source || ''), String(p.note || ''), String(p.color || ''), Number(p.sortOrder ?? i)); });
    const del = db.prepare('DELETE FROM points WHERE id=?'); for (const id of Array.isArray(body?.deletes) ? body.deletes : []) if (String(id || '').trim()) del.run(String(id));
    db.prepare('UPDATE project SET updated_at=? WHERE id=1').run(projectNow()); db.exec('COMMIT');
  } catch (error) { try { db.exec('ROLLBACK'); } catch (_) {} throw error; }
}
function projectApplyState(body) {
  const db = requireProjectDb(); db.exec('BEGIN');
  try {
    const requestedName = String(body?.projectName || '').trim();
    const nextProjectName = requestedName || projectName;
    db.prepare('UPDATE project SET project_name=?,app_version=?,updated_at=? WHERE id=1').run(nextProjectName, VERSION, projectNow());
    db.exec('DELETE FROM image_floor_map'); const mapStmt = db.prepare('INSERT INTO image_floor_map(image_id,floor) VALUES(?,?)'); for (const item of Array.isArray(body?.imageFloorMap) ? body.imageFloorMap : []) if (Number(item?.imageId) > 0 && String(item?.floor || '').trim()) mapStmt.run(Number(item.imageId), String(item.floor));
    db.exec('DELETE FROM shared_floor_groups'); const groupStmt = db.prepare('INSERT INTO shared_floor_groups(group_id,floor,image_id) VALUES(?,?,?)'); for (const item of Array.isArray(body?.sharedFloorGroups) ? body.sharedFloorGroups : []) if (Number(item?.groupId) > 0 && Number(item?.imageId) > 0 && String(item?.floor || '').trim()) groupStmt.run(Number(item.groupId), String(item.floor), Number(item.imageId));
    db.exec('DELETE FROM images WHERE id NOT IN (SELECT image_id FROM image_floor_map)');
const v = body?.viewState; if (v) { db.prepare("INSERT INTO view_state(id,floor_mode,current_floor,rotation,camera_x,camera_y,zoom,coord_mode,point_radius,brightness,shared_link_enabled,auto_fit,source_width,source_height) VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET floor_mode=excluded.floor_mode,current_floor=excluded.current_floor,rotation=excluded.rotation,camera_x=excluded.camera_x,camera_y=excluded.camera_y,zoom=excluded.zoom,coord_mode=excluded.coord_mode,point_radius=excluded.point_radius,brightness=excluded.brightness,shared_link_enabled=excluded.shared_link_enabled,auto_fit=excluded.auto_fit,source_width=excluded.source_width,source_height=excluded.source_height").run(String(v.floorMode || 'floor'), String(v.currentFloor || 'all'), Number(v.rotation) || 0, Number(v.cameraX) || 0, Number(v.cameraY) || 0, Number(v.zoom) || 1, String(v.coordMode || 'pixel'), Number(v.pointRadius) || 8, Number(v.brightness) || 100, v.sharedLinkEnabled ? 1 : 0, v.autoFit === false ? 0 : 1, Number(v.sourceWidth) || 0, Number(v.sourceHeight) || 0); }
    db.exec('DELETE FROM calibration'); const c = body?.calibration; if (c) db.prepare('INSERT INTO calibration(id,type,ax,bx,tx,ay,by,ty) VALUES(1,?,?,?,?,?,?,?)').run(String(c.type || 'affine'), Number(c.ax) || 0, Number(c.bx) || 0, Number(c.tx) || 0, Number(c.ay) || 0, Number(c.by) || 0, Number(c.ty) || 0);
    db.exec('COMMIT');
    projectName = nextProjectName;
  } catch (error) { try { db.exec('ROLLBACK'); } catch (_) {} throw error; }
}
function projectPutImage(filename, format, width, height, bytes) {
  const db = requireProjectDb(), hash = crypto.createHash('sha256').update(bytes).digest('hex');
  const existing = db.prepare('SELECT id,filename,width,height,original_format AS originalFormat,length(original_blob) AS size FROM images WHERE sha256=? LIMIT 1').get(hash);
  if (existing) return {id: Number(existing.id), filename: String(existing.filename), width: Number(existing.width), height: Number(existing.height), originalFormat: String(existing.originalFormat || ''), sha256: hash, size: Number(existing.size)};
  const name = String(filename || '').trim() || 'image', fmt = String(format || '').trim(); const result = db.prepare('INSERT INTO images(filename,width,height,original_format,sha256,original_blob,created_at) VALUES(?,?,?,?,?,?,?)').run(name, Number(width) || 0, Number(height) || 0, fmt, hash, bytes, projectNow());
  const id = Number(result.lastInsertRowid); db.prepare('UPDATE project SET updated_at=? WHERE id=1').run(projectNow()); return {id, filename: name, width: Number(width) || 0, height: Number(height) || 0, originalFormat: fmt, sha256: hash, size: bytes.length};
}
function projectImageBlob(id) { const row = requireProjectDb().prepare('SELECT original_blob AS blob,original_format AS format FROM images WHERE id=?').get(Number(id)); if (!row) throw new Error('图片不存在'); return {blob: Buffer.from(row.blob), format: String(row.format || 'application/octet-stream')}; }
function projectExport() { const db = requireProjectDb(), check = db.prepare('PRAGMA quick_check').get(); if (String(check?.quick_check || '').toLowerCase() !== 'ok') throw new Error('SQLite 一致性检查失败'); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); return {bytes: fs.readFileSync(projectDbPath), name: projectNormalizeFilename(projectName)}; }
// maxBytes 每个调用点都该自己给：默认值只是兜底（原来默认 8GB，等于「不限」，一旦有接口漏给
// 就会吃满内存）。/api/project/open 要收整个工程库（含嵌入图片），所以它给到 1GB。
function readBody(req, maxBytes = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => { const chunks = []; let total = 0, done = false; req.on('data', chunk => { if (done) return; total += chunk.length; if (total > maxBytes) { done = true; reject(new Error('请求体过大')); req.destroy(); return; } chunks.push(chunk); }); req.on('end', () => { if (!done) resolve(Buffer.concat(chunks)); }); req.on('error', error => { if (!done) { done = true; reject(error); } }); });
}
// ---------- 图纸库（跨端口 / 跨窗口共享） ----------
function sendJSON(res, status, value) { const body = Buffer.from(JSON.stringify(value)); res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(body); }
function sendProjectError(res, status, error) { const body = String(error?.message || error || '未知错误'); res.writeHead(status, {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(body); }
function nativeFileRequestOrigin() {
  // 浏览器/收藏夹里用 localhost 打开时，同源请求的 Origin 是 http://localhost:<port>；
  // 只认 127.0.0.1 会把保存 / 导入 / 图纸库全部挡成 403。三种回环写法都放行，仍然是本机。
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`];
}
// 本地请求来源校验：必须带自定义头（浏览器跨站请求加不上这个头，且会先触发预检），
// 且 Origin 必须等于本机本端口。用于 /api/native-file/* 与 /api/project/*（后者会改/删工程数据）、/__shutdown。
// 背景：这些接口以前**没有任何校验**，用户浏览任意网页时，那个页面可以用表单或 text/plain 的简单请求
// 打到 127.0.0.1 的本地服务上（端口可枚举区间固定），把当前会话的工程点位清空、塞一份伪造工程库，
// 甚至直接把工具的服务关掉。/api/project/* 的 GET（图片字节、工程导出）保持开放：
// 跨站读不到响应体（没有 CORS 头），而图片是画布必须能直接取的。
function requireNativeFileRequest(req) {
  if (String(req.headers['x-xy-native-file'] || '') !== '1') throw new Error('缺少本地文件写入标记');
  // ★ 必须同时校验 Host：DNS rebinding 后页面仍是攻击者域名的「同源」，可以自由加自定义头，
  //   而同源 GET 通常不带 Origin —— 只看自定义头等于对 rebinding 完全不设防。
  requireLocalHost(req);
  const origin = String(req.headers.origin || '');
  if (origin && !nativeFileRequestOrigin().includes(origin)) throw new Error('本地文件写入来源不匹配');
}
// 只读接口（图片字节 / 工程导出）当前也由页面 fetch 调用，可以带自定义头；
// 二者仍保留 Host 校验作为第二道防线（rebinding 后 Host 是攻击者域名，直接 403）。
function requireLocalHost(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) throw new Error('本地请求来源不匹配');
}
// powershell.exe 默认是 DPI 不感知进程，直接弹 WinForms 对话框会被系统按位图拉伸，在高缩放下发糊，
// 必须在创建窗口前把进程设为 PerMonitorV2。所有 P/Invoke 合并进一个类型：每次
// Add-Type -TypeDefinition 都会调用一次 C# 编译器（实测约 180ms），拆成多个类会明显拖慢打开速度。
// 居中轮询必须放在 C# 里：用 PowerShell 脚本块做 WinForms Timer 的事件回调会在对话框关闭后卡住宿主，
// 导致请求永远得不到响应。这里全部用编译后的委托，PowerShell 只负责调用 Start/Stop。
const XY_DIALOG_TYPE = 'using System;using System.Runtime.InteropServices;using System.Text;public struct XyRect{public int Left;public int Top;public int Right;public int Bottom;}public static class XyDlgHost{[DllImport("user32.dll",SetLastError=true)]public static extern bool SetProcessDpiAwarenessContext(IntPtr value);[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out XyRect r);[DllImport("user32.dll")]public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);[DllImport("user32.dll")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);public delegate bool XyEnumProc(IntPtr h,IntPtr l);[DllImport("user32.dll")]public static extern bool EnumWindows(XyEnumProc cb,IntPtr l);[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);private static System.Windows.Forms.Timer xyTimer;private static IntPtr xyOwner=IntPtr.Zero;private static int xyTicks;public static int LastWidth=0;public static int LastHeight=0;public static void EnableDpi(){try{if(SetProcessDpiAwarenessContext(new IntPtr(-4)))return;}catch{}try{SetProcessDPIAware();}catch{}}public static IntPtr FindOwnDialog(){uint me=(uint)System.Diagnostics.Process.GetCurrentProcess().Id;IntPtr found=IntPtr.Zero;EnumWindows(delegate(IntPtr h,IntPtr l){if(!IsWindowVisible(h))return true;uint pid;GetWindowThreadProcessId(h,out pid);if(pid!=me)return true;StringBuilder cls=new StringBuilder(64);GetClassName(h,cls,64);if(cls.ToString()!="#32770")return true;found=h;return false;},IntPtr.Zero);return found;}public static void PositionOwner(IntPtr handle,int defaultWidth,int defaultHeight){int w=LastWidth>0?LastWidth:defaultWidth;int h=LastHeight>0?LastHeight:defaultHeight;System.Drawing.Rectangle area=System.Windows.Forms.Screen.FromHandle(handle).WorkingArea;int x=area.Left+(area.Width-w)/2;int y=area.Top+(area.Height-h)/2;SetWindowPos(handle,new IntPtr(-1),x,y,0,0,0x0001|0x0010);}public static void StartCentering(IntPtr handle){StopCentering();xyOwner=handle;xyTicks=0;xyTimer=new System.Windows.Forms.Timer();xyTimer.Interval=20;xyTimer.Tick+=delegate(object sender,EventArgs e){try{xyTicks++;if(xyTicks>150){StopCentering();return;}IntPtr dlg=FindOwnDialog();if(dlg==IntPtr.Zero)return;XyRect rc;if(!GetWindowRect(dlg,out rc))return;int w=rc.Right-rc.Left;int h=rc.Bottom-rc.Top;if(w<200||h<200)return;LastWidth=w;LastHeight=h;System.Drawing.Rectangle area=System.Windows.Forms.Screen.FromHandle(xyOwner).WorkingArea;int x=area.Left+(area.Width-w)/2;int y=area.Top+(area.Height-h)/2;if(rc.Left!=x||rc.Top!=y)SetWindowPos(dlg,IntPtr.Zero,x,y,0,0,0x0001|0x0004|0x0010);else StopCentering();}catch{try{StopCentering();}catch{}}};xyTimer.Start();}public static void StopCentering(){if(xyTimer!=null){try{xyTimer.Stop();}catch{}try{xyTimer.Dispose();}catch{}xyTimer=null;}}}';
const XY_DIALOG_DEFAULT_WIDTH = 1200, XY_DIALOG_DEFAULT_HEIGHT = 900;
// WinForms 对 Form 有系统级最小尺寸下限（实测本机 202x56），`Size(1,1)` 会被顶掉，
// Show() 出来的 owner 就是一个可见的灰色小框。这里只创建窗口句柄、绝不 Show()：
// 不存在可见窗口，同时仍以 TOPMOST 隐藏窗口作为文件对话框的 owner。
// 另外通用文件对话框会落在 owner 的左上角，所以 owner 要预置到“对话框居中后应有的左上角”。
function dialogPreludeLines() {
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -TypeDefinition \'' + XY_DIALOG_TYPE + '\' -ReferencedAssemblies System.Windows.Forms,System.Drawing',
    '[XyDlgHost]::EnableDpi()',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.Text = "可视化点位编辑器"',
    '$owner.ShowInTaskbar = $false',
    '$owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
    '$owner.Size = New-Object System.Drawing.Size(1, 1)',
    '$owner.TopMost = $true',
    '$owner.Opacity = 0',
    '$ownerHandle = $owner.Handle',
    '[XyDlgHost]::PositionOwner($ownerHandle, ' + XY_DIALOG_DEFAULT_WIDTH + ', ' + XY_DIALOG_DEFAULT_HEIGHT + ')'
  ];
}
// 常驻对话框进程：PowerShell 启动 + C# 编译只需付一次，之后每次打开只花弹出系统对话框的时间。
function dialogHostScript() {
  return dialogPreludeLines().concat([
    '[Console]::InputEncoding = [Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '$out = [Console]::Out',
    '$out.WriteLine("READY")',
    '$out.Flush()',
    'while ($true) {',
    '  $line = [Console]::In.ReadLine()',
    '  if ($null -eq $line) { break }',
    '  if ($line -eq "QUIT") { break }',
    '  $parts = $line.Split([char]9, 6)',
    '  if ($parts.Length -lt 3) { continue }',
  '  $id = $parts[0]; $kind = $parts[1]; $title = ""; $suggested = ""; $fmt = "csv"; $dir = ""',
  '  try { $title = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2])) } catch { $title = "" }',
  '  if ($parts.Length -ge 4 -and $parts[3].Length -gt 0) { try { $suggested = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[3])) } catch { $suggested = "" } }',
  '  if ($parts.Length -ge 5 -and $parts[4].Length -gt 0) { $fmt = $parts[4].Trim() }',
  // 第 6 段是「上次用过的目录」：数据表 / 底图 / 空间数据集各记各的，由 Node 侧按 kind 查表后传进来。
  '  if ($parts.Length -ge 6 -and $parts[5].Length -gt 0) { try { $dir = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[5])) } catch { $dir = "" } }',
    '  [XyDlgHost]::PositionOwner($ownerHandle, ' + XY_DIALOG_DEFAULT_WIDTH + ', ' + XY_DIALOG_DEFAULT_HEIGHT + ')',
    '  if ($kind -eq "save") {',
    '    $dlg = New-Object System.Windows.Forms.SaveFileDialog',
    // 另存为的格式由请求方指定：表格来源要存 .xlsx，工程要存 .xyproj/.xyp，
    // 沿用 CSV 过滤器会把扩展名改错。
    '    if ($fmt -eq "xlsx") { $dlg.Filter = "Excel 工作簿 (*.xlsx)|*.xlsx|所有文件 (*.*)|*.*"; $dlg.DefaultExt = "xlsx" }',
    '    elseif ($fmt -eq "project") { $dlg.Filter = "可视化点位编辑器工程 (*.xyproj)|*.xyproj|所有文件 (*.*)|*.*"; $dlg.DefaultExt = "xyproj" }',
    '    elseif ($fmt -eq "json") { $dlg.Filter = "JSON 工程 (*.json)|*.json|所有文件 (*.*)|*.*"; $dlg.DefaultExt = "json" }',
    '    elseif ($fmt -eq "xyp") { $dlg.Filter = "旧版工程 (*.xyp)|*.xyp|所有文件 (*.*)|*.*"; $dlg.DefaultExt = "xyp" }',
    '    else { $dlg.Filter = "CSV 点位数据 (*.csv)|*.csv|所有文件 (*.*)|*.*"; $dlg.DefaultExt = "csv" }',
    '    $dlg.AddExtension = $true',
    '    $dlg.OverwritePrompt = $true',
    '    if ($suggested.Length -gt 0) { $dlg.FileName = $suggested }',
    '  } elseif ($kind -eq "open-drawings") {',
    '    $dlg = New-Object System.Windows.Forms.OpenFileDialog',
    '    $dlg.Filter = "图片 (*.png;*.jpg;*.jpeg;*.webp)|*.png;*.jpg;*.jpeg;*.webp|所有文件 (*.*)|*.*"',
    '    $dlg.Multiselect = $true',
    '    $dlg.CheckFileExists = $true',
    '  } elseif ($kind -eq "open-space") {',
    '    $dlg = New-Object System.Windows.Forms.OpenFileDialog',
    '    $dlg.Filter = "空间数据集 JSON (*.json)|*.json|所有文件 (*.*)|*.*"',
    '    $dlg.Multiselect = $false',
    '    $dlg.CheckFileExists = $true',
    '  } else {',
    '    $dlg = New-Object System.Windows.Forms.OpenFileDialog',
    '    $dlg.Filter = "点位数据 (*.csv;*.xlsx;*.json)|*.csv;*.xlsx;*.json|CSV 点位数据 (*.csv)|*.csv|Excel 工作簿 (*.xlsx)|*.xlsx|JSON 点位数据 (*.json)|*.json|所有文件 (*.*)|*.*"',
    '    $dlg.Multiselect = $false',
    '    $dlg.CheckFileExists = $true',
    '  }',
    '  $dlg.Title = $title',
    // InitialDirectory 必须在 ShowDialog 之前设；目录不存在就不设，交给系统默认位置。
    '  if ($dir.Length -gt 0 -and (Test-Path -LiteralPath $dir -PathType Container)) { $dlg.InitialDirectory = $dir }',
    '  $dlg.RestoreDirectory = $true',
    '  [XyDlgHost]::StartCentering($ownerHandle)',
    '  try {',
    '    if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {',
    '      if ($kind -eq "open-drawings") { $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($dlg.FileNames -join [char]0))); $out.WriteLine("R" + [char]9 + $id + [char]9 + "OK" + [char]9 + "B64:" + $payload) }',
    '      else { $out.WriteLine("R" + [char]9 + $id + [char]9 + "OK" + [char]9 + $dlg.FileName) }',
    '    }',
    '    else { $out.WriteLine("R" + [char]9 + $id + [char]9 + "CANCEL") }',
    '  } finally { [XyDlgHost]::StopCentering(); $dlg.Dispose() }',
    '  $out.Flush()',
    '}',
    '$owner.Dispose()'
  ]).join('\r\n');
}
let dialogHost = null, dialogHostPromise = null, dialogSeq = 0, pendingDialogKill = null;
function stopDialogHost() {
  const host = dialogHost;
  dialogHost = null; dialogHostPromise = null;
  if (!host) return;
  // 进程可能在 250ms 内就退出：把子进程记到模块变量上，交给 process.on('exit') 同步杀掉，
  // 否则 server.close 回调先 process.exit，取消 unref 后的定时器也来不及执行，对话框会留在桌面上。
  pendingDialogKill = host.child;
  for (const waiter of host.waiters.values()) waiter.reject(new Error('文件对话框已关闭'));
  host.waiters.clear();
  try { host.child.stdin.write('QUIT\n'); } catch (_) {}
  // 不 unref：关闭时 server.close 的回调可能立刻 process.exit，unref 的定时器就永远不执行。
  // 保留这一下 250ms 让 QUIT 有机会被读到；真来不及则由 exit 钩子兜底。
  setTimeout(() => { try { host.child.kill(); } catch (_) {} pendingDialogKill = null; }, 250);
}
function handleDialogHostLine(host, line) {
  const parts = line.split('\t');
  if (parts.length < 3 || parts[0] !== 'R') return;
  const waiter = host.waiters.get(parts[1]);
  if (!waiter) return;
  host.waiters.delete(parts[1]);
  waiter.resolve({status: parts[2], path: parts.slice(3).join('\t')});
}
function ensureDialogHost() {
  if (dialogHost && dialogHost.ready) return Promise.resolve(dialogHost);
  if (dialogHostPromise) return dialogHostPromise;
  dialogHostPromise = new Promise((resolve, reject) => {
    const encoded = Buffer.from(dialogHostScript(), 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    const host = {child, ready: false, waiters: new Map(), buffer: '', stderr: ''};
    let settled = false;
    const fail = error => {
      if (dialogHost === host) { dialogHost = null; dialogHostPromise = null; }
      for (const waiter of host.waiters.values()) waiter.reject(error);
      host.waiters.clear();
      if (!settled) { settled = true; reject(error); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      host.buffer += chunk;
      for (let index = host.buffer.indexOf('\n'); index >= 0; index = host.buffer.indexOf('\n')) {
        const line = host.buffer.slice(0, index).replace(/\r$/, '');
        host.buffer = host.buffer.slice(index + 1);
        if (line === 'READY') { host.ready = true; if (!settled) { settled = true; resolve(host); } }
        else handleDialogHostLine(host, line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { host.stderr = (host.stderr + chunk).slice(-2000); });
    child.on('error', error => fail(error));
    child.on('exit', () => fail(new Error(host.stderr.trim() || '文件对话框进程已退出')));
    dialogHost = host;
  });
  return dialogHostPromise;
}
// 请求与响应都走同一行协议，title/suggested 含中文，用 Base64 传避免 stdin 代码页不一致导致乱码。
// kind → 记忆目录的槽位：数据表 / 楼层底图 / 空间数据集各记各的，互不覆盖。
const DIALOG_DIR_SLOTS = {'open': 'data', 'open-drawings': 'drawings', 'open-space': 'space'};
function readDialogDirs() {
  try {
    const value = JSON.parse(fs.readFileSync(DIALOG_DIRS_FILE, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (_) { return {}; }
}
function lastDialogDir(kind) {
  const slot = DIALOG_DIR_SLOTS[kind];
  if (!slot) return '';
  const dir = String(readDialogDirs()[slot] || '');
  if (!dir) return '';
  // 目录被删/被移走时不要硬塞给对话框（Windows 会静默退回到默认位置，表现像没记住）。
  try { return fs.statSync(dir).isDirectory() ? dir : ''; } catch (_) { return ''; }
}
function rememberDialogDir(kind, pickedPath) {
  const slot = DIALOG_DIR_SLOTS[kind];
  const raw = String(pickedPath || '');
  if (!slot || !raw) return;
  const dir = path.dirname(raw);
  if (!dir || dir === raw) return;
  const all = readDialogDirs();
  if (all[slot] === dir) return;
  all[slot] = dir;
  // 与资源关联记录同一套原子写（临时文件 + rename），多开窗口并发写不会写坏。
  try { writeResourceLinksFileAtomic(DIALOG_DIRS_FILE, all); } catch (_) {}
}
async function dialogRequest(kind, title, suggestedName, format, initialDir) {
  const host = await ensureDialogHost();
  const id = String(++dialogSeq);
  const b64 = value => Buffer.from(String(value || ''), 'utf8').toString('base64');
  const fmt = ['csv', 'xlsx', 'json', 'project', 'xyp'].includes(format) ? format : 'csv';
  const dir = initialDir === undefined ? lastDialogDir(kind) : String(initialDir || '');
  const request = [id, kind, b64(title), b64(suggestedName), fmt, b64(dir)].join('\t');
  const result = await new Promise((resolve, reject) => {
    host.waiters.set(id, {resolve, reject});
    try { host.child.stdin.write(request + '\n', 'utf8'); }
    catch (error) { host.waiters.delete(id); reject(error); }
  });
  try {
    if (result && result.status === 'OK') {
      let picked = String(result.path || '');
      if (picked.startsWith('B64:')) picked = Buffer.from(picked.slice(4), 'base64').toString('utf8').split('\u0000').filter(Boolean)[0] || '';
      if (picked) rememberDialogDir(kind, picked);
    }
  } catch (_) {}
  return result;
}
function nativeFileSignature(filePath) {
  const stat = fs.statSync(filePath);
  return {size: Number(stat.size) || 0, lastModified: Number(stat.mtimeMs) || 0, hash: crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')};
}
// 只取「大小 + 修改时间」，不读文件内容 —— 给前端的「表格被外部改了没」轮询用。
// 内容一致性仍由前端的 sha256 指纹判断；这里只做极轻的一次系统调用。
// 同步小睡：Windows 上文件被短暂占用时重试前要等一下，而这里整段是同步代码。
function sleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) { }
}
function nativeFileStat(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return {size: Number(stat.size) || 0, lastModified: Number(stat.mtimeMs) || 0, missing: false};
  } catch (_) {
    return {size: 0, lastModified: 0, missing: true};
  }
}
function registerNativeFile(filePath, options) {
  const raw = String(filePath || '').trim();
  if (!raw) throw new Error('没有选择文件');
  const absolute = path.resolve(raw);
  const exists = fs.existsSync(absolute);
  if (!exists && !options?.allowCreate) throw new Error('所选文件不存在');
  const signature = exists ? nativeFileSignature(absolute) : {size: 0, lastModified: 0, hash: ''};
  const token = crypto.randomUUID();
  const entry = {token, path: absolute, name: path.basename(absolute), exists, size: signature.size, lastModified: signature.lastModified, hash: signature.hash, expiresAt: Date.now() + NATIVE_FILE_SESSION_TTL};
  nativeFileSessions.set(token, entry);
  // 只有「导入时选择的文件」才算 lastNativeCsvToken；另存为也算注册，但把 last 指到副本会让
  // 「上次导入的 CSV 已被移动/删除」这类回绑语义错位。
  if (!options?.allowCreate) lastNativeCsvToken = token;
  const now = Date.now();
  for (const [key, item] of nativeFileSessions) if (item.expiresAt < now) nativeFileSessions.delete(key);
  return {token, name: entry.name, size: entry.size, lastModified: entry.lastModified, sourceKey: resourceSourceKey(entry.path)};
}
function requireNativeFileSession(token) {
  const key = String(token || '').trim();
  const entry = nativeFileSessions.get(key);
  if (!entry) throw new Error('文件会话已失效，请重新选择 CSV');
  if (entry.expiresAt < Date.now()) { nativeFileSessions.delete(key); throw new Error('文件会话已过期，请重新选择 CSV'); }
  // 每次成功使用都续期：编辑器跨天开着时，12 小时前导入的文件不应该突然就存不了。
  entry.expiresAt = Date.now() + NATIVE_FILE_SESSION_TTL;
  return entry;
}
function readNativeFileBytes(token) {
  const entry = requireNativeFileSession(token);
  const signature = nativeFileSignature(entry.path);
  entry.exists = true; entry.size = signature.size; entry.lastModified = signature.lastModified; entry.hash = signature.hash;
  return fs.readFileSync(entry.path);
}
function lastNativeFile() {
  if (!lastNativeCsvToken) return null;
  const entry = requireNativeFileSession(lastNativeCsvToken);
  if (!fs.existsSync(entry.path)) throw new Error('上次导入的 CSV 已被移动或删除，请重新导入当前 CSV');
  return {token: entry.token, name: entry.name, size: entry.size, lastModified: entry.lastModified};
}
function nativeWriteLockPath(filePath) {
  const normalized = path.resolve(filePath).replace(/\\/g, '/').toLowerCase();
  const key = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
  return path.join(path.dirname(filePath), '.xyeditor-' + key + '.lock');
}
function withNativeWriteLock(filePath, task) {
  const lock = nativeWriteLockPath(filePath);
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd); fd = undefined;
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) {} }
    if (error?.code !== 'EEXIST') throw error;
    let stale = false;
    try {
      const lockStat = fs.statSync(lock);
      if (Date.now() - Number(lockStat.mtimeMs) < 30000) throw new Error('源文件正在被另一个编辑器窗口保存，请稍后重试');
      const pid = Number(String(fs.readFileSync(lock, 'utf8')).trim());
      if (!Number.isSafeInteger(pid) || pid <= 0) stale = true;
      else { try { process.kill(pid, 0); } catch (probeError) { stale = probeError?.code === 'ESRCH'; } }
      if (stale) { fs.rmSync(lock, {force: true}); fd = fs.openSync(lock, 'wx'); fs.writeSync(fd, String(process.pid)); fs.closeSync(fd); fd = undefined; }
    } catch (retryError) { if (retryError?.code !== 'EEXIST') throw retryError; }
    if (fd === undefined && !stale) throw new Error('源文件正在被另一个编辑器窗口保存，请稍后重试');
    if (fd === undefined && stale && fs.existsSync(lock)) {
      const owner = Number(String(fs.readFileSync(lock, 'utf8')).trim());
      if (owner !== process.pid) throw new Error('源文件正在被另一个编辑器窗口保存，请稍后重试');
    }
  }
  try { return task(); }
  finally { try { fs.rmSync(lock, {force: true}); } catch (_) {} }
}
function verifyNativeFileWriteBaseline(entry, expectedExists, expectedHash) {
  if (!expectedExists) {
    if (fs.existsSync(entry.path)) throw new Error('另存目标已被外部程序创建，请重新选择目标或重新保存，避免覆盖外部文件');
    return;
  }
  let current;
  try { current = nativeFileSignature(entry.path); }
  catch (_) { throw new Error('源文件已被移动或删除，请重新导入当前文件'); }
  if (current.hash !== expectedHash) { const error = new Error('源文件已被外部程序修改，请重新导入后再保存，避免覆盖他人更新'); error.code = 'XY_FILE_CONFLICT'; throw error; }
}
function writeNativeFileBytes(token, bytes, expectedBaseline = null) {
  const entry = requireNativeFileSession(token);
  const expectedExists = expectedBaseline ? expectedBaseline.exists : entry.exists;
  const expectedHash = expectedBaseline ? expectedBaseline.hash : entry.hash;
  return withNativeWriteLock(entry.path, () => {
  verifyNativeFileWriteBaseline(entry, expectedExists, expectedHash);
  const temp = path.join(path.dirname(entry.path), `.${path.basename(entry.path)}.xyeditor-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.writeFileSync(temp, bytes);
    verifyNativeFileWriteBaseline(entry, expectedExists, expectedHash);
    fs.renameSync(temp, entry.path);
  } catch (error) {
    // 外部改动冲突：这次内容不能写，临时文件也不该留在用户目录里。
    if (error?.code === 'XY_FILE_CONFLICT') { try { fs.unlinkSync(temp); } catch (_) {} throw error; }
    // ★ 原子替换失败时（Excel 锁着、杀软/DLP 驱动短暂占用）先**重试几次改名**，
    //   不要立刻退化成「把原文件截断再写」—— 那样中途失败（磁盘满、进程被杀、驱动拦写）会把用户的表写坏且无备份。
    // ★ 只有「临时文件确实写出来了」才走改名重试；如果连临时文件都创建失败（只读目录 / 无权限），
    //   重试一个不存在的文件没有意义，错误信息也不该声称「内容已保留在 temp」。
    if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code) && fs.existsSync(temp)) {
      let renamed = false;
      for (let attempt = 0; attempt < 6 && !renamed; attempt += 1) {
        try { verifyNativeFileWriteBaseline(entry, expectedExists, expectedHash); fs.renameSync(temp, entry.path); renamed = true; }
        catch (_) { sleepMs(120 + attempt * 180); }   // 同步等一小会儿再试（Windows 上这类占用通常几十~几百毫秒就释放）
      }
      if (!renamed) {
        try { verifyNativeFileWriteBaseline(entry, expectedExists, expectedHash); }
        catch (conflict) { try { fs.unlinkSync(temp); } catch (_) {} throw conflict; }
        throw new Error('源文件正被 Excel 或其他程序占用，请关闭后重试（待写入内容已保留在 ' + temp + '）');
      }
    } else {
      try { fs.unlinkSync(temp); } catch (_) {}
      if (error.code === 'ENOENT') throw new Error('源文件所在文件夹不存在或无法访问');
      throw new Error('源文件写入失败：' + (error.message || error));
    }
  }
  const signature = nativeFileSignature(entry.path);
  entry.exists = true; entry.size = signature.size; entry.lastModified = signature.lastModified; entry.hash = signature.hash;
  return {name: entry.name, size: signature.size, lastModified: signature.lastModified};
  });
}
async function pickNativeDataFile() {
  const result = await dialogRequest('open', '选择点位数据文件', '');
  return result.status === 'OK' && result.path ? registerNativeFile(result.path) : null;
}
// format: 'csv' | 'xlsx' | 'json' | 'project' | 'xyp' —— 决定原生保存对话框的过滤器与默认扩展名
// （另存为表格时必须给 xlsx；工程必须给 json/project/xyp，否则会被当成 CSV 命名）。
async function pickNativeSaveFile(suggestedName, format) {
  const fmt = ['csv', 'xlsx', 'json', 'project', 'xyp'].includes(format) ? format : 'csv';
  const fallback = fmt === 'json' ? '点位项目.json' : fmt === 'project' ? '点位项目.xyproj' : fmt === 'xyp' ? '点位项目.xyp' : fmt === 'xlsx' ? '点位数据.xlsx' : '点位XY数据.csv';
  const safeName = String(suggestedName || fallback).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || fallback;
  const title = fmt === 'json' ? '保存 JSON 工程' : fmt === 'project' ? '保存可视化点位编辑器工程' : fmt === 'xyp' ? '保存旧版工程' : fmt === 'xlsx' ? '另存为 Excel 工作簿' : '保存 CSV 点位数据';
  const result = await dialogRequest('save', title, safeName, fmt);
  return result.status === 'OK' && result.path ? registerNativeFile(result.path, {allowCreate: true}) : null;
}
function dialogResultPaths(result, multiple = false) {
  if (!result || result.status !== 'OK' || !result.path) return [];
  let paths = result.path;
  if (paths.startsWith('B64:')) {
    const text = Buffer.from(paths.slice(4), 'base64').toString('utf8');
    paths = text.split('\u0000').filter(Boolean);
  } else {
    paths = [paths];
  }
  return (multiple ? paths : paths.slice(0, 1)).map(value => path.resolve(value));
}
// 选中的资源要**立刻**写进当前数据表的关联记录，再让前端去读字节。
// 原因：/api/resources/content 是按「当前数据表的关联记录」定位文件的（resourceContentForToken），
// 而前端原本要等导入成功后才调 /api/resources/bind —— 首次导入底图时关联还不存在，
// 内容接口直接回「当前数据表没有关联资源」，底图和空间数据集都进不来（v1.74 的真实故障）。
async function pickNativeResourceRecords(kind, token, building = '') {
  const resourceKind = kind === 'space' ? 'space' : 'drawing';
  const result = await dialogRequest(
    resourceKind === 'space' ? 'open-space' : 'open-drawings',
    resourceKind === 'space' ? '选择空间数据集 JSON' : '选择楼层底图',
    '',
    'json',
  );
  const paths = dialogResultPaths(result, resourceKind !== 'space');
  if (!paths.length) return [];
  const records = paths.map(filePath => createResourceRecord(filePath, resourceKind, building));
  if (!token) return records;
  const dataEntry = requireNativeFileSession(token);
  const current = getResourceBinding(dataEntry.path).binding;
  if (resourceKind === 'space') {
    // 只写当前楼栋这一份（merge），不覆盖其他栋；spaceDataset 保留给旧版读取。
    const key = String(building || '').trim() || '__unassigned__';
    updateResourceBindingForToken(token, {
      spaceDatasets: {[key]: records[0] || null},
      spaceDataset: records[0] || null,
    });
  } else {
    const merged = new Map((Array.isArray(current?.drawings) ? current.drawings : []).map(item => [String(item?.id || ''), item]));
    for (const record of records) merged.set(record.id, record);
    updateResourceBindingForToken(token, {drawings: [...merged.values()]});
  }
  return records;
}
function updateResourceBindingForToken(token, patch) {
  const dataEntry = requireNativeFileSession(token);
  return withResourceLinksLock(() => {
    const all = readResourceLinksFile(RESOURCE_LINKS_FILE, {strict: true});
    const key = resourceSourceKey(dataEntry.path);
    const previous = all.bindings[key] || {};
    const drawings = (Array.isArray(patch.drawings) ? patch.drawings : (previous.drawings || []))
      .map(item => normalizeStoredResource(item, 'drawing'));
    const spaceRaw = patch.spaceDataset === undefined ? (previous.spaceDataset || null) : patch.spaceDataset;
    // 空间数据集按楼栋存：pick 是「只写当前栋」的 merge，bind 是「整份映射」的 replace。
    const normalizeSpaceMap = obj => Object.fromEntries(Object.entries(obj && typeof obj === 'object' ? obj : {})
      .map(([key, value]) => [key, value ? normalizeStoredResource(value, 'space') : null])
      .filter(([, value]) => value));
    const previousSpaceMap = normalizeSpaceMap(previous.spaceDatasets || {});
    const patchSpaceMap = patch.spaceDatasets && typeof patch.spaceDatasets === 'object' ? normalizeSpaceMap(patch.spaceDatasets) : null;
    const spaceDatasets = patchSpaceMap
      ? (patch.spaceDatasetsMode === 'replace' ? patchSpaceMap : {...previousSpaceMap, ...patchSpaceMap})
      : previousSpaceMap;
    const previousAlign = previous.spaceAlignByBuilding && typeof previous.spaceAlignByBuilding === 'object' ? previous.spaceAlignByBuilding : {};
    const patchAlign = patch.spaceAlignByBuilding && typeof patch.spaceAlignByBuilding === 'object' ? patch.spaceAlignByBuilding : null;
    const spaceAlignByBuilding = patchAlign
      ? (patch.spaceDatasetsMode === 'replace' ? patchAlign : {...previousAlign, ...patchAlign})
      : previousAlign;
    const next = {
      ...previous,
      dataPath: dataEntry.path,
      dataName: dataEntry.name,
      drawings,
      spaceDataset: spaceRaw ? normalizeStoredResource(spaceRaw, 'space') : null,
      spaceDatasets,
      spaceAlignByFloor: patch.spaceAlignByFloor && typeof patch.spaceAlignByFloor === 'object' ? patch.spaceAlignByFloor : (previous.spaceAlignByFloor || {}),
      spaceAlignByBuilding,
      spaceVisible: patch.spaceVisible === undefined ? previous.spaceVisible !== false : patch.spaceVisible !== false,
      spaceLabels: patch.spaceLabels === undefined ? previous.spaceLabels !== false : patch.spaceLabels !== false,
      updatedAt: new Date().toISOString(),
    };
    all.bindings[key] = next;
    writeResourceLinksFileAtomic(RESOURCE_LINKS_FILE, all);
    return resourceBindingView(next);
  });
}
function resourceContentForToken(token, kind, id) {
  const dataEntry = requireNativeFileSession(token);
  const {binding} = getResourceBinding(dataEntry.path);
  if (!binding) throw new Error('当前数据表没有关联资源');
  const list = kind === 'space'
    ? [...Object.values(binding.spaceDatasets && typeof binding.spaceDatasets === 'object' ? binding.spaceDatasets : {}).filter(Boolean), ...(binding.spaceDataset ? [binding.spaceDataset] : [])]
    : (Array.isArray(binding.drawings) ? binding.drawings : []);
  const record = list.find(item => String(item?.id || '') === String(id || ''));
  if (!record) throw new Error('资源记录不存在');
  if (record.path) {
    try {
      const bytes = fs.readFileSync(record.path);
      const stat = fs.statSync(record.path);
      const existingSnapshot = resourceSnapshotPath(kind, record.id);
      const snapshotPath = existingSnapshot || path.join(kind === 'space' ? LOCAL_SPACE_DIR : LOCAL_DRAWINGS_DIR, record.id + resourceExtension(record.path));
      try {
        fs.mkdirSync(path.dirname(snapshotPath), {recursive: true});
        fs.writeFileSync(snapshotPath, bytes);
      } catch (_) {}
      return {bytes, source: 'original', name: record.name || path.basename(record.path), type: resourceMime(record.path, kind), lastModified: Number(stat.mtimeMs) || 0};
    } catch (_) {}
  }
  const snapshot = resourceSnapshotPath(kind, record.id);
  if (!snapshot) throw new Error('原文件与本地副本均不可用');
  const stat = fs.statSync(snapshot);
  return {bytes: fs.readFileSync(snapshot), source: 'snapshot', name: record.name || path.basename(snapshot), type: resourceMime(snapshot, kind), lastModified: Number(stat.mtimeMs) || 0};
}

function requestPathAt(portValue, pathname, timeout = 400) {
  return new Promise(resolve => {
    let done = false;
    const finish = value => { if (done) return; done = true; clearTimeout(guard); resolve(value); };
    const req = http.get({host: '127.0.0.1', port: portValue, path: pathname, timeout}, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => finish({status: res.statusCode || 0, body}));
      // 对端在响应中途被销毁时 req 不一定会 error：必须自己兜 res 的 close/aborted/error，
      // 否则这个 Promise 永远 pending，启动流程会卡死（没有任何窗口和报错）。
      res.on('aborted', () => finish(null));
      res.on('error', () => finish(null));
      res.on('close', () => finish(null));
    });
    const guard = setTimeout(() => { try { req.destroy(); } catch (_) {} finish(null); }, timeout + 150);
    req.on('error', () => finish(null));
    req.on('timeout', () => { req.destroy(); finish(null); });
  });
}

function listenAt(server, portValue) {
  return new Promise((resolve, reject) => {
    const onListening = () => { cleanup(); resolve(); };
    const onError = error => { cleanup(); reject(error); };
    const cleanup = () => { server.removeListener('listening', onListening); server.removeListener('error', onError); };
    server.once('listening', onListening);
    server.once('error', onError);
    server.listen(portValue, '127.0.0.1');
  });
}

function browserCandidates() {
  const pf = process.env.ProgramFiles;
  const pf86 = process.env['ProgramFiles(x86)'];
  const local = process.env.LOCALAPPDATA;
  return [
    pf && path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    pf86 && path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    pf && path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
}

function findBrowser() {
  for (const candidate of browserCandidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch (_) {}
  }
  for (const name of ['chrome.exe', 'msedge.exe']) {
    try {
      const result = execFileSync('where', [name], {encoding: 'utf8', windowsHide: true}).trim().split(/\r?\n/)[0];
      if (result) return result;
    } catch (_) {}
  }
  return '';
}

function editorUrl() {
  return `http://127.0.0.1:${port}/?standalone=1&v=${encodeURIComponent(VERSION)}`;
}

function primaryWorkArea() {
  try {
    const script = '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Windows.Forms; $r=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; "{0},{1},{2},{3}" -f $r.Left,$r.Top,$r.Width,$r.Height';
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {encoding: 'utf8', windowsHide: true, timeout: 1500}).trim();
    const values = raw.split(',').map(Number);
    if (values.length !== 4 || values.some(value => !Number.isFinite(value))) return '';
    const [left, top, width, height] = values;
    return {left, top, width, height};
  } catch (_) {
    return null;
  }
}

function centeredWindowBounds(width = 1500, height = 900) {
  const area = primaryWorkArea();
  if (!area) return null;
  const left = Math.max(area.left, Math.round(area.left + (area.width - width) / 2));
  const top = Math.max(area.top, Math.round(area.top + (area.height - height) / 2));
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    maximized: false,
    work_area_left: area.left,
    work_area_top: area.top,
    work_area_right: area.left + area.width,
    work_area_bottom: area.top + area.height
  };
}

function centeredWindowPosition(width = 1500, height = 900) {
  const bounds = centeredWindowBounds(width, height);
  return bounds ? `--window-position=${bounds.left},${bounds.top}` : '';
}

function updatePlacement(placement, bounds) {
  if (!placement || typeof placement !== 'object' || Array.isArray(placement)) return false;
  Object.assign(placement, bounds);
  return true;
}

function prepareCenteredBrowserPreferences(width = 1500, height = 900) {
  const bounds = centeredWindowBounds(width, height);
  if (!bounds) return;
  const prefPath = path.join(PROFILE_DIR, 'Default', 'Preferences');
  if (!fs.existsSync(prefPath)) return;
  let tempPath = '';
  try {
    const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
    if (!prefs || typeof prefs !== 'object') return;
    if (!prefs.browser || typeof prefs.browser !== 'object' || Array.isArray(prefs.browser)) prefs.browser = {};
    if (!prefs.browser.window_placement || typeof prefs.browser.window_placement !== 'object' || Array.isArray(prefs.browser.window_placement)) {
      prefs.browser.window_placement = {};
    }
    updatePlacement(prefs.browser.window_placement, bounds);
    const appPlacement = prefs.browser.app_window_placement;
    // Chrome stores hosted app bounds as 127 -> 0 -> 0 -> 1_/. Update it when present;
    // this profile is dedicated to the editor, so unrelated browser profiles are untouched.
    if (appPlacement && typeof appPlacement === 'object') {
      const hostParts = ['127', '0', '0', '1_/'];
      let node = appPlacement;
      for (const key of hostParts) {
        if (!node || typeof node !== 'object') { node = null; break; }
        node = node[key];
      }
      updatePlacement(node, bounds);
    }
    tempPath = `${prefPath}.xy-center-${process.pid}-${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(prefs), 'utf8');
    fs.renameSync(tempPath, prefPath);
  } catch (_) {
    if (tempPath) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
    }
  }
}

function centerBrowserWindow() {
  if (NATIVE_MODE) return;
  if (!fs.existsSync(CENTER_WINDOW_SCRIPT)) return;
  try {
    const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CENTER_WINDOW_SCRIPT, '-TitlePrefix', `${VERSION}`, '-TimeoutMs', '15000'], {detached: true, stdio: 'ignore', windowsHide: true});
    helper.on('error', () => {});
    helper.unref();
  } catch (_) {}
}

// ---- 多开窗口的槽位 ----
// 每个多开窗口占一个 ChromeAppProfile-N。用「独占创建锁文件」占坑：
// 文件已存在即表示该槽位被占用；锁里写 PID，上次崩溃残留的锁可以靠
// 「PID 是否还在」判定并回收，不会永久占死一个槽位。
const MULTI_SLOT_MAX = 6;

function claimSlotLock(lockPath) {
  const write = () => {
    const fd = fs.openSync(lockPath, 'wx');
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
  };
  try {
    write();
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') return false;
  }
  try {
    const pid = Number(String(fs.readFileSync(lockPath, 'utf8')).trim());
    if (pid > 0) {
      try { process.kill(pid, 0); return false; }
      catch (_) { }
    }
    fs.unlinkSync(lockPath);
    write();
    return true;
  } catch (_) {
    return false;
  }
}

// 返回占到的槽位号；全部占满返回 0。
function acquireMultiProfile() {
  for (let slot = 2; slot <= MULTI_SLOT_MAX; slot++) {
    const dir = path.join(APP_DIR, 'ChromeAppProfile-' + slot);
    const lock = path.join(dir, '.xy-editor-slot');
    try {
      fs.mkdirSync(dir, {recursive: true});
    } catch (_) {
      continue;
    }
    if (!claimSlotLock(lock)) continue;
    PROFILE_DIR = dir;
    process.on('exit', () => { try { fs.unlinkSync(lock); } catch (_) {} });
    return slot;
  }
  return 0;
}

function openBrowser() {
  if (NATIVE_MODE) return;
  const url = editorUrl();
  const browser = findBrowser();
  if (!browser) {
    const fallback = spawn('cmd.exe', ['/c', 'start', '', url], {detached: true, stdio: 'ignore', windowsHide: true});
    fallback.on('error', () => {});
    fallback.unref();
    centerBrowserWindow();
    return;
  }
  fs.mkdirSync(PROFILE_DIR, {recursive: true});
  // Chrome remembers app bounds in the profile and may ignore command-line bounds.
  // Seed both stored placement records before creating the window.
  prepareCenteredBrowserPreferences();
  const args = [
    `--app=${url}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1500,900'
  ];
  const position = centeredWindowPosition();
  if (position) args.push(position);
  if (path.basename(browser).toLowerCase().includes('msedge')) args.push('--disable-features=msEdgeSidebarV2');
  const child = spawn(browser, args, {detached: true, stdio: 'ignore', windowsHide: true});
  child.on('error', () => {});
  child.unref();
  centerBrowserWindow();
}

function closeServer(server) {
  if (closing) return;
  closing = true;
  stopDialogHost();
  server.close(() => { closeProjectDb(); process.exit(0); });
  setTimeout(() => { closeProjectDb(); process.exit(0); }, 1200).unref();
}

async function start() {
  try {
    fs.mkdirSync(APP_DIR, {recursive: true});
    const server = http.createServer(async (req, res) => {
      try {
      // ★ URL 解析必须放在 try 里：`new URL('//', base)` 会抛 ERR_INVALID_URL，
      //   而 http.createServer 的 async 回调一旦 reject 就是未处理的 Promise 拒绝 ——
      //   Node 默认直接结束进程。实测任意网页用一个 <img src="http://127.0.0.1:48731//"> 就能打崩本地服务。
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      // ★ pathname 不会自动做 percent-decode，而图标文件名是中文：
      // 浏览器请求会把中文编成 %E5%8F%AF...，与 '/可视化点位编辑器.ico' 直接比较必然不相等，
      // 表现为图标路由静默失效、退回首页（favicon 一直是默认图标）。这里统一解码一次。
      // 畸形 % 序列按原样处理；其余路由都是纯 ASCII，解码后不受影响。
      let pathname = url.pathname;
      try { pathname = decodeURIComponent(pathname); } catch { }
      if (pathname === '/__xy_version') return sendText(res, VERSION);
      if (pathname === '/__reopen') {
        const reopened = activeSessions === 0;
        if (reopened) {
          zeroSince = 0;
          if (!NATIVE_MODE) openBrowser();
        }
        return sendJSON(res, 200, {ok: true, reopened, activeSessions});
      }
      if (pathname === '/__shutdown') {
        try { requireNativeFileRequest(req); } catch (error) { sendProjectError(res, 403, error); return; }
        sendText(res, 'ok');
        setImmediate(() => closeServer(server));
        return;
      }
      if (pathname === '/icon.svg' && ICON_SVG.length) return sendAsset(res, ICON_SVG, 'image/svg+xml; charset=utf-8');
      if (pathname === '/可视化点位编辑器.ico' && ICON_ICO.length) return sendAsset(res, ICON_ICO, 'image/x-icon');
      if (pathname === '/manifest.webmanifest' && MANIFEST.length) return sendAsset(res, MANIFEST, 'application/manifest+json; charset=utf-8');
      if (pathname === '/api/capabilities') return sendJSON(res, 200, {sqlite: !!DatabaseSync, schemaVersion: DatabaseSync ? 1 : 0, appVersion: VERSION, native: NATIVE_MODE, nativeFile: true});
      if (pathname === '/api/project/new') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);   // 见下：工程接口与原生文件接口用同一套来源校验
        const raw = await readBody(req, 16 * 1024 * 1024); let body = {}; if (raw.length) body = JSON.parse(raw.toString('utf8'));
        return sendJSON(res, 200, projectCreate(body.name));
      }
      if (pathname === '/api/project/open') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        // 打开工程要收整个 .xyproj（可能含大量嵌入图片），上限给到 1GB；仍不是「不限」。
        return sendJSON(res, 200, projectOpenBytes(await readBody(req, 1024 * 1024 * 1024), url.searchParams.get('name')));
      }
      if (pathname === '/api/project/points') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        projectApplyPoints(JSON.parse((await readBody(req, 16 * 1024 * 1024)).toString('utf8'))); return sendJSON(res, 200, {ok: true});
      }
      if (pathname === '/api/project/state') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        projectApplyState(JSON.parse((await readBody(req, 16 * 1024 * 1024)).toString('utf8'))); return sendJSON(res, 200, {ok: true});
      }
      if (pathname === '/api/project/image') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const bytes = await readBody(req, 256 * 1024 * 1024); return sendJSON(res, 200, projectPutImage(url.searchParams.get('filename'), url.searchParams.get('format'), Number(url.searchParams.get('width')), Number(url.searchParams.get('height')), bytes));
      }
      if (pathname.startsWith('/api/project/image/')) {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        // 画布用 fetch 取图（带得上自定义头），所以这条也只允许本地页面调用：
        // 不再让任意网页用 <img> 循环触发工程库读取。
        try { requireNativeFileRequest(req); } catch (error) { return sendProjectError(res, 403, error); }
        const id = Number(pathname.slice('/api/project/image/'.length)); if (!Number.isSafeInteger(id) || id <= 0) return sendProjectError(res, 400, new Error('无效的图片 ID'));
        const item = projectImageBlob(id);
        // 数据库里的 original_format 不可信：只回 image/*，其余按二进制流处理，避免被当成 HTML 解析。
        const type = /^image\//i.test(String(item.format || '')) ? item.format : 'application/octet-stream';
        res.writeHead(200, {'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Length': item.blob.length}); res.end(item.blob); return;
      }
      if (pathname === '/api/project/export') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        // 导出会做全库 quick_check 并读整份工程库，同样不能允许任意网页反复触发。
        try { requireNativeFileRequest(req); } catch (error) { return sendProjectError(res, 403, error); }
        const item = projectExport(); res.writeHead(200, {'Content-Type': 'application/vnd.sqlite3', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': projectContentDisposition(item.name), 'Cache-Control': 'no-store', 'Content-Length': item.bytes.length}); res.end(item.bytes); return;
      }
      if (pathname === '/api/native-file/pick') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        return sendJSON(res, 200, {ok: true, file: await pickNativeDataFile()});
      }
      if (pathname === '/api/native-file/save-pick') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const raw = await readBody(req, 1 * 1024 * 1024); let body = {}; if (raw.length) body = JSON.parse(raw.toString('utf8'));
        return sendJSON(res, 200, {ok: true, file: await pickNativeSaveFile(body.suggestedName, body.format)});
      }
      if (pathname === '/api/native-file/content') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const entry = requireNativeFileSession(url.searchParams.get('token'));
        const bytes = readNativeFileBytes(entry.token);
        res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': bytes.length, 'X-File-Name': encodeURIComponent(entry.name), 'X-File-Last-Modified': String(entry.lastModified)});
        return res.end(bytes);
      }
      if (pathname === '/api/native-file/stat') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const entry = requireNativeFileSession(url.searchParams.get('token'));
        const stat = nativeFileStat(entry.path);
        return sendJSON(res, 200, {ok: true, file: {token: entry.token, name: entry.name, size: stat.size, lastModified: stat.lastModified, missing: stat.missing}});
      }
      if (pathname === '/api/native-file/last') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        return sendJSON(res, 200, {ok: true, file: lastNativeFile()});
      }
      if (pathname === '/api/native-file/write') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const entry = requireNativeFileSession(url.searchParams.get('token'));
        const expectedBaseline = {exists: entry.exists, hash: entry.hash};
        const bytes = await readBody(req, 256 * 1024 * 1024);
        return sendJSON(res, 200, {ok: true, file: writeNativeFileBytes(entry.token, bytes, expectedBaseline)});
      }
      if (pathname === '/api/resources/pick') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const raw = await readBody(req, 1024 * 1024);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        // 先验会话：会话无效时不要弹出文件对话框，免得用户白选一堆图。
        if (body.token) requireNativeFileSession(body.token);
        return sendJSON(res, 200, {ok: true, files: await pickNativeResourceRecords(body.kind, body.token, body.building)});
      }
      if (pathname === '/api/resources/get') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const entry = requireNativeFileSession(url.searchParams.get('token'));
        const {key, binding} = getResourceBinding(entry.path);
        return sendJSON(res, 200, {ok: true, sourceKey: key, binding: resourceBindingView(binding)});
      }
      if (pathname === '/api/resources/bind') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const raw = await readBody(req, 4 * 1024 * 1024);
        const body = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        return sendJSON(res, 200, {ok: true, binding: updateResourceBindingForToken(body.token, body)});
      }
      if (pathname === '/api/resources/content') {
        if (req.method !== 'GET') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const kind = url.searchParams.get('kind') === 'space' ? 'space' : 'drawing';
        const item = resourceContentForToken(url.searchParams.get('token'), kind, url.searchParams.get('id'));
        res.writeHead(200, {
          'Content-Type': item.type,
          'Cache-Control': 'no-store',
          'Content-Length': item.bytes.length,
          'X-Resource-Name': encodeURIComponent(item.name || ''),
          'X-Resource-Source': item.source,
          'X-Resource-Last-Modified': String(item.lastModified || 0),
        });
        return res.end(item.bytes);
      }
      if (pathname === '/api/resources/clear') {
        if (req.method !== 'POST') return sendProjectError(res, 405, new Error('method not allowed'));
        requireNativeFileRequest(req);
        const cleared = clearResourceLinksStore();
        if (cleared.failed.length) return sendProjectError(res, 500, new Error('有 ' + cleared.failed.length + ' 个本地图纸文件删不掉（可能被其他程序占用）：' + cleared.failed.slice(0, 3).join('；')));
        return sendJSON(res, 200, {ok: true});
      }
      if (pathname === '/api/drawings/index') {
        if (req.method === "GET") { if (!requireDrawingsRequest(req, res)) return; return sendJSON(res, 200, { ok: true, list: readDrawingsIndex() }); }
        if (req.method === "POST") {
          if (!requireDrawingsRequest(req, res)) return;
          const raw = await readBody(req, 16 * 1024 * 1024);
          const body = raw.length ? JSON.parse(raw.toString("utf8")) : [];
          if (Array.isArray(body)) {
            writeDrawingsIndex(body);
            return sendJSON(res, 200, { ok: true, count: body.length });
          }
          if (!body || !Array.isArray(body.base) || !Array.isArray(body.list)) throw new Error('图纸索引更新内容不合法');
          const list = updateDrawingsIndex(body.base, body.list);
          return sendJSON(res, 200, { ok: true, count: list.length, list });
        }
        return sendProjectError(res, 405, new Error("method not allowed"));
      }
      if (pathname === '/api/drawings/save') {
        if (req.method !== "POST") return sendProjectError(res, 405, new Error("method not allowed"));
        if (!requireDrawingsRequest(req, res)) return;
        const id = drawingIdOf(url.searchParams.get("id"));
        const bytes = await readBody(req, 256 * 1024 * 1024);
        ensureDrawingsDir();
        const tmp = drawingFilePath(id) + ".tmp";
        fs.writeFileSync(tmp, bytes);
        fs.renameSync(tmp, drawingFilePath(id));
        return sendJSON(res, 200, { ok: true, id, size: bytes.length });
      }
      if (pathname === '/api/drawings/file') {
        if (req.method !== "GET") return sendProjectError(res, 405, new Error("method not allowed"));
        if (!requireDrawingsRequest(req, res)) return;
        let bytes;
        try { bytes = fs.readFileSync(drawingFilePath(url.searchParams.get("id"))); }
        catch (_) { return sendProjectError(res, 404, new Error("图纸记录不存在")); }
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", "Content-Length": bytes.length });
        return res.end(bytes);
      }
      if (pathname === '/api/drawings/remove') {
        if (req.method !== "POST") return sendProjectError(res, 405, new Error("method not allowed"));
        if (!requireDrawingsRequest(req, res)) return;
        const raw = await readBody(req, 1 * 1024 * 1024);
        const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        return sendJSON(res, 200, { ok: true, removed: removeUnreferencedDrawingFiles(body.ids) });
      }
      if (pathname === '/api/drawings/clear') {
        if (req.method !== "POST") return sendProjectError(res, 405, new Error("method not allowed"));
        if (!requireDrawingsRequest(req, res)) return;
        const cleared = clearDrawingsStore();
        if (cleared.failed.length) return sendProjectError(res, 500, new Error('有 ' + cleared.failed.length + ' 个本地图纸文件删不掉（可能被其他程序占用）：' + cleared.failed.slice(0, 3).join('；')));
        return sendJSON(res, 200, { ok: true });
      }
      if (pathname === '/__session') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy': "frame-ancestors 'none'"
        });
        activeSessions += 1;
        zeroSince = 0;
        res.write(`event: ready\ndata: ${VERSION}\n\n`);
        const timer = setInterval(() => {
          if (!res.write(': keepalive\n\n')) res.end();
        }, 5000);
        req.on('close', () => {
          clearInterval(timer);
          activeSessions = Math.max(0, activeSessions - 1);
          if (!activeSessions) zeroSince = Date.now();
        });
        return;
      }
      if (pathname !== '/') return sendText(res, 'Not Found', 'text/plain; charset=utf-8', 404);
      // 禁止被任意站点 iframe（点击劫持）——页面本身是本地编辑器，没有合法的嵌入场景。
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'"});
      return res.end(INDEX);
      } catch (error) {
        if (!res.writableEnded) {
          // 来源校验失败统一回 403（其余请求错误仍是 400），客户端和探针都能区分「没权限」与「请求不对」。
          const message = String(error?.message || error || '');
          const status = /缺少本地文件写入标记|本地请求来源不匹配|本地文件写入来源不匹配/.test(message) ? 403 : 400;
          sendProjectError(res, status, error);
        }
      }
    });
    let listening = false;
    for (const candidate of PORT_CANDIDATES) {
      port = candidate;
      try {
        await listenAt(server, candidate);
        listening = true;
        break;
      } catch (error) {
        // Windows 的保留端口段（Hyper-V/WSL/防火墙）返回的是 EACCES/EPERM，不是 EADDRINUSE；
        // 以前这里直接 throw，listen(0) 的兜底永远到不了，编辑器会完全起不来。
        if (!['EADDRINUSE', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        const existing = await requestPathAt(candidate, '/__xy_version');
        if (!NATIVE_MODE && !MULTI_MODE && existing && existing.status === 200 && existing.body.trim() === VERSION) {
          // 当前版本服务仍在时，交给现有服务判断窗口是否还活着；窗口已关闭则重新打开。
          prepareCenteredBrowserPreferences();
          await requestPathAt(candidate, '/__reopen');
          // 现有服务可能是旧进程，补跑一次当前版本的窗口定位脚本，避免复用窗口停在左上角。
          centerBrowserWindow();
          process.exit(0);
          return;
        }
        // 走到这里说明当前是原生模式或多开模式，不打算复用已有服务。
        // 同版本占用（另一个原生 / 多开窗口）和旧版本占用都会继续往后找端口，
        // 但原因不同，日志要分开写，否则排查时会被“旧版”误导。
        const runningVersion = existing && existing.status === 200 ? existing.body.trim() : '';
        if (runningVersion.startsWith('v1.') || runningVersion.startsWith('可视化点位编辑器-v1.')) {
          console.warn(runningVersion === VERSION
            ? `端口 ${candidate} 已被另一个 ${runningVersion} 编辑器占用，继续寻找可用端口。`
            : `检测到旧版 ${runningVersion} 占用端口 ${candidate}，继续寻找可用端口。`);
        }
      }
    }
    if (!listening) {
      port = 0;
      await listenAt(server, 0);
      const address = server.address();
      if (address && typeof address === 'object') port = address.port;
    }
    watchParentProcess();
    if (NATIVE_MODE) {
      // 原生壳通过这行取得实际端口；stdout 被 native_launcher.cs 重定向读取。
      process.stdout.write(`XY_EDITOR_READY ${editorUrl()}\n`);
    } else {
      if (MULTI_MODE) {
        const slot = acquireMultiProfile();
        if (!slot) {
          console.error('多开窗口已达上限（最多 ' + (MULTI_SLOT_MAX - 1) + ' 个）。请先关闭一个多开窗口再试。');
          closeServer(server);
          return;
        }
      }
      openBrowser();
      setInterval(() => {
        if (!activeSessions && zeroSince && Date.now() - zeroSince >= 8000) closeServer(server);
      }, 500).unref();
    }
    // 预热常驻对话框进程：把 PowerShell 启动和 C# 编译的开销放在窗口显示之后。
    // 推迟到 4s 是为了不和 WebView2 初始化/首屏加载抢 CPU 与磁盘 —— 这是「打开 exe 变慢」的主要竞争点之一。
    setTimeout(() => { void ensureDialogHost().catch(() => {}); }, 4000).unref();
  } catch (error) {
    console.error('启动失败：', error.message || error);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void start();
}

module.exports = {
  registerNativeFile,
  requireNativeFileSession,
  readNativeFileBytes,
  writeNativeFileBytes,
  lastNativeFile,
  dialogHostScript,
  dialogRequest,
  ensureDialogHost,
  stopDialogHost,
  handleDialogHostLine,
  resourceSourceKey,
  readResourceLinksFile,
  writeResourceLinksFileAtomic,
  createResourceRecord,
  updateResourceBindingForToken,
  resourceContentForToken,
  resourceRecordAvailable,
  normalizeStoredResource,
  resourceBindingView,
  readDialogDirs,
  lastDialogDir,
  rememberDialogDir
};
