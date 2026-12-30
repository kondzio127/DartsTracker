import { requireNativeModule } from 'expo';
import { useSyncExternalStore } from 'react';
import { DevSettings, Platform, ToastAndroid } from 'react-native';
import { openHarness, type Phase } from '../native-harness/bridge';
import { readCommittedGameplay } from './historySnapshot';
import { createGameplay } from './controller';

if (!__DEV__ || Platform.OS !== 'android') throw Error('Android development builds only');

let hold: Phase | undefined;
for (const boundary of ['prepare', 'gameplay'] as const) {
    DevSettings.addMenuItem('Hold after ' + boundary, () => { hold = boundary; });
}
const ownership = requireNativeModule<{ gameplayIsNew(): Promise<boolean> }>('DartsHarnessOwnership');
export const gameplay = createGameplay(async enroll => {
    const fresh = await ownership.gameplayIsNew();
    if (fresh && !enroll) return null;
    if (enroll && !fresh) throw Error('Installation changed during enrollment');
    return openHarness('gameplay', enroll, phase => {
        if (phase !== hold) return;
        hold = undefined;
        return { phase, action: 'hold', reached: () => console.info('SQLite durable ' + phase) };
    });
}, message => ToastAndroid.show(message, ToastAndroid.LONG));

const idle = { kind: 'idle' } as const;
const saving = { kind: 'saving' } as const;
export const isX01ConfirmationLocked = () => gameplay.phase() !== 'ready';
export const getX01ConfirmationStatus = () => isX01ConfirmationLocked() ? saving : idle;
export const subscribeX01ConfirmationStatus = gameplay.subscribe;
export const committedGameplay = () => readCommittedGameplay(gameplay);
export const pendingInputs = gameplay.pending;
export const useGameStore = Object.assign(
    function useProjection<T>(select: (state: ReturnType<typeof gameplay.screen>) => T) {
        return useSyncExternalStore(gameplay.subscribe, () => select(gameplay.screen()));
    },
    { getState: gameplay.screen },
);
