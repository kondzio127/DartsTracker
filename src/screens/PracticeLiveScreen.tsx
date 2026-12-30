import { afterSave } from '../store/afterSave';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { capturePracticeInput, readPractice } from '../application/practiceOperations';
import { focusPracticeAction, formatAccuracy, PracticeConfirm, PracticeDialog, PracticeFrame, PracticeSaveNotice, practiceStyles, usePracticeState } from '../components/PracticePresentation';
import { InputModeSelector } from '../components/DartboardInputModeSelector';
import { fitBoardDiameter } from '../components/dartboardLayout';
import { landingLabel } from '../components/DartboardVisitCards';
import { PracticeInputButton, PracticeLandingGrid } from '../components/PracticeLandingGrid';
import VisualDartboard from '../components/VisualDartboard';
import { clockStandings, practiceOutcome, replayClock } from '../engine/practiceAroundTheClock';
import type { DartboardInputMode, DartboardSelection, SubmitBoardDart } from '../engine/dartboardSelection';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { useGameStore } from '../store/gameStore';
import { practiceInputs, usePracticePreferenceHydration, usePracticePreferences, type PracticeInput } from '../store/practicePreferencesStore';
import Button from '../theme/ThemedButton';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';
import type { DartMultiplier } from '../types/domain';
import type { DartLanding } from '../types/scoring';
import type { PracticeObservation, ReportedTargetOutcome } from '../types/practice';
import { getPracticePlayerStats } from '../utils/practiceStats';

type Props = NativeStackScreenProps<RootStackParamList, 'PracticeLive'>;
const boardModes = [{ id: 'direct', label: 'Direct' }, { id: 'precision', label: 'Precision' }, { id: 'assisted', label: 'Assisted' }] as const;

