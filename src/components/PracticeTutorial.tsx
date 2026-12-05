import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { focusPracticeAction, practiceStyles } from './PracticePresentation';
import PracticeTutorialDeck, { TutorialMotion, type TutorialDemoProps, type TutorialSlides } from './PracticeTutorialDeck';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';

function DemoButton({ children, label, onPress }: { children?: React.ReactNode; label: string; onPress: () => void }) {
    const theme = useAppTheme();
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [
        styles.demoButton, { borderColor: theme.accent, backgroundColor: pressed ? theme.selectedSurface : theme.surfaceRaised,
            opacity: pressed ? 0.82 : 1 },
    ]}>
        {children ?? <Text style={styles.actionLabel}>{label}</Text>}
    </Pressable>;
}

function TryIt({ children }: { children: React.ReactNode }) {
    const theme = useAppTheme();
    return <Text style={[styles.instruction, { color: theme.foreground }]}><Text style={styles.actionLabel}>Try it. </Text>{children}</Text>;
}

function SequenceDemo({ reducedMotion, compact }: TutorialDemoProps) {
    const [target, setTarget] = useState(1);
    const theme = useAppTheme();
    return <View style={styles.demo}>
        <View style={[styles.sequence, { backgroundColor: theme.background }]} aria-hidden accessible={false}>
            {Array.from({ length: 4 }, (_, row) => <View key={row} style={styles.sequenceRow}>
                {Array.from({ length: 5 }, (_, column) => {
                    const number = row * 5 + column + 1;
                    const active = target === number;
                    return <View key={number} style={[styles.tile, compact && styles.compactTile]}>
                        <Text style={{ fontWeight: active ? '800' : '500', textDecorationLine: active ? 'underline' : 'none',
                            color: active ? theme.foreground : theme.muted }}>
                            {number}
                        </Text>
                    </View>;
                })}
            </View>)}
        </View>
        <TutorialMotion revision={target} reducedMotion={reducedMotion}>
            <Text accessibilityLiveRegion="polite" style={styles.caption}>Target {target} · {target - 1}/20 complete</Text>
        </TutorialMotion>
        <TryIt>Advance one number.</TryIt>
        <DemoButton label={target === 20 ? 'Reset example' : 'Advance demo target'}
            onPress={() => setTarget(value => value === 20 ? 1 : value + 1)} />
    </View>;
}

const rings = [{ notation: 'S6', name: 'Single' }, { notation: 'D6', name: 'Double' }, { notation: 'T6', name: 'Treble' }] as const;

function RingDemo({ reducedMotion, compact }: TutorialDemoProps) {
    const [trial, setTrial] = useState<{ landing?: typeof rings[number]['notation']; revision: number }>({ revision: 0 });
    const { landing } = trial;
    const theme = useAppTheme();
    return <View style={styles.demo}>
        <TutorialMotion revision={trial.revision} reducedMotion={reducedMotion}>
            <View style={[styles.poster, { backgroundColor: theme.background }]}>
                <Text style={{ color: theme.muted }}>Demo target</Text>
                <Text testID="tutorial-ring-target" accessibilityLiveRegion="polite"
                    style={[styles.bigNumber, compact && styles.compactNumber, { color: landing ? theme.success : theme.foreground }]}>
                    {landing ? 7 : 6}
                </Text>
            </View>
        </TutorialMotion>
        <TryIt>Tap a landing below.</TryIt>
        <View style={styles.ringChoices}>
            {rings.map(ring => <DemoButton key={ring.notation} label={ring.name + ' 6'}
                onPress={() => setTrial(previous => ({ landing: ring.notation, revision: previous.revision + 1 }))}>
                <Text style={styles.ringNumber}>{ring.notation}</Text>
                <Text style={styles.ringLabel}>{ring.name}</Text>
            </DemoButton>)}
        </View>
        <Text accessibilityLiveRegion="polite" style={styles.caption}>
            {landing ? landing + ' advances Target 6 to 7.' : 'Each of these advances Target 6.'}
        </Text>
    </View>;
}

const demoPlayers = ['Maya', 'Leo'] as const;
const dartSlots = [1, 2, 3] as const;

function TurnDemo({ reducedMotion }: TutorialDemoProps) {
    const [throws, setThrows] = useState(0);
    const active = Math.floor(throws / 3) % demoPlayers.length;
    const slot = throws % 3;
    const theme = useAppTheme();
    return <View style={styles.demo}>
        <TutorialMotion revision={throws} reducedMotion={reducedMotion}>
            <View style={styles.turns}>
                {demoPlayers.map((name, index) => {
                    const isActive = index === active;
                    const filled = isActive ? slot : throws >= 3 ? 3 : 0;
                    return <View key={name} style={[styles.turn, {
                        backgroundColor: theme.background,
                        borderColor: theme.border,
                    }]}>
                        <View style={styles.turnHeader}>
                            <Text style={styles.ringNumber}>{name}</Text>
                            {isActive && <Text style={{ color: theme.foreground, fontWeight: '700' }}>Active</Text>}
                        </View>
                        <View style={styles.turnHeader} aria-hidden accessible={false}>
                            {dartSlots.map(dart => <Text key={dart} style={[styles.dart, {
                                color: dart <= filled ? theme.success : theme.muted,
                                backgroundColor: theme.surface,
                            }]}>{dart <= filled ? '✓' : dart}</Text>)}
                        </View>
                        <Text style={{ color: theme.muted }}>{filled}/3 darts thrown</Text>
                    </View>;
                })}
            </View>
        </TutorialMotion>
        <Text testID="tutorial-demo-turn" accessibilityLiveRegion="polite" style={styles.caption}>
            {demoPlayers[active]} · Dart {slot + 1} of 3
        </Text>
        <TryIt>Throw three darts to pass the turn.</TryIt>
        <DemoButton label="Throw a dart" onPress={() => setThrows(value => value + 1)} />
    </View>;
}

