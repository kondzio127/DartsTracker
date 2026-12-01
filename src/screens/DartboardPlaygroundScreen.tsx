import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';

import VisualDartboard, { DARTBOARD_VISIT_LIMIT } from '../components/VisualDartboard';
import type { DartboardVisitDart } from '../components/VisualDartboard';
import type { DartboardInputMode } from '../engine/dartboardSelection';
import { useAppTheme } from '../theme/useAppTheme';

const modes = [
    { id: 'direct', label: 'Direct' },
    { id: 'precision', label: 'Precision' },
    { id: 'assisted', label: 'Assisted' },
] as const;

export default function DartboardPlaygroundScreen() {
    const theme = useAppTheme();
    const focused = useIsFocused();
    const [mode, setMode] = useState<DartboardInputMode>('direct');
    const [selecting, setSelecting] = useState(false);
    const [darts, setDarts] = useState<DartboardVisitDart[]>([]);

    return (
        <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.screen, { backgroundColor: theme.background }]}>
            <ScrollView scrollEnabled={!selecting} contentContainerStyle={styles.content}>
                <View style={styles.modes} accessibilityRole="radiogroup" accessibilityLabel="Dartboard input mode">
                    {modes.map(({ id, label }) => {
                        const active = id === mode;
                        return (
                            <Pressable key={id} accessibilityRole="radio" accessibilityLabel={label}
                                aria-checked={active} onPress={() => setMode(id)}
                                style={({ pressed }) => [styles.mode, {
                                    backgroundColor: active ? theme.accent : theme.surface,
                                    borderColor: active ? theme.accent : theme.border,
                                    opacity: pressed ? 0.82 : 1,
                                }]}>
                                <Text style={[styles.modeLabel, { color: active ? theme.onAccent : theme.foreground }]}>{label}</Text>
                            </Pressable>
                        );
                    })}
                </View>
                {focused && (
                    <VisualDartboard
                        key={mode}
                        mode={mode}
                        darts={darts}
                        onSelectingChange={setSelecting}
                        onAddDart={dart => setDarts(current => current.length < DARTBOARD_VISIT_LIMIT ? [...current, dart] : current)}
                        onUndo={() => setDarts(current => current.slice(0, -1))}
                        onReset={() => setDarts([])}
                    />
                )}
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { padding: 12, gap: 10 },
    modes: { flexDirection: 'row', gap: 6, alignSelf: 'center', width: '100%', maxWidth: 420 },
    mode: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8, padding: 4 },
    modeLabel: { fontSize: 13, fontWeight: '700' },
});
