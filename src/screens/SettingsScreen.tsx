import React, { useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/RootNavigator';
import { exportHistory, overview } from '../application/gameplayExport';
import { committedGameplay, useGameStore } from '../store/gameStore';
import { deliverNativeFile } from '../application/nativeExport';
import { preferenceLoadMessage, usePreferenceErrors } from '../store/preferenceStorage';
import { useDefaultsLoad, formats, scores, useX01Preferences } from '../store/x01Preferences';
import { usePracticePreferenceHydration, usePracticePreferences } from '../store/practicePreferencesStore';
import BoardModes, { InputModeSelector } from '../components/DartboardInputModeSelector';
import { PracticeFrame, practiceStyles as styles } from '../components/PracticePresentation';
import ThemePicker from '../theme/ThemePicker';
import { useThemeLoad, useThemeStore } from '../theme/themeStore';
import { useAppTheme } from '../theme/useAppTheme';
import Text from '../theme/ThemedText';
import Button from '../theme/ThemedButton';
import Card from '../theme/ThemedCard';

const version: string = require('../../app.json').expo.version;
const web = Platform.OS === 'web';

async function deliver(json: string, save = false) {
    if (!web) return deliverNativeFile(json, save);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'DartsTracker-' + new Date().toISOString().slice(0, 10) + '.json';
        link.click();
        return 'Download requested. Check your browser downloads.';
    } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
}

