import React, { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import VisualDartboard, { DARTBOARD_VISIT_LIMIT } from '../components/VisualDartboard';
import type { DartboardVisitDart } from '../components/VisualDartboard';
import { useAppTheme } from '../theme/useAppTheme';

export default function DartboardPlaygroundScreen() {
    const theme = useAppTheme();
    const [darts, setDarts] = useState<DartboardVisitDart[]>([]);

    return (
        <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.screen, { backgroundColor: theme.background }]}>
            <ScrollView contentContainerStyle={styles.content}>
                <VisualDartboard
                    darts={darts}
                    onAddDart={dart => setDarts(current => current.length < DARTBOARD_VISIT_LIMIT ? [...current, dart] : current)}
                    onUndo={() => setDarts(current => current.slice(0, -1))}
                    onReset={() => setDarts([])}
                />
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { padding: 12 },
});
