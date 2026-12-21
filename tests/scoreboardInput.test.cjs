const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const React = require('react');
const storage = require('./storage.cjs');
const gameModule = require('../build/engine-tests/src/store/gameStore.js');
const { useGameStore: store } = gameModule;
const tick = () => new Promise(resolve => setImmediate(resolve));
test.before(() => store.persist.rehydrate());
storage.restore();
const { assistedSelectionAt, scoringDartAt } = require('../build/engine-tests/src/engine/dartboardSelection.js');
const { THEMES } = require('../build/engine-tests/src/theme/themes.js');

let hooks = [];
let cursor = 0;
let pendingEffects = [];
let focused;
let replaced;
let alerts;
let fontScale;
const navigation = {
  isFocused: () => focused,
  setOptions: () => {},
  replace: (...args) => replaced.push(args),
};
const originalLoad = Module._load;
let Scoreboard;
try {
  Module._load = function (id, ...args) {
    if (id === 'react') return {
      ...React,
      useCallback: callback => callback,
      useMemo: factory => factory(),
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
      useState: initial => {
        const index = cursor++;
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
        return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; }];
      },
      useRef: initial => (hooks[cursor++] ??= { current: initial }),
      useLayoutEffect: (effect, deps) => {
        const index = cursor++;
        const previous = hooks[index];
        if (!previous || deps.some((dep, i) => dep !== previous.deps[i])) {
          pendingEffects.push(() => {
            previous?.cleanup?.();
            hooks[index] = { deps, cleanup: effect() };
          });
        }
      },
    };
    if (id === 'react-native') return {
      View: 'View', Pressable: 'Pressable', ScrollView: 'ScrollView',
      StyleSheet: { create: styles => styles }, Platform: { OS: 'android' },
      useWindowDimensions: () => ({ fontScale }),
    };
    if (id === '@react-navigation/native') return { useIsFocused: () => focused };
    if (id === 'react-native-safe-area-context') return { SafeAreaView: 'SafeAreaView' };
    if (id.endsWith('/store/gameStore')) return { ...gameModule, useGameStore: selector => selector(store.getState()) };
    if (id.endsWith('/useAppAlert')) return { useAppAlert: () => (...args) => alerts.push(args) };
    if (id.endsWith('/useAppTheme')) return { useAppTheme: () => THEMES.neonArena };
    if (id.endsWith('/VisualDartboard')) return 'Board';
    if (id.endsWith('/ScoreboardModeMenu')) return 'CompactModes';
    if (id.endsWith('/DartboardInputModeSelector')) return { __esModule: true, default: 'BoardModes', InputModeSelector: 'InputMethod' };
    if (id.endsWith('/DartboardVisitCards')) return 'VisitCards';
    if (id.endsWith('/ThemedText')) return 'Text';
    if (id.endsWith('/ThemedCard')) return 'Card';
    return originalLoad.call(this, id, ...args);
  };
  Scoreboard = require('../build/engine-tests/src/screens/ScoreboardScreen.js').default;
} finally {
  Module._load = originalLoad;
}

const game = () => store.getState();
const turn = () => game().currentLegState;
const treble20 = scoringDartAt({ x: 0, y: -103 / 225.5 });
const double20 = scoringDartAt({ x: 0, y: -166 / 225.5 });
const bull = scoringDartAt({ x: 0, y: 0 });
const assistedDouble20 = assistedSelectionAt({ x: 0, y: -0.3 }).options[1].dart;

function assertSummary(matchId) {
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0][0], 'MatchSummary');
  assert.equal(replaced[0][1].matchId, matchId);
  assert.equal(replaced[0][1].visitId, game().checkout.visitId);
  assert.ok(replaced[0][1].scoring.method);
}

function reset(score = 501, players = ['a', 'b'], bestOfLegs = 1, visitCompletionPolicy) {
  store.setState(store.getInitialState(), true);
  game().startMatch({ playerIds: players, startScore: score, bestOfLegs, visitCompletionPolicy });
  hooks = [];
  focused = true;
  replaced = [];
  alerts = [];
  fontScale = 1;
}

function find(predicate, required = true) {
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk).find(Boolean);
    if (!React.isValidElement(node)) return undefined;
    // Expand hook-free memoized sections such as the X01 keypad.
    if (typeof node.type === 'object' && node.type?.$$typeof === Symbol.for('react.memo')) return walk(node.type.type(node.props));
    return predicate(node) ? node : walk(node.props.children);
  }
  cursor = 0;
  pendingEffects = [];
  const tree = Scoreboard({ navigation });
  const effects = pendingEffects;
  effects.forEach(apply => apply());
  const node = walk(tree);
  if (required) assert.ok(node, 'expected Scoreboard element');
  return node?.props;
}

