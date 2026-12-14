import React, { useSyncExternalStore } from 'react';
import { ActivityIndicator, Text, View, StyleSheet } from 'react-native';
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
    if (phase === 'ready' || phase === 'saving') return (
        <View style={{ flex: 1 }}>
            <RootNavigator onStateChange={gameplay.invalidate} />
            {phase === 'saving' && <View style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }]}>
                <Text accessibilityLiveRegion="polite" style={{ backgroundColor: theme.surface, color: theme.foreground,
                    textAlign: 'center', padding: 6 }}>Saving…</Text>
            </View>}
        </View>
    );
    return (
        <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16, backgroundColor: theme.background }}>
            <Text accessibilityRole="alert" style={{ color: theme.foreground, textAlign: 'center' }}>{messages[phase]}</Text>
            {phase === 'starting' || phase === 'recovering' ? <ActivityIndicator color={theme.accent} /> :
                <Button label={phase === 'fresh' ? 'Initialize SQLite' : phase === 'retry' ? 'Retry operation' : 'Check again'}
                    onPress={() => { void (phase === 'fresh' ? gameplay.initialize() : gameplay.start()); }} />}
        </View>
    );
}

registerRootComponent(AndroidGameplay);
void gameplay.start();
