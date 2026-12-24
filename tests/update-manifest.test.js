const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const manifestModulePath = path.join(root, 'scripts', 'build_update_manifest.js');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'xy-update-manifest-'));
  try {
    const release = path.join(temp, 'releases', 'v1.74');
    fs.mkdirSync(path.join(release, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(release, 'index.html'), '<html>1.74</html>', 'utf8');
    fs.writeFileSync(path.join(release, '可视化点位编辑器.exe'), Buffer.from([1, 2, 3, 4]));
    fs.writeFileSync(path.join(release, 'assets', 'template.csv'), 'a,b\n1,2\n', 'utf8');
    fs.mkdirSync(path.join(release, 'local-data'), { recursive: true });
    fs.writeFileSync(path.join(release, 'local-data', 'user-data.json'), '{"keep":true}', 'utf8');

    assert.ok(fs.existsSync(manifestModulePath), 'manifest generator must exist');
    const manifestTools = require(manifestModulePath);
    const manifest = manifestTools.buildUpdateManifest({
      releaseDir: release,
      sourceRoot: temp,
      version: '1.74.0.0',
      displayVersion: 'v1.74',
      minUpdaterVersion: '1.74.0.0',
      notes: ['修复测试项'],
      publishedAt: '2026-11-05T00:00:00+08:00',
    });

    assert.equal(manifest.version, '1.74.0.0');
    assert.equal(manifest.minUpdaterVersion, '1.74.0.0');
    assert.equal(manifest.package, 'releases/v1.74');
    assert.ok(manifest.files.length >= 3);
    const byPath = new Map(manifest.files.map((file) => [file.path, file]));
    assert.equal(byPath.get('index.html').sha256, sha256(Buffer.from('<html>1.74</html>')));
    assert.equal(byPath.get('index.html').size, Buffer.byteLength('<html>1.74</html>'));
    assert.equal(byPath.get('assets/template.csv').sha256, sha256(Buffer.from('a,b\n1,2\n')));
    assert.equal(byPath.has('local-data/user-data.json'), false);
    manifestTools.validateUpdateManifest(manifest, temp);

    const unsafe = JSON.parse(JSON.stringify(manifest));
    unsafe.files[0].path = '../outside.txt';
    assert.throws(() => manifestTools.validateUpdateManifest(unsafe, temp), /路径/);

    const missing = JSON.parse(JSON.stringify(manifest));
    missing.files.push({ path: 'missing.bin', size: 1, sha256: sha256(Buffer.from([0])) });
    assert.throws(() => manifestTools.validateUpdateManifest(missing, temp), /缺文件|不存在|missing\.bin/);

    const wrongHash = JSON.parse(JSON.stringify(manifest));
    wrongHash.files[0].sha256 = '0'.repeat(64);
    assert.throws(() => manifestTools.validateUpdateManifest(wrongHash, temp), /哈希/);

    const cliManifestPath = path.join(temp, 'update-manifest.json');
    childProcess.execFileSync(process.execPath, [
      manifestModulePath,
      '--release', release,
      '--version', '1.74.0.0',
      '--display-version', 'v1.74',
    ], { stdio: 'pipe' });
    const cliManifest = JSON.parse(fs.readFileSync(cliManifestPath, 'utf8'));
    assert.equal(cliManifest.version, '1.74.0.0');
    assert.equal(cliManifest.package, 'releases/v1.74');

    console.log('update manifest checks passed');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
