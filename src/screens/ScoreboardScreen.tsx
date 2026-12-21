import { afterSave } from '../store/afterSave';
import { useAppAlert } from '../theme/useAppAlert';
import { useAppTheme } from '../theme/useAppTheme';
import type { ThemeTokens } from '../theme/themes';
import Text from '../theme/ThemedText';
import React, { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, View, Pressable, ScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import type { GestureResponderEvent, KeyDownEvent, PressableProps } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { getX01ConfirmationStatus, subscribeX01ConfirmationStatus, useGameStore } from '../store/gameStore';
import type { X01InputContext, X01InputResult } from '../store/gameStore';
import { resolveVisitCompletionPolicy, x01VisitAction } from '../application/x01Operations';
import { getLegAverage, computeDartScore } from '../engine/x01';
import { getX01Recommendation, recommendationTargetLabel } from '../engine/x01Recommendations';
import type { DartThrow } from '../engine/x01';
import type { DartMultiplier } from '../types/domain';
import type { BoardNumber, DartLanding, DetailedDartInput } from '../types/scoring';
import { singleDartSubmission } from '../engine/dartboardSelection';
import type { DartboardInputMode, DartboardSelection } from '../engine/dartboardSelection';
import DartboardInputModeSelector, { InputModeSelector } from '../components/DartboardInputModeSelector';
import DartboardVisitCards from '../components/DartboardVisitCards';
import VisualDartboard from '../components/VisualDartboard';
import ScoreboardModeMenu from '../components/ScoreboardModeMenu';
import { fitBoardDiameter } from '../components/dartboardLayout';

type Props = NativeStackScreenProps<RootStackParamList, 'Scoreboard'>;


const methods = [{ id: 'keypad', label: 'Keypad' }, { id: 'dartboard', label: 'Dartboard' }] as const;
type InputMethod = (typeof methods)[number]['id'];
const emptyTurn: readonly DartThrow[] = [];
const contentPadding = 8;
const contentGap = 8;
const numberRows: BoardNumber[][] = [
    [1, 2, 3, 4, 5],
    [6, 7, 8, 9, 10],
    [11, 12, 13, 14, 15],
    [16, 17, 18, 19, 20],
];

function formatDart(d: DartThrow): string {
    if (d.segment === 0) return 'MISS';
    if (d.segment === 25) return d.multiplier === 2 ? 'BULL' : '25';
    if (d.multiplier === 1) return `S${d.segment}`;
    if (d.multiplier === 2) return `D${d.segment}`;
    return `T${d.segment}`;
}

function multiplierColor(m: DartMultiplier, theme: ThemeTokens): string {
    if (m === 2) return theme.accent;
    if (m === 3) return theme.danger;
    return theme.foreground;
}

function MiniButton(props: Pick<PressableProps, 'onPress' | 'onTouchStart' | 'onPointerDown' | 'onLongPress'> & {
    label: string;
    disabled?: boolean; variant?: 'primary' | 'outline';
}) {
    const theme = useAppTheme();
    const styles = useMemo(() => createStyles(theme), [theme]);
    const { label, onPress, onTouchStart, onPointerDown, onLongPress, disabled, variant = 'outline' } = props;
    const bg = disabled ? theme.disabledSurface : variant === 'primary' ? theme.accent : theme.surface;
    const fg = disabled ? theme.disabledForeground : variant === 'primary' ? theme.onAccent : theme.foreground;
    const border = variant === 'primary' ? theme.accent : theme.border;

    return (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={label === 'Undo' ? 'Hold to clear the current visit' : undefined}
            onTouchStart={onTouchStart}
            onPointerDown={onPointerDown}
            onPress={onPress}
            onLongPress={onLongPress}
            delayLongPress={350}
            disabled={disabled}
            style={({ pressed }) => [
                styles.miniBtn,
                { backgroundColor: bg, borderColor: border },
                pressed && !disabled ? { opacity: 0.85 } : null,
            ]}
        >
            <Text style={[styles.miniBtnText, { color: fg }]}>{label}</Text>
        </Pressable>
    );
}

function pressStart(capture: () => void): Pick<PressableProps, 'onTouchStart' | 'onPointerDown'> {
    return Platform.OS === 'web' ? {
        onPointerDown: ({ nativeEvent }) => {
            if (nativeEvent.isPrimary && nativeEvent.button === 0) capture();
        },
    } : { onTouchStart: capture };
}

// Each touch is one physical gesture, so a tap that lands before the previous dart renders
// is distinguishable from a repeated submission of an old context.
const withGesture = (captured: X01InputContext | undefined) => captured && { ...captured, gesture: {} };

type KeyHandler = (key: string, landing: DartLanding, event: GestureResponderEvent) => void;
// The keypad depends only on the multiplier and lock state. Stable handlers keep it from
// re-rendering on every dart.
const Keypad = React.memo(function Keypad({ multiplier, locked, styles, theme, accent, onKeyTouch, onKey }: {
    multiplier: DartMultiplier; locked: boolean; styles: ReturnType<typeof createStyles>; theme: ThemeTokens; accent: string;
    onKeyTouch: (key: string) => void; onKey: KeyHandler;
}) {
    return (
        <>
            {numberRows.map((row, idx) => (
                <View key={idx} style={styles.padRow}>
                    {row.map(n => (
                        <Pressable
                            key={n}
                            accessibilityRole="button"
                            accessibilityLabel={`Score ${n}`}
                            {...pressStart(() => onKeyTouch(`number-${n}`))}
                            onPress={event => onKey(`number-${n}`, { kind: 'number', segment: n, multiplier }, event)}
                            style={({ pressed }) => [styles.key, locked && styles.keyDisabled, { borderColor: multiplier === 1 ? theme.border : accent }, pressed && !locked ? { opacity: 0.85 } : null]}
                            disabled={locked}
                        >
                            <Text style={[styles.keyTop, locked && styles.keyTextDisabled]}>{n}</Text>
                            <Text style={[styles.keyBottom, locked && styles.keyTextDisabled]}>{computeDartScore(n, multiplier)}</Text>
                        </Pressable>
                    ))}
                </View>
            ))}

            <View style={styles.padRow}>
                <Pressable accessibilityRole="button" accessibilityLabel="25"
                    {...pressStart(() => onKeyTouch('outer-bull'))} onPress={event => onKey('outer-bull', { kind: 'bull', multiplier: 1 }, event)}
                    style={({ pressed }) => [styles.key, styles.key25, locked && styles.keyDisabled, pressed && !locked ? { opacity: 0.85 } : null]} disabled={locked}>
                    <Text style={[styles.keyTop, { color: locked ? theme.disabledForeground : theme.onSuccess }]}>25</Text>
                    <Text style={[styles.keyBottom, { color: locked ? theme.disabledForeground : theme.onSuccess }]}>25</Text>
                </Pressable>
                <Pressable accessibilityRole="button" accessibilityLabel="Bull"
                    {...pressStart(() => onKeyTouch('bull'))} onPress={event => onKey('bull', { kind: 'bull', multiplier: 2 }, event)}
                    style={({ pressed }) => [styles.key, styles.keyBull, locked && styles.keyDisabled, pressed && !locked ? { opacity: 0.85 } : null]} disabled={locked}>
                    <Text style={[styles.keyTop, { color: locked ? theme.disabledForeground : theme.onDanger }]}>BULL</Text>
                    <Text style={[styles.keyBottom, { color: locked ? theme.disabledForeground : theme.onDanger }]}>50</Text>
                </Pressable>
            </View>
        </>
    );
});

function isUnpairedPointerClick(event: GestureResponderEvent) {
    return Platform.OS === 'web' && (event.nativeEvent as unknown as MouseEvent).detail > 0;
}

export default function ScoreboardScreen({ navigation, route }: Props) {
    const { fontScale } = useWindowDimensions();
    const theme = useAppTheme();
    const styles = useMemo(() => createStyles(theme), [theme]);
    const showAlert = useAppAlert();
    const focused = useIsFocused();
    const currentMatch = useGameStore(s => s.currentMatch);
    const currentLegState = useGameStore(s => s.currentLegState);
    const legWins = useGameStore(s => s.currentLegWins);
    const players = useGameStore(s => s.players);
    const recordDetailedDart = useGameStore(s => s.recordDetailedDart);
    const checkout = useGameStore(s => s.checkout);
    const undoCheckout = useGameStore(s => s.undoCheckout);
    const undoDart = useGameStore(s => s.undoDart);
    const endTurn = useGameStore(s => s.endTurn);
    const confirmVisit = useGameStore(s => s.confirmX01Visit);
    const checkConfirmation = useGameStore(s => s.checkX01Confirmation);
    const confirmationStatus = useSyncExternalStore(subscribeX01ConfirmationStatus, getX01ConfirmationStatus, getX01ConfirmationStatus);
    const displayedLegId = useGameStore(s => s.currentLegId);
    const abandonMatch = useGameStore(s => s.abandonMatch);

    const [multiplier, setMultiplier] = useState<DartMultiplier>(1);
    const [method, setMethod] = useState<InputMethod>(route?.params?.method ?? 'keypad');
    const [mode, setMode] = useState<DartboardInputMode>(route?.params?.mode ?? 'direct');
    const [highlightTarget, setHighlightTarget] = useState(route?.params?.highlightTarget ?? false);
    const [guideFocused, setGuideFocused] = useState(false);
    const [selecting, setSelecting] = useState(false);
    const [viewport, setViewport] = useState({ width: 0, height: 0 });
    const [headerHeight, setHeaderHeight] = useState(0);
    const [visitHeight, setVisitHeight] = useState(0);
    const [markers, setMarkers] = useState<ReadonlyMap<DartThrow, DartboardSelection>>(() => new Map());
    const [revision, setRevision] = useState(0);
    const latestRevision = useRef(0);
    const focusRevision = useRef(0);
    const undoPress = useRef<{ context: X01InputContext | undefined; held: boolean; revision: number; focus: number } | null>(null);
    const scoringPress = useRef<{ key: string; context: X01InputContext | undefined; revision: number; focus: number } | null>(null);
    const summaryShown = useRef<string | null>(null);

    const currentPlayerId = currentLegState?.currentPlayerId;
    const matchId = currentMatch?.id;
    const context = useMemo<X01InputContext | undefined>(() => (
        matchId && displayedLegId && currentPlayerId && currentLegState
            ? { matchId, legId: displayedLegId, playerId: currentPlayerId, legSnapshot: currentLegState }
            : undefined
    ), [matchId, displayedLegId, currentPlayerId, currentLegState]);
    const selectionKey = useMemo(() => ({ context, revision, headerHeight, visitHeight }), [context, revision, headerHeight, visitHeight]);
    const measured = viewport.width > 0 && headerHeight > 0 && visitHeight > 0;
    const roomy = viewport.height >= 700;
    const compactToolbar = viewport.height > 0 && viewport.height <= 640 && viewport.width >= 304
        && viewport.width <= 460 && fontScale <= 1.15;
    const boardSize = measured ? fitBoardDiameter(
        Math.min(viewport.width, 620) - 2 * contentPadding,
        viewport.height - headerHeight - visitHeight - 2 * (contentPadding + contentGap),
    ) : undefined;
    const turnDarts = currentLegState?.turnDarts ?? emptyTurn;
    const nameOf = (id: string) => players.find(p => p.id === id)?.name ?? 'Player';
    const dartsLeft = Math.max(0, 3 - turnDarts.length);
    const remaining = currentLegState?.scoresByPlayer?.[currentPlayerId ?? ''] ?? 0;
    const policy = resolveVisitCompletionPolicy(currentMatch?.visitCompletionPolicy);
    const visitAction = x01VisitAction(currentLegState, policy);
    const bustPending = visitAction === 'Confirm Bust';
    const checkoutPending = visitAction === 'Confirm Checkout';
    const saving = confirmationStatus.kind === 'saving';
    const recovery = confirmationStatus.kind === 'recovery';
    const storageLocked = saving || recovery;
    const turnLocked = !context || storageLocked || dartsLeft === 0 || currentLegState?.turnStatus !== 'IN_PROGRESS';
    const previousLeg = checkout && !checkout.final && checkout.matchId === matchId ? checkout : undefined;
    const canUndo = !storageLocked && (!!previousLeg || turnDarts.length > 0 || (currentLegState?.visits.length ?? 0) > 0);
    const activeWins = legWins[currentPlayerId ?? ''] ?? 0;
    const activeAverage = currentLegState && currentPlayerId ? getLegAverage(currentLegState, currentPlayerId).toFixed(1) : '0.0';

    useLayoutEffect(() => () => { focusRevision.current++; }, [focused]);
    useLayoutEffect(() => {
        setMarkers(current => {
            const editable = new Map(turnDarts.flatMap(dart => {
                const marker = current.get(dart);
                return marker ? [[dart, marker] as const] : [];
            }));
            return editable.size === current.size ? current : editable;
        });
    }, [turnDarts]);

    const recommendation = useMemo(() => focused && !turnLocked ? getX01Recommendation(remaining, dartsLeft) : null,
        [focused, turnLocked, remaining, dartsLeft]);
    const adviceTitle = recommendation?.kind === 'checkout' ? 'Checkout' : 'Setup';
    const adviceLine = recommendation
        ? recommendation.kind === 'checkout'
            ? [recommendation.nextTarget, ...recommendation.remainingRoute].map(recommendationTargetLabel).join(' → ')
            : `Aim ${recommendationTargetLabel(recommendation.nextTarget)} → leave ${recommendation.remainingAfterNext}`
        : '';

    const openTipDetails = () => {
        if (!recommendation) return;
        if (recommendation.kind === 'checkout') {
            showAlert('Checkout', `Remaining: ${remaining}\nDarts left: ${dartsLeft}\n\nRoute:\n${adviceLine}`);
            return;
        }
        const nextVisit = recommendation.nextVisitRoute.map(recommendationTargetLabel).join(' → ');
        showAlert('Setup', `No checkout with ${dartsLeft} dart${dartsLeft === 1 ? '' : 's'} left.\n\n${adviceLine}\n\nNext visit: ${nextVisit}`);
    };

    const toggleHighlight = () => setHighlightTarget(value => !value);
    const guideKeyboard = Platform.OS === 'web' ? {
        onKeyDown: (event: KeyDownEvent) => {
            const { key, repeat } = event.nativeEvent;
            // React Native Web handles Enter on Pressable, but skips Space for switch roles.
            if (key !== ' ') return;
            event.preventDefault();
            if (!repeat) toggleHighlight();
        },
    } : {};

    const confirmExit = useCallback(() => {
        if (storageLocked) return;
        showAlert('Exit match?', 'You will lose the current in-progress match.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Exit', style: 'destructive', onPress: () => {
                const { kind } = getX01ConfirmationStatus();
                if (kind === 'saving' || kind === 'recovery') return;
                afterSave(abandonMatch(), navigation, () => navigation.navigate('Home'));
            } },
        ]);
    }, [abandonMatch, navigation, showAlert, storageLocked]);

    useLayoutEffect(() => {
        navigation.setOptions({
            headerLeft: () => (
                <Pressable disabled={storageLocked} onPress={confirmExit} style={{ paddingHorizontal: 12, paddingVertical: 6 }}>
                    <Text style={{ fontWeight: '800', color: storageLocked ? theme.disabledForeground : theme.foreground }}>Exit</Text>
                </Pressable>
            ),
        });
    }, [navigation, confirmExit, storageLocked, theme.foreground, theme.disabledForeground]);

    // Keypad handlers read the latest render through refs, with the same checks as capturePress.
    const live = useRef({ context, revision });
    live.current = { context, revision };
    const pushRef = useRef<(landing: DartLanding, captured: X01InputContext) => void>(() => undefined);
    const onKeyTouch = useCallback((key: string) => {
        scoringPress.current = { key, context: withGesture(live.current.context), revision: live.current.revision, focus: focusRevision.current };
    }, []);
    const onKey = useCallback<KeyHandler>((key, landing, event) => {
        const press = scoringPress.current;
        scoringPress.current = null;
        if (!press && isUnpairedPointerClick(event)) return;
        const { context: shown, revision: rendered } = live.current;
        const captured = press ? press.context : shown;
        if (!captured || rendered !== latestRevision.current || !navigation.isFocused()) return;
        if (press && (press.key !== key || press.revision !== rendered || press.focus !== focusRevision.current)) return;
        pushRef.current(landing, captured);
    }, [navigation]);

    if (!currentMatch || !currentLegState || !currentPlayerId) {
        return (
            <View style={styles.center}>
                <Text style={{ color: theme.foreground }}>No active match.</Text>
                <MiniButton label="Back" onPress={() => navigation.navigate('Home')} variant="primary" />
            </View>
        );
    }

    const handleResult = (result: X01InputResult) => {
        if (result.outcome === 'match-completed' && result.matchId && summaryShown.current !== result.matchId) {
            const match = result.state.matches.find(item => item.id === result.matchId);
            const leg = match?.legs[match.legs.length - 1];
            const visit = leg?.visits[leg.visits.length - 1];
            if (!visit?.isCheckout) return;
            summaryShown.current = result.matchId;
            navigation.replace('MatchSummary', { matchId: result.matchId, visitId: visit.id,
                scoring: { method, mode, highlightTarget } });
        }
    };
    const cancelPending = () => {
        latestRevision.current++;
        setRevision(latestRevision.current);
    };
    const changeMethod = (next: InputMethod) => {
        if (next === method) return;
        cancelPending();
        setMethod(next);
    };
    const changeBoardMode = (next: DartboardInputMode) => {
        if (next === mode) return;
        cancelPending();
        setMode(next);
    };
    const renderGuide = (compact: boolean) => (
        <Pressable accessibilityRole="switch" accessibilityLabel="Highlight target"
            aria-checked={highlightTarget} accessibilityState={{ checked: highlightTarget }}
            {...guideKeyboard} onPress={toggleHighlight}
            onFocus={() => setGuideFocused(true)} onBlur={() => setGuideFocused(false)}
            style={[styles.highlightToggle, compact && styles.compactGuide, highlightTarget && styles.highlightToggleOn,
                guideFocused && styles.guideFocus]}>
            <Text style={[styles.highlightLabel, highlightTarget && { color: theme.accent }]} numberOfLines={1}>
                {highlightTarget ? '✓ Guide' : 'Guide'}
            </Text>
        </Pressable>
    );
    const statusLine = saving ? 'Saving visit…' : recovery ? 'Save needs checking'
        : bustPending ? 'Bust pending · 0 credited' : checkoutPending ? 'Checkout pending'
            : visitAction === 'Confirm Visit' ? 'Visit ready to confirm' : null;
    const renderAdvice = (compact: boolean) => {
        if (statusLine) return (
            <View style={[styles.tipBar, compact && styles.compactAdvice]}>
                <Text testID="x01-advice-status" accessibilityLiveRegion="polite" style={styles.tipLine}>{statusLine}</Text>
            </View>
        );
        if (!recommendation) return compact ? <View style={styles.emptyAdvice} /> : null;
        return (
            <Pressable testID="x01-recommendation" accessibilityRole="button"
                accessibilityLabel={`${adviceTitle}: ${adviceLine}`} accessibilityHint="Show route details"
                onPress={openTipDetails} style={({ pressed }) => [styles.tipBar, compact && styles.compactAdvice, pressed && { opacity: 0.88 }]}>
                {compact ? (
                    <Text style={styles.compactAdviceText} numberOfLines={1}>
                        {adviceTitle} · {recommendationTargetLabel(recommendation.nextTarget)}
                    </Text>
                ) : (
                    <>
                        <Text style={styles.tipTitle}>{adviceTitle}</Text>
                        <Text style={styles.tipLine} numberOfLines={fontScale > 1.15 ? undefined : 1}>{adviceLine}</Text>
                    </>
                )}
            </Pressable>
        );
    };

    const confirm = (captured: X01InputContext) => {
        const focusAtStart = focusRevision.current;
        if (!recovery && policy === 'automatic') {
            afterSave(endTurn(captured.legId, captured), navigation, handleResult);
            return;
        }
        const pending = recovery ? checkConfirmation() : confirmVisit(captured);
        void pending.then(result => {
            if (result && focusAtStart === focusRevision.current && navigation.isFocused()) handleResult(result);
        });
    };
    const recordDart = (input: DetailedDartInput, captured: X01InputContext, selection?: DartboardSelection) => {
        if (!navigation.isFocused()) return;
        const focus = focusRevision.current;
        afterSave(recordDetailedDart(input, captured), navigation, result => {
            if (!result || focus !== focusRevision.current) return;
            if (result.outcome === 'dart-recorded' && selection) {
                const editable = result.state.currentLegState?.turnDarts;
                const accepted = editable?.[editable.length - 1];
                if (accepted) setMarkers(current => new Map(current).set(accepted, selection));
            }
            handleResult(result);
        });
    };
    const beginSelection = () => {
        if (!context || turnLocked || method !== 'dartboard' || !focused
            || !navigation.isFocused() || revision !== latestRevision.current) return null;
        const focusAtStart = focusRevision.current;
        const gesture = withGesture(context)!;
        return singleDartSubmission(({ input, selection }) => {
            if (revision === latestRevision.current && focusAtStart === focusRevision.current) {
                recordDart(input, gesture, selection);
            }
        });
    };
    const pushKeypadDart = (landing: DartLanding, captured: X01InputContext) => {
        recordDart({ kind: 'dart', source: 'keypad', landing }, captured);
        setMultiplier(1);
    };
    pushRef.current = pushKeypadDart;
    const capturePress = (key: string, submit: (captured: X01InputContext) => void) => ({
        ...pressStart(() => {
            scoringPress.current = { key, context: withGesture(context), revision, focus: focusRevision.current };
        }),
        onPress: (event: GestureResponderEvent) => {
            const press = scoringPress.current;
            scoringPress.current = null;
            if (!press && isUnpairedPointerClick(event)) return;
            const captured = press ? press.context : context;
            if (!captured || revision !== latestRevision.current || !navigation.isFocused()) return;
            if (press && (press.key !== key || press.revision !== revision || press.focus !== focusRevision.current)) return;
            submit(captured);
        },
    });
    const onUndo = (whole: boolean, event: GestureResponderEvent) => {
        const press = undoPress.current;
        if (press?.held) {
            if (!whole) undoPress.current = null;
            return;
        }
        if (!press && (whole || isUnpairedPointerClick(event))) return;
        const captured = press ? press.context : context;
        undoPress.current = whole ? { context: withGesture(captured), held: true, revision, focus: focusRevision.current } : null;
        if (revision !== latestRevision.current || (press && (press.revision !== revision || press.focus !== focusRevision.current))) return;
        cancelPending();
        if (captured && navigation.isFocused()) {
            if (previousLeg) {
                if (!whole && captured.legSnapshot === currentLegState) void undoCheckout(previousLeg);
            } else undoDart(captured, whole);
        }
    };

    const accent = multiplierColor(multiplier, theme);
    const headToHead = currentMatch.playerIds.length === 2;
    const editableMarkers = turnDarts.flatMap((dart, index) => {
        const selection = markers.get(dart);
        return selection ? [{ index, selection }] : [];
    });

    return (
        <SafeAreaView style={styles.screen} edges={['left', 'right', 'bottom']}>
            <ScrollView style={styles.screen} contentContainerStyle={styles.content} scrollEnabled={!selecting}
                onLayout={({ nativeEvent: { layout } }) => {
                    const width = Math.floor(layout.width);
                    const height = Math.floor(layout.height);
                    setViewport(current => current.width === width && current.height === height ? current : { width, height });
                }}>
                <View style={styles.header} onLayout={event => setHeaderHeight(Math.ceil(event.nativeEvent.layout.height))}>
                    <View style={[styles.scores, roomy && styles.roomyScores, headToHead && styles.headToHead]}>
                        <View style={[styles.playerLine, headToHead && styles.primaryPlayer]}>
                            <View style={styles.playerInfo}>
                                <Text style={styles.playerMeta}>Leg {currentMatch.legs.length + 1} · Best of {currentMatch.bestOfLegs ?? 1}</Text>
                                <Text style={styles.activeName} numberOfLines={1}>{nameOf(currentPlayerId)}</Text>
                                <Text style={styles.playerMeta} numberOfLines={compactToolbar ? 1 : undefined}
                                    accessibilityLabel={`${activeWins} leg wins, average ${activeAverage}`}>
                                    {compactToolbar ? `${activeWins}W · ${activeAverage} avg` : `${activeWins} leg wins · Avg ${activeAverage}`}
                                </Text>
                            </View>
                            <Text testID="x01-remaining" accessibilityLabel={`${remaining} remaining`} style={styles.activeRemaining}>{remaining}</Text>
                        </View>
                        {currentMatch.playerIds.length > 1 && (
                            <View style={[styles.opponents, headToHead && styles.headToHeadOpponent]}>
                                {currentMatch.playerIds.filter(pid => pid !== currentPlayerId).map(pid => (
                                    <View key={pid} style={styles.opponent}>
                                        <View style={styles.playerInfo}>
                                            <Text style={styles.playerName} numberOfLines={1}>{nameOf(pid)}</Text>
                                            <Text style={styles.playerMeta}>{legWins[pid] ?? 0}W · {getLegAverage(currentLegState, pid).toFixed(1)} avg</Text>
                                        </View>
                                        <Text style={styles.remaining}>{currentLegState.scoresByPlayer[pid]}</Text>
                                    </View>
                                ))}
                            </View>
                        )}
                    </View>

                    {compactToolbar ? (
                        <View testID="x01-compact-toolbar" style={styles.compactToolbar}>
                            <Pressable testID="x01-compact-input" accessibilityRole="button"
                                accessibilityLabel={method === 'dartboard' ? 'Use Keypad' : 'Use Dartboard'}
                                onPress={() => changeMethod(method === 'dartboard' ? 'keypad' : 'dartboard')} style={styles.compactInput}>
                                <Text style={styles.highlightLabel}>{method === 'dartboard' ? 'Keypad' : 'Board'}</Text>
                            </Pressable>
                            {method === 'dartboard' && <ScoreboardModeMenu mode={mode} onChange={changeBoardMode} />}
                            {renderAdvice(true)}
                            {method === 'dartboard' && renderGuide(true)}
                        </View>
                    ) : (
                        <>
                            <View style={styles.adviceRow}>
                                {renderAdvice(false)}
                                {method === 'dartboard' && renderGuide(false)}
                            </View>
                            <View style={styles.inputToolbar}>
                                <View style={styles.methodGroup}>
                                    <InputModeSelector compact label="Scoring input" options={methods} value={method} onChange={changeMethod} />
                                </View>
                                {method === 'dartboard' && (
                                    <View style={styles.modeGroup}>
                                        <DartboardInputModeSelector compact mode={mode} onChange={changeBoardMode} />
                                    </View>
                                )}
                            </View>
                        </>
                    )}
                </View>

                {method === 'dartboard' ? (
                    focused && (
                        <View style={[styles.boardStage, !measured && styles.measuring]}>
                            <VisualDartboard mode={mode} disabled={turnLocked} markers={editableMarkers}
                                recommendationTarget={highlightTarget ? recommendation?.nextTarget : undefined}
                                size={boardSize} viewport={viewport} showInstructions={false}
                                selectionKey={selectionKey} beginSelection={beginSelection} onSelectingChange={setSelecting} />
                        </View>
                    )
                ) : (
                    <View style={styles.pad}>
                        <View style={styles.multRow}>
                            {([1, 2, 3] as DartMultiplier[]).map((m: DartMultiplier) => {
                                const selected = multiplier === m;
                                const col = multiplierColor(m, theme);
                                const selectedText = m === 1 ? theme.background : m === 2 ? theme.onAccent : theme.onDanger;
                                const label = m === 1 ? 'S' : m === 2 ? 'D' : 'T';
                                return (
                                    <Pressable
                                        key={m}
                                        accessibilityRole="button"
                                        accessibilityLabel={m === 1 ? 'Single multiplier' : m === 2 ? 'Double multiplier' : 'Treble multiplier'}
                                        onPress={() => setMultiplier(m)}
                                        style={({ pressed }) => [styles.multBtn, { borderColor: col }, selected && { backgroundColor: col, borderColor: col }, pressed && { opacity: 0.9 }]}
                                    >
                                        <Text style={[styles.multText, selected && { color: selectedText }]}>{label}</Text>
                                        <Text style={[styles.multSub, selected && { color: selectedText }]}>{m === 1 ? 'Single' : m === 2 ? 'Double' : 'Triple'}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>

                        <Keypad multiplier={multiplier} locked={turnLocked} styles={styles} theme={theme} accent={accent}
                            onKeyTouch={onKeyTouch} onKey={onKey} />
                    </View>
                )}

                <View style={[styles.visitPanel, roomy && styles.roomyVisit]} onLayout={event => setVisitHeight(Math.ceil(event.nativeEvent.layout.height))}>
                    <DartboardVisitCards compact={!roomy} totalLabel={bustPending ? 'Attempted' : undefined}
                        darts={turnDarts.map(dart => ({ notation: formatDart(dart), score: dart.score }))} />
                    {confirmationStatus.kind === 'retry' && (
                        <Text style={styles.saveNotice} accessibilityLiveRegion="polite">Visit not saved. Try again or use Undo.</Text>
                    )}
                    {confirmationStatus.kind === 'recovery' && (
                        <Text style={styles.saveNotice} accessibilityLiveRegion="polite">
                            {confirmationStatus.reason === 'unreadable'
                                ? 'Could not verify the save. Use Check Save before scoring again.'
                                : 'Saved game changed unexpectedly. Use Check Save, or restart to load the last saved game.'}
                        </Text>
                    )}
                    <View style={styles.actionsRow}>
                        <MiniButton label="Miss" disabled={turnLocked} {...capturePress('miss', captured => {
                            cancelPending();
                            recordDart({ kind: 'dart', source: method, landing: { kind: 'miss' } }, captured);
                            if (method === 'keypad') setMultiplier(1);
                        })} />
                        <MiniButton label="Undo" disabled={!canUndo}
                            {...pressStart(() => { undoPress.current = { context: withGesture(context), held: false, revision, focus: focusRevision.current }; })}
                            onPress={event => onUndo(false, event)} onLongPress={event => onUndo(true, event)} />
                        <MiniButton label={saving ? 'Saving…' : recovery ? 'Check Save' : visitAction ?? 'End Turn'}
                            disabled={saving || (!recovery && !visitAction)} variant="primary" {...capturePress('end', captured => {
                            cancelPending();
                            confirm(captured);
                        })} />
                    </View>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

const createStyles = (theme: ThemeTokens) => StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.background },
    content: { flexGrow: 1, width: '100%', maxWidth: 620, alignSelf: 'center', padding: contentPadding, gap: contentGap },
    header: { gap: contentGap },
    compactToolbar: { flexDirection: 'row', alignItems: 'stretch', minHeight: 44, gap: 4 },
    compactInput: { minWidth: 55, minHeight: 44, alignItems: 'center', justifyContent: 'center',
        borderRadius: 8, backgroundColor: theme.surface, paddingHorizontal: 4 },
    compactGuide: { width: 60, paddingHorizontal: 2 },
    emptyAdvice: { flex: 1 },
    compactAdvice: { paddingHorizontal: 5 },
    compactAdviceText: { flexShrink: 1, color: theme.foreground, fontSize: 11, fontWeight: '800' },
    inputToolbar: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    methodGroup: { flexBasis: 122, flexGrow: 2 },
    modeGroup: { flexBasis: 174, flexGrow: 3 },
    boardStage: { flexGrow: 1, justifyContent: 'center' },
    visitPanel: { borderRadius: 12, padding: 8, gap: 7, backgroundColor: theme.surface },
    saveNotice: { fontSize: 12, color: theme.danger },
    roomyVisit: { padding: 12, gap: 9 },
    measuring: { opacity: 0 },
    center: { backgroundColor: theme.background, flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
    scores: { paddingHorizontal: 6, paddingVertical: 5, gap: 6 },
    roomyScores: { paddingVertical: 10 },
    headToHead: { flexDirection: 'row', alignItems: 'stretch', gap: 10 },
    primaryPlayer: { flex: 2, minWidth: 0 },
    headToHeadOpponent: { flex: 1, minWidth: 0, borderTopWidth: 0, paddingLeft: 4, alignItems: 'center' },
    playerLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    opponents: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, borderTopWidth: 1, borderTopColor: theme.border, paddingTop: 3 },
    opponent: { minWidth: 82, flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
    playerInfo: { flex: 1, minWidth: 0 },
    activeName: { fontSize: 18, fontWeight: '900', color: theme.foreground },
    activeRemaining: { fontSize: 52, lineHeight: 57, fontWeight: '900', fontVariant: ['tabular-nums'], color: theme.accent },
    playerName: { fontSize: 13, fontWeight: '900', color: theme.foreground },
    playerMeta: { fontSize: 11, color: theme.muted },
    remaining: { fontSize: 17, fontWeight: '900', color: theme.foreground },
    actionsRow: { flexDirection: 'row', gap: 6 },
    miniBtn: { flexGrow: 1, minHeight: 44, borderColor: theme.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
    miniBtnText: { fontSize: 13, fontWeight: '900', textAlign: 'center' },
    adviceRow: { minHeight: 44, flexDirection: 'row', alignItems: 'stretch', justifyContent: 'flex-end', gap: 6 },
    tipBar: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', backgroundColor: theme.surface, borderRadius: 8, paddingHorizontal: 8, gap: 6 },
    highlightToggle: { minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center',
        borderWidth: 1, borderColor: theme.border, borderRadius: 8 },
    highlightToggleOn: { backgroundColor: theme.selectedSurface, borderColor: theme.accent },
    guideFocus: { borderColor: theme.foreground, shadowColor: theme.foreground, shadowOpacity: 0.5, shadowRadius: 2, elevation: 2 },
    highlightLabel: { fontSize: 12, fontWeight: '700', color: theme.foreground },
    tipTitle: { fontSize: 12, fontWeight: '900', color: theme.accent },
    tipLine: { flex: 1, fontSize: 13, fontWeight: '900', color: theme.foreground },
    multRow: { flexDirection: 'row', gap: 6 },
    multBtn: { borderColor: theme.border, flex: 1, minHeight: 44, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface },
    multText: { fontSize: 16, fontWeight: '900', color: theme.foreground },
    multSub: { marginTop: 2, fontSize: 11, fontWeight: '800', color: theme.muted },
    pad: { flexGrow: 1, justifyContent: 'center', gap: 6 },
    padRow: { flexDirection: 'row', gap: 6 },
    key: { flex: 1, minHeight: 44, borderWidth: 1, borderColor: theme.border, borderRadius: 10, backgroundColor: theme.surfaceRaised, alignItems: 'center', justifyContent: 'center', paddingVertical: 4 },
    keyDisabled: { backgroundColor: theme.disabledSurface, borderColor: theme.border },
    keyTextDisabled: { color: theme.disabledForeground },
    keyTop: { fontSize: 16, fontWeight: '900', color: theme.foreground },
    keyBottom: { marginTop: 2, fontSize: 12, fontWeight: '800', color: theme.muted },
    key25: { backgroundColor: theme.success, borderColor: theme.success },
    keyBull: { backgroundColor: theme.danger, borderColor: theme.danger },
});
