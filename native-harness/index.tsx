import { registerRootComponent } from 'expo';
import { useEffect, useRef, useState } from 'react';
import { AppState, Button, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { modifyFixture, openHarness, phases, probeTransport, type Fault, type Fixture, type Phase } from './bridge';
import { proveScoring, verifyScoring } from './scoring';

type Runtime = Awaited<ReturnType<typeof openHarness>>;
const fixtures: readonly Fixture[] = ['snapshot', 'restore', 'missing', 'corrupt', 'mismatch', 'sidecar', 'record-missing'];
const scoringDomains = ['x01', 'classic', 'standard-practice'] as const;

function Harness() {
    const runtime = useRef<Runtime | null>(null);
    const control = useRef<Fault | undefined>(undefined);
    const busy = useRef(false);
    const foreground = useRef(AppState.currentState === 'active');
    const [working, setWorking] = useState(false);
    const [opened, setOpened] = useState(false);
    const [scenario, setScenario] = useState('normal');
    const [phase, setPhase] = useState<Phase>('prepare');
    const [fixture, setFixture] = useState<Fixture>('snapshot');
    const [messages, setMessages] = useState<string[]>([]);

    function log(message: string) {
        setMessages(history => [message, ...history].slice(0, 8));
    }
    function show(result: { status: string; reason?: string; cause?: unknown }) {
        const revision = runtime.current?.coordinator.publication().revision;
        const blocked = runtime.current?.coordinator.isBlocked();
        log(result.status + (result.reason ? ' · ' + result.reason : '') + (result.cause ? ' · ' + String(result.cause) : '') +
            ' · revision ' + revision + (blocked ? ' · writes locked' : ''));
    }
    function consumeFault(target: Phase) {
        if (control.current?.phase !== target) return undefined;
        const armed = control.current;
        control.current = undefined;
        return armed;
    }
    function assertForeground() {
        if (!foreground.current) throw new Error('Return to foreground before dispatching');
    }
    async function run(action: () => Promise<void>) {
        if (busy.current) return;
        busy.current = true;
        setWorking(true);
        try { assertForeground(); await action(); }
        catch (error) { log(String(error)); }
        finally { busy.current = false; setWorking(false); }
    }
    async function open(enroll: boolean) {
        const start = performance.now();
        runtime.current = await openHarness(scenario, enroll, consumeFault);
        setOpened(true);
        show(runtime.current.recovery);
        log('Open and recovery took ' + (performance.now() - start).toFixed(1) + ' ms');
    }
    async function close() {
        const owner = runtime.current;
        if (!owner) return;
        await owner.close();
        runtime.current = null;
        setOpened(false);
        log('Closed SQLite and released native lock');
    }
    async function save() {
        const c = runtime.current!.coordinator;
        const revision = c.publication().revision;
        const input = c.prepare('player', revision, ({ id, now }) => ({
            kind: 'create', player: { id: id(), createdAt: now, name: 'Synthetic 🎯 ' + (revision + 1) },
        }));
        const start = performance.now();
        show(await c.submit(input));
        log('Save took ' + (performance.now() - start).toFixed(1) + ' ms');
    }
    function arm(action: Fault['action']) {
        control.current = { phase, action, reached: reached => log(
            reached + (action === 'hold' ? ' is durable. Terminate the process now.' : ' · ' + action)) };
        log('Armed ' + action + ' at ' + phase);
    }

    useEffect(() => {
        const subscription = AppState.addEventListener('change', state => {
            foreground.current = state === 'active';
            const c = runtime.current?.coordinator;
            if (!c) return;
            if (!foreground.current) {
                for (const domain of scoringDomains) c.invalidateInput(domain);
            } else if (!busy.current) {
                void run(async () => {
                    const start = performance.now();
                    show(await c.recover());
                    log('Foreground recovery took ' + (performance.now() - start).toFixed(1) + ' ms');
                });
            }
        });
        return () => subscription.remove();
    }, []);

    if (!__DEV__ || Platform.OS === 'web') return <Text>This harness needs a native development build.</Text>;

    return <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>SQLite recovery harness</Text>
        <Text>Synthetic database only</Text>
        <TextInput style={styles.input} value={scenario} onChangeText={setScenario}
            accessibilityLabel="Scenario name" autoCapitalize="none" autoCorrect={false} editable={!opened && !working} />
        <View style={styles.group}>
            <Button title="Enroll or open" disabled={opened || working} onPress={() => void run(() => open(true))} />
            <Button title="Open existing" disabled={opened || working} onPress={() => void run(() => open(false))} />
            <Button title="Close" disabled={!opened || working} onPress={() => void run(close)} />
            <Button title="Probe SQLite bridge" disabled={working} onPress={() => void run(async () => log('Bridge verified · SQLite ' + await probeTransport()))} />
        </View>
        <View style={styles.group}>
            <Button title="Save synthetic player" disabled={!opened || working} onPress={() => void run(save)} />
            <Button title="Read recovery" disabled={!opened || working} onPress={() => void run(async () => show(await runtime.current!.coordinator.recover()))} />
            <Button title="Retry recorded command" disabled={!opened || working} onPress={() => void run(async () => show(await runtime.current!.coordinator.retryPending()))} />
            <Button title="Attempt second owner" disabled={!opened || working} onPress={() => void run(async () => {
                const duplicate = await openHarness(scenario, false, () => undefined);
                await duplicate.close();
                throw new Error('Second owner unexpectedly acquired the lease');
            })} />
            <Button title="Run scoring checks" disabled={!opened || working} onPress={() => void run(async () => {
                await verifyScoring(runtime.current!.coordinator, assertForeground);
                await proveScoring(runtime.current!.coordinator);
                log('Manual checkout, Classic winning Undo and Standard completion verified');
            })} />
            <Button title="Verify restored scoring" disabled={!opened || working} onPress={() => void run(async () => {
                await proveScoring(runtime.current!.coordinator);
                log('Scoring history and completed review restored');
            })} />
        </View>
        <View style={styles.group}>
            <Button title={'Fault phase · ' + phase} disabled={working}
                onPress={() => setPhase(phases[(phases.indexOf(phase) + 1) % phases.length])} />
            <Button title="Hold for process termination" disabled={working} onPress={() => arm('hold')} />
            <Button title="Lose completion response" disabled={working} onPress={() => arm('lose')} />
            <Button title="Revoke at phase" disabled={working} onPress={() => arm('revoke')} />
            <Button title="Clear fault" disabled={working} onPress={() => { control.current = undefined; log('Fault cleared'); }} />
        </View>
        <View style={styles.group}>
            <Button title={'Closed fixture · ' + fixture} disabled={opened || working}
                onPress={() => setFixture(fixtures[(fixtures.indexOf(fixture) + 1) % fixtures.length])} />
            <Button title="Apply synthetic fixture" disabled={opened || working} onPress={() => void run(async () => {
                await modifyFixture(scenario, fixture);
                log('Fixture applied · ' + fixture);
            })} />
        </View>
        {messages.map((message, index) => <Text accessibilityLiveRegion={index === 0 ? 'polite' : 'none'} key={index}>{message}</Text>)}
    </ScrollView>;
}

const styles = StyleSheet.create({
    page: { padding: 24, paddingTop: 52, gap: 10, backgroundColor: '#fff' },
    title: { fontSize: 22, fontWeight: '600' },
    input: { borderWidth: 1, borderColor: '#555', padding: 8 },
    group: { borderTopColor: '#999', borderTopWidth: StyleSheet.hairlineWidth, gap: 2 },
});

registerRootComponent(Harness);
