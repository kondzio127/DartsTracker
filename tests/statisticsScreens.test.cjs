const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const Module = require('node:module');
const { THEMES } = require('../build/engine-tests/src/theme/themes.js');

const player = { id: 'a', name: 'Alice' };
const winningVisit = { id: 'win', playerId: player.id, scores: [0, 50], totalScore: 50, remainingBefore: 50,
  remainingAfter: 0, isBust: false, isCheckout: true, segments: [0, 25], multipliers: [1, 2] };
const playingLeg = { id: 'l', sequence: 1, startingPlayerId: player.id, winnerPlayerId: player.id, visits: [winningVisit] };
const current = { id: 'm', createdAt: new Date().toISOString(), mode: 'X01', status: 'COMPLETED',
  startScore: 50, playerIds: [player.id], legs: [playingLeg], legWinsByPlayer: { a: 1 } };
const legacyVisit = { ...winningVisit, scores: undefined, segments: undefined, multipliers: undefined,
  totalScore: undefined, remainingBefore: undefined };
const old = { ...current, id: 'legacy', createdAt: '2000-01-01T00:00:00Z', legs: [{ ...playingLeg, visits: [legacyVisit] }] };
const game = { players: [player], matches: [current, old] };
let theme = THEMES.neonArena;
let comparison = true;
let screenStateIndex = 0;
let MatchSummary, MatchDetail, LegDetail, PlayerStats;
const originalLoad = Module._load;
try {
  Module._load = function (id, ...args) {
    if (id === 'react') return {
      ...React,
      useMemo: calculate => calculate(),
      useState: initial => [screenStateIndex++ === 1 ? comparison : initial, () => {}],
      useSyncExternalStore: () => ({kind: 'idle'}),
      useLayoutEffect: () => {},
      useCallback: callback => callback,
    };
    if (id === 'react-native-safe-area-context') return {SafeAreaView: 'View'};
    if (id === 'react-native') return {
      View: 'View', Text: 'Text', FlatList: 'FlatList', Pressable: 'Pressable', ScrollView: 'ScrollView',
      StyleSheet: { create: styles => styles },
    };
    if (id.endsWith('/useAppTheme')) return { useAppTheme: () => theme };
    if (id.endsWith('/store/gameStore')) return { useGameStore: selector => selector(game) };
    if (id.endsWith('/components/AppButton')) return { __esModule: true, default: 'Button' };
    if (id.endsWith('/theme/ThemedCard')) return { __esModule: true, default: 'Card' };
    if (id.endsWith('/utils/flags')) return { getFlagEmoji: () => '', getCountryName: () => '' };
    return originalLoad.call(this, id, ...args);
  };
  MatchSummary = require('../build/engine-tests/src/screens/MatchSummaryScreen.js').default;
  MatchDetail = require('../build/engine-tests/src/screens/MatchDetailScreen.js').default;
  LegDetail = require('../build/engine-tests/src/screens/LegDetailScreen.js').default;
  PlayerStats = require('../build/engine-tests/src/screens/PlayerStatsScreen.js').default;
} finally {
  Module._load = originalLoad;
}

function lines(node) {
  if (Array.isArray(node)) return node.flatMap(lines);
  if (!React.isValidElement(node)) return typeof node === 'number' || typeof node === 'string' ? [String(node)] : [];
  if (typeof node.type === 'function') return lines(node.type(node.props));
  if (node.type === 'Text') return [lines(node.props.children).join('')];
  if (node.type === 'FlatList') {
    return [...lines(node.props.ListHeaderComponent),
      ...node.props.data.flatMap((item, index) => lines(node.props.renderItem({ item, index })))];
  }
  return lines(node.props.children);
}

function render(screen, params = { matchId: 'm', legId: 'l', playerId: 'a' }) {
  screenStateIndex = 0;
  return lines(screen({ route: { params }, navigation: {} }));
}

const matchMetrics = ['3-dart avg: 75.0', 'Recorded darts: 2', 'Checkout visits converted: 1/1 (100.0%)', 'Recorded checkouts: 1'];
const metrics = list => list.filter(line =>
  /^(3-dart avg:|Recorded darts:|Checkout visits converted:|Recorded checkouts:)/.test(line));

test('match summary and detail share identical metrics and leg detail counts an explicit zero', () => {
  for (theme of Object.values(THEMES)) {
    assert.deepEqual(metrics(render(MatchSummary)), matchMetrics);
    assert.deepEqual(metrics(render(MatchDetail)), matchMetrics);
    const leg = render(LegDetail);
    assert.deepEqual(metrics(leg), matchMetrics.filter(line => !line.startsWith('Checkout visits converted:')));
    assert.ok(leg.includes('Darts: 0, 50'));
    const legacy = render(MatchDetail, { matchId: 'legacy' });
    assert.deepEqual(metrics(legacy), ['3-dart avg: —', 'Recorded darts: —', 'Checkout visits converted: —', 'Recorded checkouts: 1']);
  }
});

test('Player Stats labels partial samples and hides comparison deltas when only one period is complete', () => {
  const result = render(PlayerStats);
  assert.ok(result.includes('Recorded double landings'));
  assert.ok(result.includes('Inner bull'));
  assert.ok(result.includes('Incomplete landing data in 1 of 2 visits.'));
  assert.ok(result.includes('* Partial coverage. Differences require complete data for both periods.'));
  const row = result.lastIndexOf('3-dart avg');
  assert.deepEqual(result.slice(row, row + 4), ['3-dart avg', '75.0*', '75.0', '—']);
  const checkout = result.lastIndexOf('Checkout visits converted');
  assert.deepEqual(result.slice(checkout, checkout + 4), ['Checkout visits converted', '100.0%*', '100.0%', '—']);
  assert.deepEqual(result.slice(result.indexOf('Didn’t start'), result.indexOf('Didn’t start') + 2), ['Didn’t start', '—']);
  const notStarted = result.indexOf('Not-started win %');
  assert.deepEqual(result.slice(notStarted, notStarted + 4), ['Not-started win %', '—', '—', '—']);
});

test('Only the exact immediate checkout route offers Undo and Done expires it', async () => {
  const calls = [];
  const ticket = {matchId:'m', legId:'l', visitId:'win', final:true};
  game.checkout = ticket;
  game.dismissCheckout = arg => { assert.equal(arg, ticket); game.checkout = undefined; };
  game.undoCheckout = async arg => { assert.equal(arg, ticket); return false; };
  const navigation = { isFocused: () => true, reset: x => calls.push(x), replace: () => assert.fail('failed correction navigated') };
  const actions = visitId => {
    screenStateIndex = 2;
    const tree = MatchSummary({route: {params:{matchId:'m', visitId}}, navigation});
    const buttons = {};
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!React.isValidElement(node)) return;
      if (node.props.label) buttons[node.props.label] = node.props.onPress;
      walk(node.props.children);
    }
    walk(tree);
    return buttons;
  };
  assert.equal(actions('older')['Undo Last Dart'], undefined);
  assert.equal(actions(undefined)['Undo Last Dart'], undefined);
  const currentActions = actions('win');
  await currentActions['Undo Last Dart']();
  currentActions.Done();
  assert.equal(calls[0].routes[0].name, 'Home');
  assert.equal(actions('win')['Undo Last Dart'], undefined);
});