const component = type => find(node => node.type === type);
const button = label => find(node => node.props.accessibilityLabel === label || node.props.label === label);
const chooseMethod = value => component('InputMethod').onChange(value);
const chooseMode = value => component('BoardModes').onChange(value);
const board = () => component('Board');
const cards = () => component('VisitCards').darts;
const advice = () => find(node => node.props.testID === 'x01-recommendation', false)?.accessibilityLabel;
const tap = label => {
  const press = button(label);
  press.onTouchStart?.();
  press.onPress();
};

test('the live board sits between the compact input toolbar and the visit controls', () => {
  reset();
  chooseMethod('dartboard');
  const [header, stage, footer] = React.Children.toArray(component('ScrollView').children);
  const scoringTools = React.Children.toArray(header.props.children).at(-1);
  const toolbar = React.Children.toArray(scoringTools.props.children).at(-1);
  const groups = React.Children.toArray(toolbar.props.children);
  assert.deepEqual(groups.map(group => group.props.children.type), ['InputMethod', 'BoardModes']);
  assert.ok(groups.every(group => group.props.children.props.compact));
  assert.equal(stage.props.children.type, 'Board');
  const [visit, actions] = React.Children.toArray(footer.props.children);
  assert.equal(visit.type, 'VisitCards');
  assert.deepEqual(React.Children.toArray(actions.props.children).map(action => action.props.label), ['Miss', 'Undo', 'End Turn']);
});

test('mixed editable darts survive method changes and only accepted Direct or Precision darts have slot markers', () => {
  reset();
  tap('Score 20');
  chooseMethod('dartboard');
  const direct = board().beginSelection();
  direct(treble20);
  direct(treble20);
  assert.deepEqual(cards(), [{ notation: 'S20', score: 20 }, { notation: 'T20', score: 60 }]);
  assert.deepEqual(board().markers, [{ index: 1, selection: treble20.selection }]);
  chooseMethod('keypad');
  tap('Undo');
  chooseMethod('dartboard');
  assert.deepEqual(board().markers, []);
  chooseMode('precision');
  board().beginSelection()(treble20);
  chooseMode('assisted');
  board().beginSelection()(assistedDouble20);
  assert.deepEqual(turn().visits[0].scores, [20, 60, 40]);
  assert.equal(turn().currentPlayerId, 'b');
  assert.deepEqual(board().markers, []);
});

test('pending submissions cannot outlive controls, mode changes, navigation or rotation', () => {
  for (const players of [['a', 'b'], ['a']]) {
    reset(501, players);
    tap('Score 20');
    tap('Score 20');
    chooseMethod('dartboard');
    const stale = board().beginSelection();
    board().beginSelection()(treble20);
    stale(treble20);
    assert.equal(turn().turnDarts.length, 0);
    assert.deepEqual(board().markers, []);
    const beforeUndo = board().beginSelection();
    tap('Undo');
    beforeUndo(treble20);
    assert.deepEqual(cards().map(dart => dart.score), [20, 20, 60]);
    tap('Undo');
    const beforeEnd = board().beginSelection();
    tap('End Turn');
    beforeEnd(treble20);
    assert.deepEqual(turn().visits[0].scores, [20, 20]);
    const modeChanged = board().beginSelection();
    chooseMode('precision');
    modeChanged(treble20);
    assert.equal(turn().turnDarts.length, 0);
    const methodChanged = board().beginSelection();
    chooseMethod('keypad');
    chooseMethod('dartboard');
    methodChanged(treble20);
    const leftScreen = board().beginSelection();
    focused = false;
    cards();
    focused = true;
    board();
    leftScreen(treble20);
    assert.equal(turn().turnDarts.length, 0);
    assert.deepEqual(board().markers, []);
  }
});

test('one hold clears the visit and a trailing ordinary Undo does not reopen history', () => {
  reset();
  for (let i = 0; i < 4; i++) tap('Score 20');
  assert.equal(turn().currentPlayerId, 'b');
  assert.equal(turn().visits.length, 1);
  const undo = button('Undo');
  undo.onTouchStart();
  undo.onLongPress();
  undo.onPress();
  assert.equal(turn().currentPlayerId, 'b');
  assert.equal(turn().turnDarts.length, 0);
  assert.equal(turn().visits.length, 1);
  tap('Undo');
  assert.equal(turn().turnDarts.length, 3);
  assert.equal(turn().visits.length, 0);
});

