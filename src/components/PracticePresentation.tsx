import React, { useRef, useSyncExternalStore } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { readPractice } from '../application/practiceOperations';
import { isX01ConfirmationLocked, subscribeX01ConfirmationStatus, useGameStore } from '../store/gameStore';
import { getPracticeSaveStatus, subscribePracticeSaveStatus } from '../store/practiceSaveStatus';
import Button from '../theme/ThemedButton';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';

export { formatAccuracy } from './practicePerformancePresentation';

export function usePracticeState() {
    const payload = useGameStore(state => state.practice);
    const { data, writable } = readPractice(payload);
    const locked = useSyncExternalStore(subscribeX01ConfirmationStatus, isX01ConfirmationLocked);
    return { data, writable, locked };
}

export function PracticeSaveNotice() {
    const payload = useGameStore(state => state.practice);
    const status = useSyncExternalStore(subscribePracticeSaveStatus, () => getPracticeSaveStatus(payload));
    const locked = useSyncExternalStore(subscribeX01ConfirmationStatus, isX01ConfirmationLocked);
    const retry = useGameStore(state => state.retryPracticeSave);
    const theme = useAppTheme();
    return (
        <View>
            {status !== 'idle' && <Text testID="practice-save-status" accessibilityLiveRegion="polite" style={{ color: theme.muted }}>
                {status === 'saving' ? 'Saving practice…' : status === 'failed' ? 'Couldn’t verify the practice save. Retry before closing the app.' : 'Practice saved'}
            </Text>}
            {status === 'failed' && <Button label="Retry practice save" onPress={retry} disabled={locked} variant="secondary" />}
            {locked && <Text accessibilityLiveRegion="polite">Practice is read-only while an X01 save is being resolved.</Text>}
        </View>
    );
}

export function PracticeFrame({ children }: { children: React.ReactNode }) {
    return <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.grow}>
        <ScrollView contentContainerStyle={styles.frame}>{children}</ScrollView>
    </SafeAreaView>;
}

export function focusPracticeAction(action: React.ElementRef<typeof Pressable> | null) {
    if (!action) return;
    if (Platform.OS === 'web') action.focus();
    else {
        const node = findNodeHandle(action);
        if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
    }
}

export function PracticeDialog({ children, onClose, onShow, label }: {
    children: React.ReactNode; onClose: () => void; onShow: () => void; label?: string;
}) {
    const theme = useAppTheme();
    return <Modal transparent animationType="none" onRequestClose={onClose} onShow={onShow}>
        <SafeAreaView style={styles.backdrop}>
            <View accessibilityViewIsModal accessibilityLabel={label} onAccessibilityEscape={onClose}
                style={[styles.dialog, { backgroundColor: theme.surface }]}>
                {children}
            </View>
        </SafeAreaView>
    </Modal>;
}

export function PracticeIcon() {
    const theme = useAppTheme();
    return <View accessible={false} aria-hidden style={[styles.icon, { backgroundColor: theme.selectedSurface }]}>
        <View style={[styles.ring, { borderColor: theme.accent }]}>
            <View style={[styles.dot, { backgroundColor: theme.accent }]} />
        </View>
    </View>;
}

export function PracticeConfirm({ title, message, confirmLabel, cancel, confirm }: {
    title: string; message: string; confirmLabel: string; cancel: () => void; confirm: () => void;
}) {
    const theme = useAppTheme();
    const cancelAction = useRef<React.ElementRef<typeof Pressable>>(null);
    return <PracticeDialog onClose={cancel} onShow={() => requestAnimationFrame(() => focusPracticeAction(cancelAction.current))}>
        <Text accessibilityRole="header" style={practiceStyles.heading}>{title}</Text>
        <Text>{message}</Text>
        <View style={practiceStyles.row}>
            <Pressable ref={cancelAction} accessibilityRole="button" accessibilityLabel="Keep session" onPress={cancel}
                style={[styles.cancel, { backgroundColor: theme.surfaceRaised }]}>
                <Text>Keep session</Text>
            </Pressable>
            <Button label={confirmLabel} variant="danger" onPress={confirm} />
        </View>
    </PracticeDialog>;
}

export const practiceStyles = StyleSheet.create({
    title: { fontSize: 24, fontWeight: '800' },
    heading: { fontSize: 18, fontWeight: '700' },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    card: { gap: 10, padding: 12, borderWidth: StyleSheet.hairlineWidth, borderRadius: 16 },
    split: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    action: { flexGrow: 1, minWidth: 100 },
    eyebrow: { fontSize: 13, fontWeight: '700' },
});

const styles = StyleSheet.create({
    grow: { flex: 1 },
    frame: { padding: 16, paddingBottom: 28, gap: 14, width: '100%', maxWidth: 620, alignSelf: 'center' },
    backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#0008', padding: 16 },
    dialog: { width: '100%', maxWidth: 480, maxHeight: '92%', flexShrink: 1, padding: 12, gap: 10, borderRadius: 16 },
    cancel: { minHeight: 48, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 10 },
    icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 13 },
    ring: { width: 23, height: 23, borderWidth: 2, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    dot: { width: 8, height: 8, borderRadius: 4 },
});
