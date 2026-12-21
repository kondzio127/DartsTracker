import React, { useSyncExternalStore } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { registerRootComponent } from 'expo';
import RootNavigator from '../src/navigation/RootNavigator';
import { useAppTheme } from '../src/theme/useAppTheme';
import Button from '../src/theme/ThemedButton';
import { gameplay } from './store';

const messages = {
    starting: 'Starting SQLite…',
    fresh: 'Initialize a new private development database on this installation.',
    recovering: 'Checking saved operations and restoring gameplay…',
    retry: 'The last operation did not commit. Retry the same operation to continue.',
    locked: 'Saved gameplay could not be verified. Writes are locked. Check this installation again.',
};

function AndroidGameplay() {
    const theme = useAppTheme();
    const phase = useSyncExternalStore(gameplay.subscribe, gameplay.phase);
    const pending = useSyncExternalStore(gameplay.subscribe, gameplay.pending);
    const failure = useSyncExternalStore(gameplay.subscribe, gameplay.failure);
    const retry = useSyncExternalStore(gameplay.subscribe, gameplay.canRetry);
    const discard = useSyncExternalStore(gameplay.subscribe, gameplay.canDiscard);
    const full = useSyncExternalStore(gameplay.subscribe, gameplay.full);
    // Saving never covers the screen. Scoring controls disable themselves only while a
    // leg or match result is confirming, or the bounded queue is full (backpressure).
    if (phase === 'ready' || phase === 'saving') return (
        <View collapsable={false} style={{ flex: 1 }}>
            <RootNavigator onStateChange={gameplay.invalidate} />
            {pending > 0 && <View pointerEvents="none" testID="sqlite-pending"
                style={{ position: 'absolute', top: 6, alignSelf: 'center', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2,
                    backgroundColor: full ? theme.accent : theme.surface }}>
                <Text accessibilityLiveRegion="polite" style={{ color: full ? theme.onAccent : theme.foreground, fontSize: 11 }}>
                    {full ? 'Saving… wait' : 'Saving ' + pending + '…'}</Text>
            </View>}
        </View>
    );
    return (
        <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16, backgroundColor: theme.background }}>
            <Text accessibilityRole="alert" style={{ color: theme.foreground, textAlign: 'center' }}>{failure ?? messages[phase]}</Text>
            {pending > 0 && <Text style={{ color: theme.foreground, textAlign: 'center' }}>
                {pending} operation{pending === 1 ? '' : 's'} awaiting resolution.</Text>}
            {retry && <Button label="Retry unsaved work" onPress={() => gameplay.retryUnsaved()} />}
            {discard && <Button label="Discard all unsaved work"
                onPress={() => { if (gameplay.discardUnsaved()) void gameplay.start(); }} />}
            {!retry && !(discard && failure) && (phase === 'starting' || phase === 'recovering' ? <ActivityIndicator color={theme.accent} /> :
                <Button label={phase === 'fresh' ? 'Initialize SQLite' : phase === 'retry' ? 'Retry operation' : 'Check again'}
                    onPress={() => { void (phase === 'fresh' ? gameplay.initialize() : gameplay.start()); }} />)}
        </View>
    );
}

registerRootComponent(AndroidGameplay);
void gameplay.start();