test('bust and both checkout types follow X01 and summary replacement occurs once for every mode', async () => {
  for (const mode of ['keypad', 'direct', 'precision', 'assisted']) {
    function prepare(score) {
      reset(score);
      if (mode !== 'keypad') {
        chooseMethod('dartboard');
        chooseMode(mode);
      }
    }
    prepare(40);
    if (mode === 'keypad') {
      tap('Treble multiplier');
      tap('Score 20');
    } else {
      const dart = mode === 'assisted' ? assistedSelectionAt({ x: 0, y: -0.3 }).options[2].dart : treble20;
      board().beginSelection()(dart);
    }
    assert.equal(turn().visits[0].isBust, true);
    assert.equal(turn().scoresByPlayer.a, 40);
    if (mode !== 'keypad') assert.deepEqual(board().markers, []);
    for (const [score, dart] of [[40, double20], [50, bull]]) {
      prepare(score);
      const matchId = game().currentMatch.id;
      if (mode === 'keypad') {
        if (score === 40) tap('Double multiplier');
        tap(score === 40 ? 'Score 20' : 'Bull');
      } else {
        const selection = mode === 'assisted'
          ? (score === 40 ? assistedDouble20 : assistedSelectionAt({ x: 0, y: 0 }).options[1].dart) : dart;
        const submit = board().beginSelection();
        const delayed = board().beginSelection();
        submit(selection);
        submit(selection);
        delayed(selection);
      }
      assert.deepEqual(replaced, []);
      await tick();
      assertSummary(matchId);
      assert.equal(game().matches[0].legs.length, 1);
    }
  }
});

test('Manual pending busts and both checkout types keep their cards editable in every input mode', async () => {
  for (const mode of ['keypad', 'direct', 'precision', 'assisted']) {
    const prepare = score => {
      reset(score, ['a', 'b'], 1, 'manual');
      if (mode !== 'keypad') {
        chooseMethod('dartboard');
        chooseMode(mode);
      }
    };
    const scoreDart = (segment, multiplier, boardDart) => {
      if (mode === 'keypad') {
        if (segment !== 'Bull') tap(multiplier);
        tap(segment);
      } else {
        const submit = board().beginSelection();
        submit(boardDart);
        submit(boardDart);
      }
    };
    prepare(40);
    scoreDart('Score 20', 'Treble multiplier', mode === 'assisted'
      ? assistedSelectionAt({ x: 0, y: -0.3 }).options[2].dart : treble20);
    assert.deepEqual(cards(), [{ notation: 'T20', score: 60 }]);
    assert.equal(component('VisitCards').totalLabel, 'Attempted');
    assert.equal(button('Confirm Bust').disabled, false);
    assert.equal(turn().visits.length, 0);
    assert.equal(turn().scoresByPlayer.a, 40);
    assert.equal(button('Miss').disabled, true);
    if (mode !== 'keypad') assert.equal(board().markers.length, mode === 'assisted' ? 0 : 1);
    tap('Undo');
    assert.deepEqual(cards(), []);
    if (mode !== 'keypad') assert.deepEqual(board().markers, []);
    for (const [score, target, winning] of [[40, 'Score 20', double20], [50, 'Bull', bull]]) {
      prepare(score);
      const matchId = game().currentMatch.id;
      scoreDart(target, 'Double multiplier', mode === 'assisted'
        ? (score === 40 ? assistedDouble20 : assistedSelectionAt({ x: 0, y: 0 }).options[1].dart) : winning);
      assert.deepEqual(cards().map(d => d.score), [score]);
      assert.deepEqual(replaced, []);
      assert.equal(game().currentMatch.legs.length, 0);
      assert.equal(turn().winnerPlayerId, undefined);
      const checkout = button('Confirm Checkout');
      checkout.onTouchStart?.();
      checkout.onPress();
      checkout.onPress();
      assert.equal(button('Saving…').disabled, true);
      assert.equal(button('Undo').disabled, true);
      assert.deepEqual(replaced, []);
      await tick();
      assertSummary(matchId);
      assert.equal(game().matches[0].legs.length, 1);
    }
  }
});

