import React, { useLayoutEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';

import VisualDartboard from '../components/VisualDartboard';
import DartboardInputModeSelector from '../components/DartboardInputModeSelector';
import DartboardVisitCards, { landingLabel } from '../components/DartboardVisitCards';
import { createDartboardMissInput } from '../engine/dartboardGeometry';
import { singleDartSubmission } from '../engine/dartboardSelection';
import type { BoardDartSubmission, DartboardInputMode } from '../engine/dartboardSelection';
import { getLandingScore } from '../engine/scoringValidation';
import { useAppTheme } from '../theme/useAppTheme';
import ThemedButton from '../theme/ThemedButton';

export default function DartboardPlaygroundScreen() {
    const theme = useAppTheme();
    const focused = useIsFocused();
    const [mode, setMode] = useState<DartboardInputMode>('direct');
    const [selecting, setSelecting] = useState(false);
    const [darts, setDarts] = useState<BoardDartSubmission[]>([]);
    const session = useRef(0);
    const [revision, setRevision] = useState(0);
    useLayoutEffect(() => () => { session.current++; }, [focused]);
    const disabled = darts.length >= 3;

    function cancelPending() {
        session.current++;
        setRevision(value => value + 1);
    }

    function addDart(dart: BoardDartSubmission) {
        cancelPending();
        setDarts(current => current.length < 3 ? [...current, dart] : current);
    }

    function beginSelection() {
        if (!focused || disabled) return null;
        const captured = session.current;
        return singleDartSubmission(dart => {
            if (captured === session.current) addDart(dart);
        });
    }

    return (
        <SafeAreaView edges={['left', 'right', 'bottom']} style={[styles.screen, { backgroundColor: theme.background }]}>
            <ScrollView scrollEnabled={!selecting} contentContainerStyle={styles.content}>
                <View style={styles.modes}>
                    <DartboardInputModeSelector mode={mode} onChange={next => {
                        if (next !== mode) {
                            cancelPending();
                            setMode(next);
                        }
                    }} />
                </View>
                <View style={styles.layout}>
                    {focused && (
                        <View style={styles.board}>
                            <VisualDartboard mode={mode} disabled={disabled} selectionKey={revision}
                                markers={darts.flatMap(({ selection }, index) => selection ? [{ index, selection }] : [])}
                                beginSelection={beginSelection} onSelectingChange={setSelecting} />
                        </View>
                    )}
                    <View style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                        <DartboardVisitCards darts={darts.map(({ input: { landing } }) => ({
                            notation: landingLabel(landing), score: getLandingScore(landing),
                        }))} />
                        <View style={styles.controls}>
                            <ThemedButton label="Miss" variant="secondary" compact style={styles.control} disabled={disabled}
                                onPress={() => addDart({ input: createDartboardMissInput() })} />
                            <ThemedButton label="Undo" variant="secondary" compact style={styles.control} disabled={!darts.length}
                                onPress={() => { cancelPending(); setDarts(current => current.slice(0, -1)); }} />
                            <ThemedButton label="Reset" variant="secondary" compact style={styles.control}
                                onPress={() => { cancelPending(); setDarts([]); }} />
                        </View>
                    </View>
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    screen: { flex: 1 },
    content: { padding: 12, gap: 10 },
    modes: { alignSelf: 'center', width: '100%', maxWidth: 420 },
    layout: {
        width: '100%', maxWidth: 924, alignSelf: 'center', flexDirection: 'row', flexWrap: 'wrap',
        alignItems: 'center', justifyContent: 'center', gap: 12,
    },
    board: { width: '100%', maxWidth: 520 },
    panel: { flexGrow: 1, flexBasis: 280, maxWidth: 420, minWidth: 0, borderWidth: 1, borderRadius: 16, padding: 12, gap: 9 },
    controls: { flexDirection: 'row', gap: 6 },
    control: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 8 },
});