export default function PracticeLiveScreen({ navigation, route }: Props) {
    const { sessionId } = route.params;
    const theme = useAppTheme();
    const focused = useIsFocused();
    const { width, height, fontScale } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const { data, writable, locked } = usePracticeState();
    const hydration = usePracticePreferenceHydration();
    const defaults = usePracticePreferences();
    const displayed = data?.current?.id === sessionId ? data.current : undefined;
    const change = useGameStore(state => state.changePractice);
    const record = useGameStore(state => state.recordPracticeAttempt);
    const players = useGameStore(state => state.players);
    const playerName = (id: string) => players.find(player => player.id === id)?.name ?? 'Unknown player';
    const [inputOverride, setInput] = useState(route.params.input);
    const [modeOverride, setMode] = useState<DartboardInputMode>();
    const [highlightOverride, setHighlight] = useState<boolean>();
    const [multiplier, setMultiplier] = useState<DartMultiplier>(1);
    const [selecting, setSelecting] = useState(false);
    const [menu, setMenu] = useState<'session' | 'mode' | 'abandon'>();
    const [points, setPoints] = useState<ReadonlyMap<number, DartboardSelection>>(new Map());
    const [measure, setMeasure] = useState({ available: 0, top: 0, controls: 0 });
    const interaction = useRef(0);
    const navigated = useRef(false);
    const sessionTrigger = useRef<React.ElementRef<typeof Pressable>>(null);
    const modeTrigger = useRef<React.ElementRef<typeof Pressable>>(null);
    const menuClose = useRef<React.ElementRef<typeof Pressable>>(null);
    const input = inputOverride ?? defaults.input;
    const mode = modeOverride ?? defaults.dartboardMode;
    const highlight = highlightOverride ?? defaults.highlight;
    const canInput = focused && writable && !locked && hydration === 'ready' && displayed?.status === 'active' && !menu;

    const openSessionMenu = useCallback(() => {
        interaction.current++;
        setSelecting(false);
        setMenu('session');
    }, []);
    useLayoutEffect(() => {
        navigation.setOptions({
            headerRight: () => <Pressable ref={sessionTrigger} accessibilityRole="button" accessibilityLabel="Session controls"
                onPress={openSessionMenu} style={[styles.headerAction, { backgroundColor: theme.selectedSurface }]}>
                <Text style={{ fontWeight: '700' }}>Session</Text>
            </Pressable>,
        });
    }, [navigation, openSessionMenu, theme.selectedSurface]);
    useFocusEffect(useCallback(() => () => {
        interaction.current++;
        useGameStore.getState().changePractice({ type: 'pause', sessionId });
    }, [sessionId]));
    useEffect(() => {
        if (!focused || navigated.current || data?.reviewSessionId !== sessionId) return;
        navigated.current = true;
        navigation.replace('PracticeResults', { sessionId, review: true });
    }, [focused, data?.reviewSessionId, navigation, sessionId]);

    function dismissMenu() {
        const trigger = menu === 'mode' ? modeTrigger : sessionTrigger;
        setMenu(undefined);
        requestAnimationFrame(() => focusPracticeAction(trigger.current));
    }

    function chooseInput(value: PracticeInput) {
        if (value === input) return;
        interaction.current++;
        setMultiplier(1);
        setSelecting(false);
        setInput(value);
    }

    function beginAttempt() {
        const captured = canInput && displayed && capturePracticeInput(displayed);
        if (!captured || !navigation.isFocused()) return null;
        const context = { ...captured, gesture: {} };
        const revision = interaction.current;
        let used = false;
        return (observation: PracticeObservation, selection?: DartboardSelection) => {
            if (used || interaction.current !== revision || !navigation.isFocused()) return;
            used = true;
            afterSave(record(context, observation), navigation, result => {
                if (!result) return;
                if ((observation.kind === 'dart' && observation.landing.kind === 'number') || context.turn.dartSlot === 2) setMultiplier(1);
                if (selection && observation.kind === 'dart' && observation.source === 'dartboard') {
                    setPoints(previous => new Map([...previous, [result.attempt.ordinal, selection] as const].slice(-6)));
                }
            });
        };
    }

    function begin(): SubmitBoardDart | null {
        const submit = beginAttempt();
        return submit ? ({ input: observation, selection }) => submit(observation, selection) : null;
    }

    function beginLanding(landing: DartLanding) {
        const submit = beginAttempt();
        return submit ? () => submit({ kind: 'dart', source: 'keypad', landing }) : null;
    }

    function beginQuick(outcome: ReportedTargetOutcome) {
        const submit = beginAttempt();
        return submit ? () => submit({ kind: 'reported-outcome', outcome }) : null;
    }

    function beginUndo() {
        if (!canInput || !displayed) return null;
        const revision = interaction.current;
        return () => {
            if (revision !== interaction.current || !navigation.isFocused()
                || readPractice(useGameStore.getState().practice).data?.current !== displayed) return;
            afterSave(change({ type: 'undo', sessionId }), navigation, () => {
                interaction.current++;
                setSelecting(false);
                setMultiplier(1);
            });
        };
    }

    function leave(type: 'pause' | 'abandon') {
        interaction.current++;
        setMenu(undefined);
        afterSave(change({ type, sessionId }), navigation, () => navigation.popTo('PracticeArena'));
    }

    if (!displayed || !writable || displayed.status !== 'active') {
        return <PracticeFrame><Text>Return to the Practice Arena to continue.</Text>
            <Button label="Back to Practice Arena" onPress={() => navigation.popTo('PracticeArena')} />
            <PracticeSaveNotice /></PracticeFrame>;
    }

    const { progress } = replayClock(displayed);
    const context = capturePracticeInput(displayed);
    if (!context) return null;
    const { playerId, target, dartSlot } = context.turn;
    const segment = target.segment;
    const stats = getPracticePlayerStats(displayed, playerId);
    const markers = displayed.attempts.slice(displayed.attempts.length - dartSlot).flatMap((attempt, index) => {
        const selection = points.get(attempt.ordinal);
        return selection ? [{ index, selection }] : [];
    });
    const recent = displayed.attempts.slice(-3);
    const standings = clockStandings(displayed.playerIds, progress);
    const contentWidth = width - insets.left - insets.right;
    const boardSize = fitBoardDiameter(contentWidth - 20, measure.available && measure.top && measure.controls
        ? measure.available - insets.bottom - measure.top - measure.controls - 21 : height - 375);
    const stackToolbar = fontScale > 1.2 || contentWidth < 308;
    const updateMeasure = (field: keyof typeof measure, value: number) => {
        const pixels = Math.ceil(value);
        setMeasure(previous => previous[field] === pixels ? previous : { ...previous, [field]: pixels });
    };

    return (
        <View testID="practice-live" style={[styles.grow, { paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: insets.bottom }]}
            onLayout={event => updateMeasure('available', event.nativeEvent.layout.height)}>
            <ScrollView scrollEnabled={!selecting} contentContainerStyle={styles.live}>
                <View onLayout={event => updateMeasure('top', event.nativeEvent.layout.height)} style={styles.top}>
                    <View style={[styles.targetCard, { backgroundColor: theme.surface, borderLeftColor: theme.accent }]}>
                        <View style={styles.targetLine}>
                            <Text accessibilityRole="header" accessibilityLiveRegion="polite" testID="practice-target" style={styles.target}>Target {segment}</Text>
                            <Text testID="practice-turn" style={{ color: theme.muted }}>{playerName(playerId)} · Dart {dartSlot + 1}/3</Text>
                        </View>
                        <Text accessibilityLabel={'Hit single ' + segment + ', double ' + segment + ' or treble ' + segment}
                            style={styles.targetInstruction}>Hit S{segment}, D{segment} or T{segment}</Text>
                    </View>
                    {standings.length > 1 && <View style={styles.standings} accessibilityLabel="Practice standings">
                        {Array.from({ length: Math.ceil(standings.length / 2) }, (_, row) => <View key={row} style={styles.standingsRow}>
                            {standings.slice(row * 2, row * 2 + 2).map(item => <View key={item.id} testID={'practice-standing-' + item.id}
                                style={[styles.standing, { backgroundColor: item.active ? theme.selectedSurface : theme.surface,
                                    borderColor: item.active ? theme.accent : theme.surface }]}>
                                <Text style={styles.standingName}>{playerName(item.id)}</Text>
                                <View style={styles.flags}>
                                    <Text style={styles.standingNumber}>{item.completed}/20</Text>
                                    {item.active && <Text style={[styles.flag, { color: theme.accent }]}>Active</Text>}
                                    {item.lead && <Text style={[styles.flag, { color: theme.warning }]}>{item.lead}</Text>}
                                </View>
                                {height >= 740 && fontScale <= 1.2 && <View accessible={false} aria-hidden
                                    style={[styles.progress, { backgroundColor: theme.border }]}>
                                    <View style={[styles.progress, { backgroundColor: theme.accent, width: `${item.completed * 5}%` }]} />
                                </View>}
                            </View>)}
                        </View>)}
                    </View>}
                    {hydration === 'ready' ? <View style={stackToolbar ? styles.top : styles.toolbar}>
                        <View style={styles.tabs}><InputModeSelector compact label="Practice scoring input" options={practiceInputs}
                            value={input} onChange={chooseInput} /></View>
                        {input === 'dartboard' && <Pressable ref={modeTrigger} accessibilityRole="button"
                            accessibilityLabel={'Dartboard mode, ' + boardModes.find(option => option.id === mode)?.label}
                            accessibilityState={{ expanded: menu === 'mode' }} aria-expanded={menu === 'mode'} onPress={() => {
                                interaction.current++;
                                setSelecting(false);
                                setMenu('mode');
                            }} style={[styles.mode, { backgroundColor: theme.surfaceRaised }]}>
                            <Text style={styles.modeLabel}>{boardModes.find(option => option.id === mode)?.label} ▾</Text>
                        </Pressable>}
                    </View> : <Text accessibilityLiveRegion="polite">{hydration === 'loading' ? 'Loading practice preferences…' : 'Practice preferences could not be loaded.'}</Text>}
                </View>
                {hydration !== 'ready' && hydration !== 'loading' && <Button label="Retry preferences" onPress={() => { void usePracticePreferences.persist.rehydrate(); }} />}
                {hydration === 'ready' && (input === 'grid'
                    ? <PracticeLandingGrid target={segment} multiplier={multiplier} onMultiplier={setMultiplier} disabled={!canInput}
                        canUndo={recent.length > 0} beginLanding={beginLanding} beginUndo={beginUndo} />
                    : input === 'quick' ? <View style={styles.quick}>
                        <View style={styles.actions}>
                            <PracticeInputButton label="Hit target" primary disabled={!canInput} begin={() => beginQuick('hit')} />
                            <PracticeInputButton label="Missed target" disabled={!canInput} begin={() => beginQuick('target-missed')} />
                        </View>
                        <Text style={{ color: theme.muted }}>Quick records whether you hit the target. The exact landing is left blank.</Text>
                        <View style={styles.actions}><PracticeInputButton label="Undo" disabled={!canInput || !recent.length} begin={beginUndo} /></View>
                    </View> : <>
                        <VisualDartboard markers={markers} disabled={!canInput} mode={mode} selectionKey={displayed} beginSelection={begin}
                            onSelectingChange={setSelecting} size={boardSize} viewport={{ width, height }} showInstructions={false}
                            recommendationTarget={highlight ? target : undefined} />
                        <View onLayout={event => updateMeasure('controls', event.nativeEvent.layout.height)} style={styles.actions}>
                            <PracticeInputButton label="Miss" disabled={!canInput} begin={() => beginLanding({ kind: 'miss' })} />
                            <PracticeInputButton label="Undo" disabled={!canInput || !recent.length} begin={beginUndo} />
                        </View>
                    </>)}
                <View style={styles.recent}>
                    <Text testID="practice-live-stats" style={{ color: theme.muted }}>{stats.recorded} attempts · {formatAccuracy(stats.accuracy)} accuracy</Text>
                    <View style={styles.recentRow}>
                        <Text style={{ color: theme.muted }}>Recent</Text>
                        {recent.length ? recent.map(({ ordinal, input: dart }) => <Text key={ordinal}
                            accessibilityLabel={dart.kind === 'dart' && dart.landing.kind !== 'miss'
                                ? landingLabel(dart.landing) + (practiceOutcome(dart.intendedTarget, dart) === 'hit' ? ', target hit' : ', off target') : undefined}
                            style={[styles.dart, { backgroundColor: theme.surfaceRaised }]}>
                            {dart.kind === 'dart' ? landingLabel(dart.landing)
                                : dart.outcome === 'hit' ? 'Reported hit' : 'Target missed'}
                        </Text>) : <Text style={{ color: theme.muted }}>—</Text>}
                    </View>
                </View>
                <PracticeSaveNotice />
            </ScrollView>
            {(menu === 'session' || menu === 'mode') && <PracticeDialog label={menu === 'mode' ? 'Dartboard mode' : 'Session controls'} onClose={dismissMenu}
                onShow={() => requestAnimationFrame(() => focusPracticeAction(menuClose.current))}>
                <View style={styles.targetLine}>
                    <Text accessibilityRole="header" style={practiceStyles.heading}>{menu === 'mode' ? 'Dartboard mode' : 'Session controls'}</Text>
                    <Pressable ref={menuClose} accessibilityRole="button" accessibilityLabel="Close menu" onPress={dismissMenu} style={styles.headerAction}><Text>Close</Text></Pressable>
                </View>
                {menu === 'mode' ? <InputModeSelector label="Dartboard input mode" options={boardModes} value={mode}
                    onChange={value => { setMode(value); setMultiplier(1); dismissMenu(); }} compact /> : <>
                    <Button label="Pause practice" variant="secondary" disabled={locked} onPress={() => leave('pause')} />
                    <Button label={highlight ? 'Turn target highlighting off' : 'Turn target highlighting on'} variant="ghost"
                        onPress={() => { setHighlight(!highlight); dismissMenu(); }} />
                    <Button label="Abandon practice" variant="danger" disabled={locked} onPress={() => setMenu('abandon')} />
                </>}
            </PracticeDialog>}
            {menu === 'abandon' && <PracticeConfirm title="Abandon practice?" confirmLabel="Abandon and keep in history"
                message="The session and recorded attempts will stay in Practice History."
                cancel={dismissMenu} confirm={() => leave('abandon')} />}
        </View>
    );
}