test('Manual mixed visits preserve accepted markers until acknowledged and reject delayed selections', async () => {
  reset(501, ['a'], 1, 'manual');
  tap('Score 20');
  chooseMethod('dartboard');
  board().beginSelection()(treble20);
  chooseMode('precision');
  const stale = board().beginSelection();
  board().beginSelection()(treble20);
  assert.deepEqual(cards().map(d => d.score), [20, 60, 60]);
  assert.deepEqual(board().markers.map(m => m.index), [1, 2]);
  assert.equal(board().beginSelection(), null);
  tap('Undo');
  assert.deepEqual(board().markers.map(m => m.index), [1]);
  chooseMode('assisted');
  board().beginSelection()(assistedDouble20);
  tap('Confirm Visit');
  assert.deepEqual(board().markers.map(m => m.index), [1]);
  await tick();
  stale(treble20);
  assert.deepEqual(board().markers, []);
  assert.deepEqual(turn().visits[0].scores, [20, 60, 40]);
  assert.deepEqual(turn().turnDarts, []);
});

test('Manual checkout is saved after blur or unmount without stale Match Summary navigation', async () => {
  for (const exit of ['blur', 'unmount', 'refocus']) {
    reset(50, ['a'], 1, 'manual');
    tap('Bull');
    tap('Confirm Checkout');
    if (exit === 'unmount') {
      for (const hook of hooks) hook?.cleanup?.();
    } else {
      focused = false;
      cards();
      if (exit === 'refocus') {
        focused = true;
        cards();
      }
    }
    await tick();
    assert.equal(game().currentMatch, undefined);
    assert.equal(game().matches[0].status, 'COMPLETED');
    assert.deepEqual(replaced, []);
  }
});

test('Scoreboard explains an uncertain save and Check Save acknowledges the checkout without another write', async t => {
  reset(50, ['a'], 1, 'manual');
  tap('Bull');
  await tick();
  const write = storage.storage.setItem;
  const read = storage.storage.getItem;
  let writes = 0;
  let reads = 0;
  storage.storage.setItem = async (key, value) => {
    writes++;
    await write(key, value);
    throw new Error('late rejection');
  };
  storage.storage.getItem = key => {
    if (++reads === 2) return Promise.reject(new Error('temporary read failure'));
    return read(key);
  };
  t.after(() => {
    storage.storage.setItem = write;
    storage.storage.getItem = read;
  });
  const matchId = game().currentMatch.id;
  tap('Confirm Checkout');
  await tick();
  assert.deepEqual(replaced, []);
  assert.ok(find(node => node.props.children === 'Could not verify the save. Use Check Save before scoring again.'));
  assert.equal(button('Undo').disabled, true);
  assert.equal(button('Miss').disabled, true);
  assert.equal(button('Check Save').disabled, false);
  tap('Check Save');
  await tick();
  assertSummary(matchId);
  assert.equal(writes, 1);
});

test('recommendations use the effective remaining score and change when a miss reduces the dart budget', () => {
  reset(170, ['a', 'b'], 1, 'manual');
  assert.equal(advice(), 'Checkout: T20 → T20 → BULL');
  tap('Miss');
  assert.equal(turn().scoresByPlayer.a, 170);
  assert.equal(advice(), 'Setup: Aim T20 → leave 110');
  tap(advice());
  assert.equal(alerts.at(-1)[0], 'Setup');
  assert.match(alerts.at(-1)[1], /No checkout with 2 darts left[\s\S]*Next visit: T20 → BULL/);
  tap('Score 20');
  assert.equal(advice(), 'Setup: Aim T20 → leave 90');
  tap('Undo');
  assert.equal(advice(), 'Setup: Aim T20 → leave 110');
  tap('Undo');
  assert.equal(advice(), 'Checkout: T20 → T20 → BULL');
  tap('Miss');
  const undo = button('Undo');
  undo.onTouchStart();
  undo.onLongPress();
  undo.onPress();
  assert.equal(advice(), 'Checkout: T20 → T20 → BULL');
  reset(501);
  assert.equal(advice(), undefined);
});

