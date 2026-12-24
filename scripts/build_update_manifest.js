const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function toPosix(value) {
  return String(value || '').replace(/\\/g, '/');
}

function safeRelativePath(value) {
  const text = toPosix(value).trim();
  if (!text || text.startsWith('/') || /^[A-Za-z]:/.test(text)) return false;
  const parts = text.split('/');
  return parts.every((part) => part && part !== '.' && part !== '..');
}

function assertInside(child, parent, label) {
  const root = path.resolve(parent) + path.sep;
  const resolved = path.resolve(child);
  if (resolved !== path.resolve(parent) && !resolved.startsWith(root)) {
    throw new Error(label + '路径越界：' + child);
  }
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFiles(root) {
  const out = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error('发布包不允许符号链接：' + full);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  }
  walk(root);
  return out.sort((a, b) => toPosix(path.relative(root, a)).localeCompare(toPosix(path.relative(root, b))));
}

function buildUpdateManifest(options) {
  const releaseDir = path.resolve(options?.releaseDir || '');
  const sourceRoot = path.resolve(options?.sourceRoot || path.dirname(path.dirname(releaseDir)));
  if (!fs.existsSync(releaseDir) || !fs.statSync(releaseDir).isDirectory()) {
    throw new Error('发布目录不存在：' + releaseDir);
  }
  const packageRelative = toPosix(path.relative(sourceRoot, releaseDir));
  if (!safeRelativePath(packageRelative)) throw new Error('发布目录必须位于更新源目录内：' + packageRelative);
  const version = String(options?.version || '').trim();
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error('版本号格式不正确：' + version);
  const displayVersion = String(options?.displayVersion || '').trim() || ('v' + version.split('.').slice(0, 2).join('.'));
  const files = listFiles(releaseDir).filter((file) => {
    const relative = toPosix(path.relative(releaseDir, file));
    return relative !== 'update-manifest.json' && !relative.toLowerCase().startsWith('local-data/');
  }).map((file) => {
    const relative = toPosix(path.relative(releaseDir, file));
    if (!safeRelativePath(relative)) throw new Error('文件路径不安全：' + relative);
    const stat = fs.statSync(file);
    return { path: relative, size: Number(stat.size) || 0, sha256: sha256File(file) };
  });
  if (!files.length) throw new Error('发布目录为空：' + releaseDir);
  return {
    format: '可视化点位编辑器更新清单',
    version,
    displayVersion,
    minUpdaterVersion: String(options?.minUpdaterVersion || '1.74.0.0'),
    package: packageRelative,
    publishedAt: String(options?.publishedAt || new Date().toISOString()),
    notes: Array.isArray(options?.notes) ? options.notes.map(String) : [],
    files,
  };
}

function validateUpdateManifest(manifest, sourceRoot) {
  if (!manifest || manifest.format !== '可视化点位编辑器更新清单') throw new Error('更新清单格式不正确');
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(String(manifest.version || ''))) throw new Error('更新清单版本号不正确');
  if (!safeRelativePath(manifest.package)) throw new Error('更新包路径不安全：' + manifest.package);
  if (!Array.isArray(manifest.files) || !manifest.files.length) throw new Error('更新清单没有文件');
  const root = path.resolve(sourceRoot);
  const packageDir = path.resolve(root, toPosix(manifest.package));
  assertInside(packageDir, root, '更新包');
  if (!fs.existsSync(packageDir)) throw new Error('更新包目录不存在：' + manifest.package);
  for (const item of manifest.files) {
    if (!safeRelativePath(item?.path)) throw new Error('更新文件路径不安全：' + (item?.path || ''));
    const file = path.resolve(packageDir, toPosix(item.path));
    assertInside(file, packageDir, '更新文件');
    if (!fs.existsSync(file)) throw new Error('更新文件不存在：' + item.path);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('更新文件不是普通文件：' + item.path);
    if (Number(item.size) !== Number(stat.size)) throw new Error('文件大小不匹配：' + item.path);
    if (String(item.sha256 || '').toLowerCase() !== sha256File(file)) throw new Error('文件哈希不匹配：' + item.path);
  }
  return true;
}

function writeManifestAtomic(file, manifest) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + process.pid + '.' + Date.now() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    out[arg.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const releaseDir = path.resolve(args.release || '');
  const sourceRoot = path.resolve(args['source-root'] || path.dirname(path.dirname(releaseDir)));
  const manifest = buildUpdateManifest({
    releaseDir,
    sourceRoot,
    version: args.version,
    displayVersion: args['display-version'],
    minUpdaterVersion: args['min-updater-version'],
    notes: args.notes ? fs.readFileSync(args.notes, 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [],
  });
  validateUpdateManifest(manifest, sourceRoot);
  writeManifestAtomic(path.resolve(args.out || path.join(sourceRoot, 'update-manifest.json')), manifest);
  console.log(JSON.stringify({ ok: true, version: manifest.version, package: manifest.package, files: manifest.files.length }));
}

module.exports = { buildUpdateManifest, validateUpdateManifest, writeManifestAtomic, safeRelativePath };
