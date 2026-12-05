import React, { useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import type { KeyDownEvent } from 'react-native';
import type { DartboardInputMode } from '../engine/dartboardSelection';
import { useAppTheme } from '../theme/useAppTheme';
import Text from '../theme/ThemedText';

const modes = [
    { id: 'direct', label: 'Direct' },
    { id: 'precision', label: 'Precision' },
    { id: 'assisted', label: 'Assisted' },
] as const;

export default function ScoreboardModeMenu({ mode, onChange }: {
    mode: DartboardInputMode; onChange: (mode: DartboardInputMode) => void;
}) {
    const theme = useAppTheme();
    const [open, setOpen] = useState(false);
    const trigger = useRef<React.ElementRef<typeof Pressable>>(null);
    const choices = useRef<(React.ElementRef<typeof Pressable> | null)[]>([]);
    const current = modes.findIndex(option => option.id === mode);
    const focusChoice = (index: number) => {
        const item = choices.current[index];
        if (Platform.OS === 'web') item?.focus();
        else {
            const node = findNodeHandle(item);
            if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
        }
    };
    const dismiss = () => {
        setOpen(false);
        if (Platform.OS === 'web') requestAnimationFrame(() => trigger.current?.focus());
    };
    return (
        <>
            <Pressable ref={trigger} testID="x01-compact-mode" accessibilityRole="button"
                accessibilityLabel={`Dartboard mode, ${modes[current].label}`}
                aria-expanded={open} accessibilityState={{ expanded: open }}
                onPress={() => setOpen(true)} style={[styles.trigger, { backgroundColor: theme.surface }]}>
                <Text style={styles.label}>{modes[current].label} ▾</Text>
            </Pressable>
            {open && (
                <Modal transparent animationType="none" onRequestClose={dismiss}
                    onShow={() => { requestAnimationFrame(() => focusChoice(current)); }}>
                    <View style={styles.backdrop}>
                        <Pressable accessible={false} aria-hidden importantForAccessibility="no"
                            tabIndex={-1} onPress={dismiss} style={StyleSheet.absoluteFill} />
                        <View testID="x01-mode-menu" role="dialog" accessibilityViewIsModal
                            accessibilityLabel="Dartboard mode" style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                            <Text accessibilityRole="header" style={styles.title}>Dartboard mode</Text>
                            {modes.map((option, index) => {
                                const checked = option.id === mode;
                                const keyboard = Platform.OS === 'web' ? {
                                    onKeyDown: (event: KeyDownEvent) => {
                                        const { key, repeat } = event.nativeEvent;
                                        if (key === ' ' || key === 'Enter') {
                                            // Pressable handles Enter. Supply Space for the radio role.
                                            if (key === ' ') {
                                                event.preventDefault();
                                                if (!repeat) {
                                                    dismiss();
                                                    onChange(option.id);
                                                }
                                            }
                                            return;
                                        }
                                        const step = key === 'ArrowDown' || key === 'ArrowRight' ? 1
                                            : key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 0;
                                        if (step) {
                                            event.preventDefault();
                                            focusChoice((index + modes.length + step) % modes.length);
                                        }
                                    },
                                } : {};
                                return (
                                    <Pressable key={option.id} ref={node => { choices.current[index] = node; }}
                                        accessibilityRole="radio" accessibilityLabel={option.label} aria-checked={checked}
                                        accessibilityState={{ checked }}
                                        {...keyboard} onPress={() => { dismiss(); onChange(option.id); }}
                                        style={[styles.choice, { backgroundColor: checked ? theme.selectedSurface : theme.surfaceRaised }]}>
                                        <Text>{checked ? '✓ ' : ''}{option.label}</Text>
                                    </Pressable>
                                );
                            })}
                            <Pressable accessibilityRole="button" onPress={dismiss} style={styles.choice}><Text>Cancel</Text></Pressable>
                        </View>
                    </View>
                </Modal>
            )}
        </>
    );
}

const styles = StyleSheet.create({
    trigger: { minWidth: 72, minHeight: 44, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
    label: { fontSize: 12, fontWeight: '700' },
    backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.34)' },
    panel: { width: '80%', maxWidth: 300, padding: 12, gap: 6, borderRadius: 12, borderWidth: 1 },
    title: { fontWeight: '800', padding: 6 },
    choice: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 8 },
});
