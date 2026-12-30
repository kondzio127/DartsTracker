import { afterSave } from '../store/afterSave';
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { formatAccuracy, PracticeConfirm, PracticeFrame, PracticeIcon, PracticeSaveNotice, practiceStyles, usePracticeState } from '../components/PracticePresentation';
import { readPractice } from '../application/practiceOperations';
import { clockTurn, replayClock } from '../engine/practiceAroundTheClock';
import { ClockTutorialButton } from '../components/PracticeTutorial';
import { InputModeSelector } from '../components/DartboardInputModeSelector';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { isX01ConfirmationLocked, useGameStore } from '../store/gameStore';
import { practiceInputs, usePracticePreferenceHydration, usePracticePreferences, type PracticeInput } from '../store/practicePreferencesStore';
import Button from '../theme/ThemedButton';
import Card from '../theme/ThemedCard';
import Text from '../theme/ThemedText';
import TextInput from '../theme/ThemedInput';
import { useAppTheme } from '../theme/useAppTheme';
import { getPracticeCompletionStats } from '../utils/practiceStats';

type ArenaProps = NativeStackScreenProps<RootStackParamList, 'PracticeArena'>;
type SetupProps = NativeStackScreenProps<RootStackParamList, 'PracticeSetup'>;

const practiceRules = [{ id: 'standard', label: 'Standard' }, { id: 'classic', label: 'Classic' }] as const;

export default function PracticeArenaScreen({ navigation }: ArenaProps) {
    const { data, writable, locked } = usePracticeState();
    const theme = useAppTheme();
    const change = useGameStore(state => state.changePractice);
    const hasClassic = useGameStore(state => state.aroundTheClockPlayerIds.length > 0 && !state.aroundTheClockWinnerPlayerId);
    const players = useGameStore(state => state.players);
    const current = data?.current;
    const review = data?.history.find(session => session.id === data.reviewSessionId && session.status === 'completed')?.id;
    const completion = data && getPracticeCompletionStats(data.history);
    const turn = current && writable ? clockTurn(current, replayClock(current).progress) : undefined;

    const resume = () => {
        if (!current || !writable || locked) return;
        const resumed = current.status !== 'paused' || change({ type: 'resume', sessionId: current.id });
        afterSave(resumed, navigation, () => navigation.navigate('PracticeLive', { sessionId: current.id }));
    };

    return (
        <PracticeFrame>
            <Text accessibilityRole="header" style={practiceStyles.title}>Practice Arena</Text>
            {current && <Card style={practiceStyles.card}>
                <Text style={[practiceStyles.eyebrow, { color: theme.accent }]}>Unfinished session</Text>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Standard Around the Clock</Text>
                {turn && <Text style={{ color: theme.muted }}>{players.find(player => player.id === turn.playerId)?.name ?? 'Current player'} · Target {turn.target.segment}</Text>}
                <Button label="Resume Standard practice" onPress={resume} disabled={!writable || locked} />
            </Card>}
            {review && <Button label="Review practice result" onPress={() => navigation.navigate('PracticeResults', { sessionId: review, review: true })} />}
            {hasClassic && <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Classic Around the Clock</Text>
                <Button label="Resume Classic practice" onPress={() => navigation.navigate('AroundTheClock')} variant="secondary" />
            </Card>}
            <Card style={[practiceStyles.card, { borderTopWidth: 3, borderTopColor: theme.accent }]}>
                <View style={styles.gameTitle}>
                    <PracticeIcon />
                    <View style={styles.gameCopy}>
                        <Text accessibilityRole="header" style={practiceStyles.heading}>Around the Clock</Text>
                        <Text style={{ color: theme.muted }}>Work through the targets in order, solo or with up to three others.</Text>
                    </View>
                </View>
                <View style={practiceStyles.split}>
                    <Button label="Play" onPress={() => navigation.navigate('PracticeSetup')} disabled={locked}
                        variant={current || hasClassic ? 'secondary' : 'primary'} style={practiceStyles.action} />
                    <ClockTutorialButton />
                </View>
            </Card>
            {!writable && <Text>Some saved practice data could not be read safely. It has been kept for recovery. Starting or editing board practice is unavailable.</Text>}
            <PracticeSaveNotice />
            <View style={practiceStyles.split}>
                <Button label="Practice History" onPress={() => navigation.navigate('History', { mode: 'PRACTICE' })} variant="secondary" style={practiceStyles.action} />
                <Button label="Practice Preferences" onPress={() => navigation.navigate('PracticePreferences')} variant="secondary" style={practiceStyles.action} />
            </View>
            {completion && completion.finished + completion.abandoned + completion.excluded > 0 && <Text style={{ color: theme.muted }}>Standard completion {formatAccuracy(completion.rate)} · {completion.finished} completed / {completion.finished + completion.abandoned} ended
                {completion.excluded > 0 ? ` · ${completion.excluded} unclassifiable` : ''}</Text>}
        </PracticeFrame>
    );
}