function DataManagement() {
    const theme = useAppTheme();
    const state = useGameStore(s => s);
    const rows = useMemo(() => Object.entries(overview(state)), [state]);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    return <Card style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>Data management</Text>
        {rows.map(([label, value]) => <View key={label} style={{ flexDirection: 'row', gap: 10 }}>
            <Text style={{ flex: 1 }}>{label}</Text>
            <Text style={{ fontWeight: '700', color: theme.accent }}>{value ?? 'Unavailable'}</Text>
        </View>)}
        <Text style={{ color: theme.muted, lineHeight: 20 }}>Gameplay stays on this device. Uninstalling the app, clearing its data or losing your device may erase local records.</Text>
        <Text style={{ fontWeight: '700' }}>Gameplay export</Text>
        <Text>Includes all player names, even hidden players, and completed or abandoned history. Excludes unfinished play. This export cannot restore your games.</Text>
        <Text>{web ? 'You decide whether to share the JSON file.' : 'Share a JSON file or save a copy to your device. On iOS choose Save to Files in the share sheet.'}</Text>
        <Button label={busy ? 'Checking saves...' : web ? 'Download gameplay JSON' : 'Share gameplay JSON'} disabled={busy}
            onPress={async () => {
                setBusy(true);
                setMessage(await exportHistory(committedGameplay, deliver));
                setBusy(false);
            }} />
        {Platform.OS === 'android' && <Button label="Save gameplay JSON to device" disabled={busy} variant="secondary" onPress={async () => {
            setBusy(true);
            setMessage(await exportHistory(committedGameplay, json => deliver(json, true)));
            setBusy(false);
        }} />}
        {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </Card>;
}

export default function SettingsScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'Settings'>) {
    const theme = useAppTheme();
    const { defaults: d, update, reset } = useX01Preferences();
    const load = useDefaultsLoad();
    const failed = usePreferenceErrors(errors => Object.values(errors).some(Boolean));
    const practice = usePracticePreferences();
    const practiceLoad = usePracticePreferenceHydration();
    const ready = practiceLoad === 'ready';
    const themeLoad = useThemeLoad();
    const [confirm, setConfirm] = useState(false);
    return <PracticeFrame>
        {failed && <Text accessibilityRole="alert">Some preferences could not be saved. Check device storage and select them again.</Text>}
        <ThemePicker />
        {themeLoad === 'loading' && <Text>Checking saved appearance. Your latest selection will apply when ready.</Text>}
        {themeLoad !== 'ready' && themeLoad !== 'loading' && <>
            <Text accessibilityRole="alert">{preferenceLoadMessage(themeLoad)}</Text>
            <Button label="Retry loading appearance" onPress={() => { void useThemeStore.persist.rehydrate(); }} />
        </>}
        {load === 'loading' && <Text>Loading defaults...</Text>}
        {load !== 'ready' && load !== 'loading' && <>
            <Text accessibilityRole="alert">{preferenceLoadMessage(load)}</Text>
            <Button label="Retry loading X01 defaults" onPress={() => { void useX01Preferences.persist.rehydrate(); }} /></>}
        {load === 'ready' && <Card style={styles.card}>
            <Text accessibilityRole="header" style={styles.heading}>X01 defaults</Text>
            <Text style={{ color: theme.muted }}>For new games only. Adjust the rules in New Game and the controls on the scoreboard.</Text>
            <Text>Starting score</Text>
            <InputModeSelector label="Starting score" value={String(d.startScore)}
                options={scores.map(n => ({ id: String(n), label: String(n) }))} onChange={n => update({ startScore: Number(n) })} />
            <Text>Match format {d.bestOfLegs === 1 ? ' / Single leg' : ' / Best of ' + d.bestOfLegs}</Text>
            <InputModeSelector label="Best of legs" value={String(d.bestOfLegs)}
                options={formats.map(n => ({ id: String(n), label: String(n) }))} onChange={n => update({ bestOfLegs: Number(n) })} />
            <Text>Turn confirmation</Text>
            <InputModeSelector label="Turn confirmation" value={d.visitCompletionPolicy}
                options={[{ id: 'automatic', label: 'Automatic' }, { id: 'manual', label: 'Manual' }] as const}
                onChange={visitCompletionPolicy => update({ visitCompletionPolicy })} />
            <Text>Score entry</Text>
            <InputModeSelector label="Score entry" value={d.method}
                options={[{ id: 'keypad', label: 'Keypad' }, { id: 'dartboard', label: 'Dartboard' }] as const}
                onChange={method => update({ method })} />
            <Text>Dartboard mode</Text>
            <BoardModes mode={d.mode} onChange={mode => update({ mode })} />
            <Text>Checkout guide on board</Text>
            <InputModeSelector label="Checkout guide" value={d.highlightTarget ? 'on' : 'off'}
                options={[{ id: 'on', label: 'On' }, { id: 'off', label: 'Off' }]}
                onChange={v => update({ highlightTarget: v === 'on' })} />
        </Card>}
        <Card style={styles.card}>
            <Text accessibilityRole="header" style={styles.heading}>Around the Clock</Text>
            <Text>Classic uses Hit and Miss. {ready && 'Standard starts with ' + practice.input + '.'}</Text>
            {!ready && practiceLoad !== 'loading' && <Text accessibilityRole="alert">{preferenceLoadMessage(practiceLoad)}</Text>}
            <Button label="Practice Preferences" variant="secondary" onPress={() => navigation.navigate('PracticePreferences')} />
        </Card>
        <DataManagement />
        <Text style={styles.heading}>About DartsTracker</Text>
        <Text style={{ color: theme.muted }}>Version {version} | Play X01 and practise offline.</Text>
        {failed && <Text accessibilityRole="alert">Settings could not be saved. Check available storage and retry.</Text>}
        {confirm ? <>
            <Text>Reset appearance, X01 and practice preferences? This replaces saved preferences, including unreadable or unsupported versions. Players, history, statistics and active games will stay intact.</Text>
            <Button label="Reset preferences only" onPress={() => {
                reset();
                practice.recoverDefaults();
                useThemeStore.getState().reset();
                setConfirm(false);
            }} />
            <Button label="Cancel" variant="secondary" onPress={() => setConfirm(false)} />
        </> : <Button label="Reset Settings to Defaults" variant="secondary" onPress={() => setConfirm(true)} />}
    </PracticeFrame>;
}
