import React, { useRef } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { BoardNumber, DartLanding } from '../types/scoring';
import type { DartMultiplier } from '../types/domain';
import { useAppTheme } from '../theme/useAppTheme';
import Text from '../theme/ThemedText';
import { InputModeSelector } from './DartboardInputModeSelector';

const rings = [{ id: '1', label: 'Single' }, { id: '2', label: 'Double' }, { id: '3', label: 'Treble' }] as const;

/** Keep pointer-down submissions bound to the visit that was displayed at the time. */
export function PracticeInputButton({ label, accessibleLabel, disabled, begin, emphasized, primary }: {
    label: string; accessibleLabel?: string; disabled: boolean; emphasized?: boolean; primary?: boolean;
    begin: () => (() => void) | null;
}) {
    const theme = useAppTheme();
    const pressing = useRef<(() => void) | null | undefined>(undefined);
    return <Pressable accessibilityRole="button" accessibilityLabel={accessibleLabel ?? label} aria-disabled={disabled}
        accessibilityState={{ disabled }} disabled={disabled} onPressIn={() => { pressing.current = begin(); }}
        onPress={() => {
            const submit = pressing.current === undefined ? begin() : pressing.current;
            pressing.current = undefined;
            submit?.();
        }}
        style={({ pressed }) => [styles.key, {
            backgroundColor: primary ? theme.accent : emphasized ? theme.selectedSurface : theme.surfaceRaised,
            borderColor: emphasized ? theme.accent : theme.border,
            opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
        }, primary && styles.largeKey]}>
        <Text style={[styles.keyLabel, primary && { color: theme.onAccent, fontSize: 19 }, emphasized && { textDecorationLine: 'underline' }]}>{label}</Text>
    </Pressable>;
}

export function PracticeLandingGrid({ target, multiplier, onMultiplier, disabled, canUndo, beginLanding, beginUndo }: {
    target: BoardNumber; multiplier: DartMultiplier; onMultiplier: (value: DartMultiplier) => void;
    disabled: boolean; canUndo: boolean; beginLanding: (landing: DartLanding) => (() => void) | null; beginUndo: () => (() => void) | null;
}) {
    const { fontScale } = useWindowDimensions();
    const columns = fontScale > 1.3 ? 4 : 5;
    const ring = rings[multiplier - 1];
    return <View style={styles.grid}>
        <InputModeSelector label="Scoring ring" options={rings} value={ring.id}
            onChange={value => { if (!disabled) onMultiplier(Number(value) as DartMultiplier); }} compact />
        {Array.from({ length: 20 / columns }, (_, row) => <View key={row} style={styles.row}>
            {Array.from({ length: columns }, (_, column) => {
                const segment = (row * columns + column + 1) as BoardNumber;
                return <PracticeInputButton key={segment} label={String(segment)} accessibleLabel={`Record ${ring.label.toLowerCase()} ${segment}`}
                    emphasized={target === segment} disabled={disabled} begin={() => beginLanding({ kind: 'number', segment, multiplier })} />;
            })}
        </View>)}
        <View style={styles.row}>
            <PracticeInputButton label="25" accessibleLabel="Outer bull, 25" disabled={disabled} begin={() => beginLanding({ kind: 'bull', multiplier: 1 })} />
            <PracticeInputButton label="Bull" accessibleLabel="Inner bull, 50" disabled={disabled} begin={() => beginLanding({ kind: 'bull', multiplier: 2 })} />
            <PracticeInputButton label="Miss" disabled={disabled} begin={() => beginLanding({ kind: 'miss' })} />
            <PracticeInputButton label="Undo" disabled={disabled || !canUndo} begin={beginUndo} />
        </View>
    </View>;
}

const styles = StyleSheet.create({
    grid: { gap: 4 },
    row: { flexDirection: 'row', gap: 4 },
    key: { flex: 1, minHeight: 44, minWidth: 44, padding: 4, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 10 },
    largeKey: { minHeight: 68 },
    keyLabel: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
});
