const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const indexPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .filter((source) => source.trim());

for (const source of scripts) new vm.Script(source, { filename: indexPath });

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `Missing function ${name}`);

  const bodyStart = source.indexOf('{', start);
  assert.notEqual(bodyStart, -1, `Missing body for ${name}`);

  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`Unclosed function ${name}`);
}

const script = scripts.find((source) => source.includes('function pointViewXY('));
assert.ok(script, 'Inline application script not found');

const functionNames = [
  'hasXY',
  'shownXY',
  'rawXYFromShown',
  'screenToWorld',
  'worldToScreen',
  'invRotatePoint',
  'rotateImagePoint',
  'pointViewXY',
  'screenToImageXY',
  'rawXYFromScreen',
];
const context = vm.createContext({
  W: 1000,
  H: 600,
  rotationDeg: 0,
  calibration: null,
  cameraX: 500,
  cameraY: 300,
  currentScale: 1,
  canvasW: 1000,
  canvasH: 600,
});
vm.runInContext(functionNames.map((name) => extractFunction(script, name)).join('\n'), context);

const close = (actual, expected, tolerance = 1e-9) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
};

for (const rotation of [0, 90, -90, 37.5, 180]) {
  context.rotationDeg = rotation;
  const imagePoint = { x: 160.25, y: 410.75 };
  const screenPoint = context.worldToScreen(context.pointViewXY(imagePoint));
  const roundTrip = context.screenToImageXY(screenPoint.x, screenPoint.y);
  close(roundTrip.x, imagePoint.x, 1e-8);
  close(roundTrip.y, imagePoint.y, 1e-8);
}

context.rotationDeg = 90;
const expectedQuarterTurn = context.pointViewXY({ x: 200, y: 300 });
close(expectedQuarterTurn.x, 500);
close(expectedQuarterTurn.y, 0);

context.rotationDeg = 37.5;
context.calibration = {
  type: 'affine',
  ax: 1.02,
  bx: -0.03,
  tx: 18,
  ay: 0.04,
  by: 0.97,
  ty: -12,
};
const rawPoint = { x: 321.5, y: 188.25 };
const calibratedScreen = context.worldToScreen(context.pointViewXY(rawPoint));
const rawRoundTrip = context.rawXYFromScreen(calibratedScreen.x, calibratedScreen.y);
close(rawRoundTrip.x, rawPoint.x, 1e-7);
close(rawRoundTrip.y, rawPoint.y, 1e-7);

console.log('rotation coordinate checks passed');
