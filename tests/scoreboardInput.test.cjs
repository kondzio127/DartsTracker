const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const React = require('react');
const storage = require('./storage.cjs');
const { useGameStore: store } = require('../build/engine-tests/src/store/gameStore.js');
storage.restore();
const { assistedSelectionAt, scoringDartAt } = require('../build/engine-tests/src/engine/dartboardSelection.js');
const { THEMES } = require('../build/engine-tests/src/theme/themes.js');

let hooks = [];
let cursor = 0;
let pendingEffects = [];
let focused;
let replaced;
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
    };
    if (id === '@react-navigation/native') return { useIsFocused: () => focused };
    if (id === 'react-native-safe-area-context') return { SafeAreaView: 'SafeAreaView' };
    if (id.endsWith('/store/gameStore')) return { useGameStore: selector => selector(store.getState()) };
    if (id.endsWith('/useAppAlert')) return { useAppAlert: () => () => {} };
    if (id.endsWith('/useAppTheme')) return { useAppTheme: () => THEMES.neonArena };
    if (id.endsWith('/VisualDartboard')) return 'Board';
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

function reset(score = 501, players = ['a', 'b'], bestOfLegs = 1) {
  store.setState(store.getInitialState(), true);
  game().startMatch({ playerIds: players, startScore: score, bestOfLegs });
  hooks = [];
  focused = true;
  replaced = [];
}

function find(predicate) {
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk).find(Boolean);
    if (!React.isValidElement(node)) return undefined;
    return predicate(node) ? node : walk(node.props.children);
  }
  cursor = 0;
  pendingEffects = [];
  const tree = Scoreboard({ navigation });
  const effects = pendingEffects;
  effects.forEach(apply => apply());
  const node = walk(tree);
  assert.ok(node, 'expected Scoreboard element');
  return node.props;
}

const component = type => find(node => node.type === type);
const button = label => find(node => node.props.accessibilityLabel === label || node.props.label === label);
const chooseMethod = value => component('InputMethod').onChange(value);
const chooseMode = value => component('BoardModes').onChange(value);
const board = () => component('Board');
const cards = () => component('VisitCards').darts;
const tap = label => {
  const press = button(label);
  press.onTouchStart?.();
  press.onPress();
};

test('the live board sits between the compact input toolbar and the visit controls', () => {
  reset();
  chooseMethod('dartboard');
  const [header, stage, footer] = React.Children.toArray(component('ScrollView').children);
  const toolbar = React.Children.toArray(header.props.children).at(-1);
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

test('bust and both checkout types follow X01 and summary replacement occurs once for every mode', () => {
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
      assert.deepEqual(replaced, [['MatchSummary', { matchId }]]);
      assert.equal(game().matches[0].legs.length, 1);
    }
  }
});