test('highlighting starts off, survives switching modes and does not invalidate an in-flight board action', () => {
  reset(110);
  chooseMethod('dartboard');
  chooseMode('precision');
  assert.equal(advice(), 'Checkout: T20 → BULL');
  assert.equal(board().recommendationTarget, undefined);
  const submit = board().beginSelection();
  tap('Highlight target');
  assert.deepEqual(board().recommendationTarget, { kind: 'number', segment: 20, multiplier: 3 });
  submit(treble20);
  assert.deepEqual(board().recommendationTarget, { kind: 'bull', multiplier: 2 });
  assert.equal(cards().length, 1);
  chooseMode('assisted');
  tap('Highlight target');
  assert.equal(board().recommendationTarget, undefined);
  assert.equal(advice(), 'Checkout: BULL');
  chooseMethod('keypad');
  assert.equal(advice(), 'Checkout: BULL');
});

test('Manual terminal states suppress advice and Undo restores the editable recommendation', () => {
  for (const [score, input, action] of [[40, treble20, 'Confirm Bust'], [40, double20, 'Confirm Checkout']]) {
    reset(score, ['a'], 1, 'manual');
    chooseMethod('dartboard');
    tap('Highlight target');
    board().beginSelection()(input);
    assert.equal(button(action).disabled, false);
    assert.equal(advice(), undefined);
    assert.equal(board().recommendationTarget, undefined);
    tap('Undo');
    assert.equal(advice(), 'Checkout: D20');
  }
  reset(170, ['a'], 1, 'manual');
  tap('Miss');
  tap('Miss');
  tap('Miss');
  assert.equal(button('Confirm Visit').disabled, false);
  assert.equal(advice(), undefined);
  tap('Undo');
  assert.ok(advice()?.startsWith('Setup:'));
});

test('Manual early End Turn suppresses advice while saving or reconciling, then recalculates after rotation', async t => {
  reset(170, ['a', 'b'], 1, 'manual');
  tap('Miss');
  await tick();
  const write = storage.storage.setItem;
  const read = storage.storage.getItem;
  let failRead = false;
  storage.storage.setItem = async (key, value) => {
    await write(key, value);
    failRead = true;
    throw Error('ambiguous write');
  };
  storage.storage.getItem = async key => {
    if (failRead) throw Error('temporary read error');
    return read(key);
  };
  t.after(() => { storage.storage.setItem = write; storage.storage.getItem = read; });
  assert.ok(advice()?.startsWith('Setup:'));
  tap('End Turn');
  assert.equal(advice(), undefined);
  await tick();
  assert.equal(button('Check Save').disabled, false);
  assert.equal(advice(), undefined);
  failRead = false;
  tap('Check Save');
  await tick();
  assert.equal(turn().currentPlayerId, 'b');
  assert.equal(advice(), 'Checkout: T20 → T20 → BULL');
});

test('rehydrating an unfinished visit restores its advice and starts with highlighting off', async () => {
  reset(170, ['a'], 1, 'manual');
  chooseMethod('dartboard');
  tap('Highlight target');
  tap('Miss');
  const draft = turn();
  await tick();
  await store.persist.rehydrate();
  assert.notEqual(turn(), draft);
  hooks = [];
  assert.deepEqual(cards().map(dart => dart.score), [0]);
  assert.equal(advice(), 'Setup: Aim T20 → leave 110');
  chooseMethod('dartboard');
  assert.equal(board().recommendationTarget, undefined);
});

test('short Scoreboards share the advice slot with Manual confirmation status while keeping the actions available', () => {
  reset(40, ['a', 'b'], 1, 'manual');
  component('ScrollView').onLayout({ nativeEvent: { layout: { width: 375, height: 603 } } });
  assert.equal(advice(), 'Checkout: D20');
  button('Use Dartboard').onPress();
  assert.equal(component('CompactModes').mode, 'direct');
  component('CompactModes').onChange('precision');
  assert.equal(board().mode, 'precision');
  board().beginSelection()(double20);
  assert.equal(advice(), undefined);
  assert.equal(find(node => node.props.testID === 'x01-advice-status').children, 'Checkout pending');
  assert.equal(button('Confirm Checkout').disabled, false);
  assert.equal(button('Undo').disabled, false);
});

test('enlarged text uses the wrapped Scoreboard tools and keeps full advice', () => {
  reset(170);
  fontScale = 1.4;
  component('ScrollView').onLayout({ nativeEvent: { layout: { width: 375, height: 603 } } });
  assert.equal(find(node => node.props.testID === 'x01-compact-toolbar', false), undefined);
  assert.equal(advice(), 'Checkout: T20 → T20 → BULL');
  chooseMethod('dartboard');
  assert.equal(board().mode, 'direct');
});