export function PracticeSetupScreen({ navigation }: SetupProps) {
    const { data, writable, locked } = usePracticeState();
    const players = useGameStore(state => state.players).filter(player => !player.isHidden);
    const change = useGameStore(state => state.changePractice);
    const classicStarted = useGameStore(state => state.aroundTheClockPlayerIds.length && !state.aroundTheClockWinnerPlayerId
        ? state.aroundTheClockStartedAt ?? '' : undefined);
    const theme = useAppTheme();
    const hydration = usePracticePreferenceHydration();
    const defaultInput = usePracticePreferences(state => state.input);
    const [selected, setSelected] = useState<string[]>([]);
    const [startInput, setStartInput] = useState<PracticeInput>();
    const [rules, setRules] = useState<'standard' | 'classic'>('standard');
    const [maximum, setMaximum] = useState('20');
    const [replacement, setReplacement] = useState<{ kind: 'standard' | 'classic'; id: string }>();
    const maximumValue = Number(maximum);
    const classic = rules === 'classic';
    const current = data?.current;

    const start = (replaceId?: string) => {
        afterSave(change({ type: 'start', playerIds: selected, replaceId }), navigation, () => {
            const current = readPractice(useGameStore.getState().practice).data?.current;
            if (current) navigation.replace('PracticeLive', { sessionId: current.id, input: startInput ?? defaultInput });
        });
    };
    const startClassic = (expectedStart?: string) => {
        const store = useGameStore.getState();
        const currentStart = store.aroundTheClockPlayerIds.length && !store.aroundTheClockWinnerPlayerId
            ? store.aroundTheClockStartedAt ?? '' : undefined;
        if (currentStart !== expectedStart || isX01ConfirmationLocked()
            || !Number.isSafeInteger(maximumValue) || maximumValue < 1
            || !selected.length || selected.some(id => !store.players.some(player => player.id === id && !player.isHidden))) return;
        afterSave(store.startAroundTheClock(selected, maximumValue), navigation, () => navigation.replace('AroundTheClock'));
    };
    function chooseStart() {
        if (classic) {
            if (classicStarted === undefined) startClassic();
            else setReplacement({ kind: 'classic', id: classicStarted });
        } else if (!current) start();
        else setReplacement({ kind: 'standard', id: current.id });
    }

    return (
        <PracticeFrame>
            <Text accessibilityRole="header" style={practiceStyles.title}>Around the Clock</Text>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Players · {selected.length}/4</Text>
                <Text style={{ color: theme.muted }}>Tap players in turn order. Tap again to remove a player.</Text>
                <View style={practiceStyles.split}>{players.map(player => {
                const position = selected.indexOf(player.id);
                return <Button key={player.id} label={position === -1 ? player.name : `${position + 1}. ${player.name}`}
                    variant={position === -1 ? 'secondary' : 'primary'} style={practiceStyles.action}
                    disabled={position === -1 && selected.length >= 4}
                    onPress={() => setSelected(ids => ids.includes(player.id) ? ids.filter(id => id !== player.id)
                        : ids.length < 4 ? [...ids, player.id] : ids)} />;
                })}</View>
                {players.length === 0 && <Button label="Add a player" onPress={() => navigation.navigate('PlayerForm')} variant="secondary" />}
            </Card>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Game rules</Text>
                <InputModeSelector label="Around the Clock rules" options={practiceRules} value={rules} onChange={setRules} compact />
                {classic ? <>
                    <Text>Work from 1 to your chosen maximum. Confirm each target with Hit or Miss. Target 25 is a numbered step.</Text>
                    <View style={practiceStyles.split}>{['20', '25'].map(value => <Button key={value} label={`Maximum ${value}`}
                        variant={value === maximum ? 'primary' : 'secondary'} onPress={() => setMaximum(value)} />)}</View>
                    <TextInput accessibilityLabel="Custom maximum target" keyboardType="number-pad" value={maximum}
                        onChangeText={value => setMaximum(value.replace(/[^0-9]/g, ''))} />
                </> : <Text>Work from 1 to 20, with three darts per turn. Any scoring ring of the active number counts.</Text>}
            </Card>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Scoring input</Text>
                {classic ? <Text style={{ color: theme.muted }}>Classic uses Hit and Miss.</Text>
                    : hydration === 'ready' ? <InputModeSelector label="Starting scoring input" options={practiceInputs}
                        value={startInput ?? defaultInput} onChange={setStartInput} compact />
                    : <Text style={{ color: theme.muted }}>{hydration === 'loading' ? 'Loading practice preferences…' : 'Open Practice Preferences to retry loading the defaults.'}</Text>}
                {!classic && hydration !== 'ready' && hydration !== 'loading' && <Button label="Practice Preferences" onPress={() => navigation.navigate('PracticePreferences')} variant="secondary" />}
            </Card>
            <Button label="Start practice" onPress={chooseStart} disabled={!selected.length || locked
                || (classic ? !Number.isSafeInteger(maximumValue) || maximumValue < 1 : hydration !== 'ready' || !writable || !!data?.reviewSessionId)} />
            <PracticeSaveNotice />
            {replacement && <PracticeConfirm title={`Replace ${replacement.kind === 'classic' ? 'Classic' : 'Standard'} practice?`}
                message={replacement.kind === 'classic' ? 'The unfinished Classic session will be replaced.' : 'The unfinished session will remain in Practice History as abandoned.'}
                confirmLabel={replacement.kind === 'classic' ? 'Replace and start' : 'Abandon and start'}
                cancel={() => setReplacement(undefined)} confirm={() => {
                    setReplacement(undefined);
                    if (replacement.kind === 'classic') startClassic(replacement.id);
                    else start(replacement.id);
                }} />}
        </PracticeFrame>
    );
}

const styles = StyleSheet.create({
    gameTitle: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
    gameCopy: { flex: 1, gap: 4 },
});