const styles = StyleSheet.create({
    grow: { flex: 1 },
    live: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: 10, paddingTop: 5, paddingBottom: 20, gap: 5 },
    top: { gap: 5 },
    targetCard: { borderRadius: 12, borderLeftWidth: 3, paddingHorizontal: 9, paddingVertical: 5, gap: 2 },
    targetLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 },
    target: { fontSize: 25, fontWeight: '800' },
    targetInstruction: { fontWeight: '700' },
    standings: { gap: 4 },
    standingsRow: { flexDirection: 'row', gap: 5 },
    standing: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 3 },
    standingName: { fontSize: 13, fontWeight: '700' },
    standingNumber: { fontSize: 12, marginRight: 'auto' },
    flags: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 4 },
    flag: { fontSize: 11, fontWeight: '700' },
    progress: { height: 3, borderRadius: 2 },
    toolbar: { flexDirection: 'row', gap: 5 },
    tabs: { flex: 1, minWidth: 0 },
    mode: { minHeight: 44, minWidth: 74, paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center', borderRadius: 10 },
    modeLabel: { fontSize: 12, fontWeight: '700' },
    actions: { flexDirection: 'row', gap: 5 },
    quick: { gap: 8, paddingVertical: 5 },
    recent: { gap: 4, paddingTop: 2 },
    recentRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5 },
    dart: { borderRadius: 7, paddingHorizontal: 7, paddingVertical: 3, fontWeight: '700' },
    headerAction: { minHeight: 44, minWidth: 52, paddingHorizontal: 8, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
