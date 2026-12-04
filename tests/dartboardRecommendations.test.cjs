const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const React = require('react');
const { THEMES } = require('../build/engine-tests/src/theme/themes.js');

let theme = THEMES.neonArena;
let VisualDartboard;
const load = Module._load;
try {
  Module._load = function (id, ...args) {
    if (id === 'react') return {
      ...React, useLayoutEffect: () => {}, useRef: current => ({ current }), useState: initial => [initial, () => {}],
    };
    if (id === 'react-native') return {
      Modal: 'Modal', Pressable: 'Pressable', Text: 'Text', View: 'View',
      Platform: { OS: 'web', select: values => values.default }, StyleSheet: { create: styles => styles },
      useWindowDimensions: () => ({ width: 393, height: 852, fontScale: 1 }),
    };
    if (id === 'react-native-safe-area-context') return { SafeAreaView: 'SafeAreaView' };
    if (id === 'react-native-svg') return { __esModule: true, default: 'Svg', Path: 'Path', Circle: 'Circle', G: 'G', Line: 'Line', Text: 'SvgText' };
    if (id.endsWith('/useAppTheme')) return { useAppTheme: () => theme };
    if (id.endsWith('DartboardPrecisionSurface')) return { __esModule: true, default: 'PrecisionSurface' };
    return load.call(this, id, ...args);
  };
  VisualDartboard = require('../build/engine-tests/src/components/VisualDartboard.js').default;
} finally { Module._load = load; }

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  if (typeof node.type?.type === 'function') return elements(node.type.type(node.props));
  if (typeof node.type === 'function') return elements(node.type(node.props));
  return [node, ...elements(node.props.children)];
}

const render = recommendationTarget => elements(VisualDartboard({
  markers: [], disabled: false, mode: 'direct', selectionKey: null,
  beginSelection: () => null, showInstructions: false, recommendationTarget,
}));

test('recommendations use exactly the two single wedges, one multiplier wedge, bull annulus or inner disc', () => {
  const wire = render(undefined).find(node => node.props.testID === 'dartboard-wire-layer').props.children.props.d;
  const number = multiplier => ({ kind: 'number', segment: 20, multiplier });
  const tints = new Set();
  for (theme of Object.values(THEMES)) {
    for (const [target, parts] of [
      [number(1), ['recommended-inner-single-20', 'recommended-outer-single-20']],
      [number(2), ['recommended-double-20']],
      [number(3), ['recommended-treble-20']],
      [{ kind: 'bull', multiplier: 1 }, ['recommended-outer-bull']],
      [{ kind: 'bull', multiplier: 2 }, ['recommended-inner-bull']],
    ]) {
      const face = render(target);
      const layer = face.find(node => node.props.testID === 'dartboard-recommendation');
      const wires = face.find(node => node.props.testID === 'dartboard-wire-layer');
      const shapes = elements(layer.props.children).filter(node => node.props.testID?.startsWith('recommended-'));
      const outlines = elements(layer.props.children).filter(node => node.props.testID === 'recommendation-outline');
      assert.deepEqual(shapes.map(node => node.props.testID), parts);
      assert.equal(outlines.length, parts.length);
      assert.ok(outlines.every(node => !/NaN|Infinity|A 0 0/.test(node.props.d)));
      assert.match(layer.props.fill, /^#[0-9a-f]{6}$/);
      tints.add(layer.props.fill);
      assert.ok(layer.props.fillOpacity > 0 && layer.props.fillOpacity < 1);
      assert.equal(layer.props.pointerEvents, 'none');
      assert.equal(layer.props['aria-hidden'], true);
      assert.equal(wires.props.children.props.d, wire);
      assert.ok(face.indexOf(layer) < face.indexOf(wires));
      if (parts[0] === 'recommended-outer-bull') {
        assert.equal(shapes[0].props.fillRule, 'evenodd');
        assert.equal((shapes[0].props.d.match(/M /g) ?? []).length, 2);
      } else if (parts[0] === 'recommended-inner-bull') {
        assert.equal(shapes[0].type, 'Circle');
      }
    }
  }
  assert.equal(tints.size, Object.keys(THEMES).length);
});

test('badge layout preserves identical and wire-adjacent coordinates, chronological numbering and safe existing badges', () => {
  const { placeDartBadges, boardLabels, markerBadgeRadius } = require('../build/engine-tests/src/components/dartboardLayout.js');
  const a = { index: 0, selection: { x: 0, y: -0.737 } };
  const b = { index: 1, selection: a.selection };
  const c = { index: 2, selection: { x: 0.002, y: -0.738 } };
  const target = { kind: 'number', segment: 20, multiplier: 2 };
  const one = placeDartBadges([a], target);
  const placed = placeDartBadges([c, a, b], target, one);
  assert.deepEqual(placed, placeDartBadges([a, b, c], target, one));
  assert.deepEqual(placed[0].badge, one[0].badge);
  assert.deepEqual(placed.map(marker => marker.index), [0, 1, 2]);
  placed.forEach((marker, index) => {
    assert.equal(marker.selection, [a, b, c][index].selection);
    assert.ok(Math.hypot(marker.badge.x, marker.badge.y) + markerBadgeRadius < 1);
    assert.ok(boardLabels.every(label => Math.abs(label.x - marker.badge.x) > 0.10 || Math.abs(label.y - marker.badge.y) > 0.09));
  });
});
