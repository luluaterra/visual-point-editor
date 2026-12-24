const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const nativePath = path.join(__dirname, '..', 'src', 'native', 'native_launcher.cs');
const nativeSource = fs.readFileSync(nativePath, 'utf8');

test('a failed WebView unsaved-state query keeps the close prompt in dirty state', () => {
  const query = nativeSource.match(/Task<string> ask = webView\.ExecuteScriptAsync[\s\S]*?\n            }\n            catch \{([^}]*)\}/);
  assert.ok(query, 'close handler must keep the query and failure handling together');
  assert.match(query[1], /dirty\s*=\s*true\s*;/, 'query errors cannot silently allow shutdown');
});
