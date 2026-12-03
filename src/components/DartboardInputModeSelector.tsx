import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { DartboardInputMode } from '../engine/dartboardSelection';
import { useAppTheme } from '../theme/useAppTheme';

const boardModes = [
    { id: 'direct', label: 'Direct' },
    { id: 'precision', label: 'Precision' },
    { id: 'assisted', label: 'Assisted' },
] as const;

export function InputModeSelector<T extends string>({ label, options, value, onChange, compact = false }: {
    label: string;
    options: readonly { id: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
    compact?: boolean;
}) {
    const theme = useAppTheme();
    return (
        <View style={[styles.modes, compact && styles.segments, compact && { backgroundColor: theme.surface }]}
            accessibilityRole="radiogroup" accessibilityLabel={label}>
            {options.map(({ id, label: optionLabel }) => {
                const active = id === value;
                return (
                    <Pressable key={id} accessibilityRole="radio" accessibilityLabel={optionLabel}
                        aria-checked={active} onPress={() => onChange(id)}
                        style={({ pressed }) => [styles.mode, compact && styles.segment, {
                            backgroundColor: compact ? (active ? theme.selectedSurface : 'transparent') : (active ? theme.accent : theme.surface),
                            borderColor: compact ? 'transparent' : (active ? theme.accent : theme.border),
                            opacity: pressed ? 0.82 : 1,
                        }]}>
                        <Text style={[styles.label, compact && styles.segmentLabel,
                            { color: active ? (compact ? theme.accent : theme.onAccent) : theme.foreground }]}>
                            {optionLabel}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

export default function DartboardInputModeSelector({ mode, onChange, compact }: {
    mode: DartboardInputMode;
    onChange: (mode: DartboardInputMode) => void;
    compact?: boolean;
}) {
    return <InputModeSelector compact={compact} label="Dartboard input mode" options={boardModes} value={mode} onChange={onChange} />;
}

const styles = StyleSheet.create({
    modes: { flexDirection: 'row', gap: 6, alignSelf: 'center', width: '100%' },
    mode: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8, padding: 4 },
    label: { fontSize: 13, fontWeight: '700' },
    segments: { gap: 2, borderRadius: 11 },
    segment: { borderWidth: 0, borderRadius: 9, paddingHorizontal: 2 },
    segmentLabel: { fontSize: 12, textAlign: 'center' },
});