function FinishDemo({ reducedMotion, compact }: TutorialDemoProps) {
    const [won, setWon] = useState(false);
    const theme = useAppTheme();
    return <View style={styles.demo}>
        <TutorialMotion revision={won ? 1 : 0} reducedMotion={reducedMotion}>
            <View style={[styles.poster, { backgroundColor: theme.background }]}>
                <Text accessibilityLiveRegion="polite" style={[styles.bigNumber, compact && styles.compactNumber, { color: won ? theme.success : theme.foreground }]}>
                    {won ? '20/20' : '19/20'}
                </Text>
                <View aria-hidden accessible={false} style={[styles.finishTrack, { backgroundColor: theme.border }]}>
                    <View style={[styles.finishTrack, { backgroundColor: won ? theme.success : theme.muted, width: won ? '100%' : '95%' }]} />
                </View>
                <Text style={styles.caption}>{won ? 'Winner · All targets complete' : 'One target left'}</Text>
            </View>
        </TutorialMotion>
        <TryIt>Finish the demo round.</TryIt>
        <DemoButton label={won ? 'Reset finish example' : 'Hit the final target'} onPress={() => setWon(value => !value)} />
    </View>;
}

const clockSlides: TutorialSlides = [
    { title: 'Follow the numbers', Demo: SequenceDemo, description: 'Start at 1. Each hit advances one number, up to 20.' },
    { title: 'Any scoring ring counts', Demo: RingDemo, description: 'Single, double and treble 6 all count. Other numbers leave you on 6.' },
    { title: 'Three darts, then rotate', Demo: TurnDemo, description: 'Each player has a target. Pass the turn after three attempts.' },
    { title: 'Finish the clock', Demo: FinishDemo, description: 'The first player to hit all 20 targets in order wins.',
        note: 'Classic uses Hit or Miss up to your chosen maximum. Target 25 is a numbered step.' },
];

export function ClockTutorialButton() {
    const [open, setOpen] = useState(false);
    const trigger = useRef<React.ElementRef<typeof Pressable>>(null);
    const theme = useAppTheme();
    return <>
        <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel="How to play" onPress={() => setOpen(true)}
            style={[styles.trigger, practiceStyles.action, { backgroundColor: theme.surfaceRaised }]}>
            <Text style={{ fontWeight: '700' }}>How to play</Text>
        </Pressable>
        {open && <PracticeTutorialDeck title="Standard Around the Clock" slides={clockSlides} dismiss={() => {
            setOpen(false);
            requestAnimationFrame(() => focusPracticeAction(trigger.current));
        }} />}
    </>;
}

const styles = StyleSheet.create({
    demo: { gap: 6 },
    sequence: { gap: 1, padding: 3, borderRadius: 10 },
    sequenceRow: { flexDirection: 'row', gap: 4 },
    tile: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 26 },
    compactTile: { minHeight: 22 },
    caption: { fontWeight: '700', textAlign: 'center' },
    poster: { gap: 2, alignItems: 'center', paddingVertical: 5, paddingHorizontal: 10, borderRadius: 10 },
    bigNumber: { fontSize: 39, fontWeight: '800', textAlign: 'center' },
    ringChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
    compactNumber: { fontSize: 32 },
    demoButton: { minHeight: 44, minWidth: 62, flexGrow: 1, paddingHorizontal: 7, paddingVertical: 4,
        borderWidth: 1.5, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
    actionLabel: { fontWeight: '800', textAlign: 'center' },
    instruction: { fontSize: 13 },
    ringNumber: { fontWeight: '800', fontSize: 17 },
    ringLabel: { fontSize: 12 },
    turns: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
    turn: { flexGrow: 1, flexBasis: 120, minWidth: 120, borderRadius: 11, borderWidth: 1, padding: 6, gap: 4 },
    turnHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 4 },
    dart: { flex: 1, padding: 2, textAlign: 'center', minWidth: 25, borderRadius: 6, fontWeight: '700' },
    finishTrack: { height: 6, borderRadius: 3, width: '100%' },
    trigger: { paddingHorizontal: 12, paddingVertical: 8, minHeight: 48, borderRadius: 14, justifyContent: 'center', alignItems: 'center' },
});
