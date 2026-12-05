import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { DartboardInputMode } from '../engine/dartboardSelection';

export const practiceInputs = [
    { id: 'quick', label: 'Quick' }, { id: 'grid', label: 'Grid' }, { id: 'dartboard', label: 'Dartboard' },
] as const;
export type PracticeInput = typeof practiceInputs[number]['id'];

type Preferences = { input: PracticeInput; dartboardMode: DartboardInputMode; highlight: boolean };
type PreferenceStore = Preferences & {
    setPreferences: (update: Partial<Preferences>) => void;
    restoreDefaults: () => void;
};
export const practiceDefaults: Readonly<Preferences> = { input: 'grid', dartboardMode: 'direct', highlight: true };

function normalize(value?: Partial<Preferences> | null): Preferences {
    const input = practiceInputs.find(item => item.id === value?.input)?.id ?? practiceDefaults.input;
    return {
        input,
        dartboardMode: value?.dartboardMode === 'precision' || value?.dartboardMode === 'assisted' ? value.dartboardMode : 'direct',
        highlight: typeof value?.highlight === 'boolean' ? value.highlight : practiceDefaults.highlight,
    };
}

type Hydration = 'loading' | 'ready' | 'error';
let hydration: Hydration = 'loading';
const listeners = new Set<() => void>();
export const getPracticePreferenceHydration = () => hydration;
function publishHydration(value: Hydration) {
    hydration = value;
    listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export const usePracticePreferences = create<PreferenceStore>()(persist((set, get) => ({
    ...practiceDefaults,
    setPreferences: update => { if (hydration === 'ready') set(normalize({ ...get(), ...update })); },
    restoreDefaults: () => { if (hydration === 'ready') set(practiceDefaults); },
}), {
    name: 'darts-tracker-practice-preferences-v1',
    version: 1,
    storage: createJSONStorage(() => AsyncStorage),
    partialize: state => ({ input: state.input, dartboardMode: state.dartboardMode, highlight: state.highlight }),
    merge: (saved, current) => ({ ...current, ...normalize(saved as Partial<Preferences> | undefined) }),
    onRehydrateStorage: () => {
        publishHydration('loading');
        return (state, error) => publishHydration(state && !error ? 'ready' : 'error');
    },
}));

export function usePracticePreferenceHydration() {
    return useSyncExternalStore(subscribe, getPracticePreferenceHydration, getPracticePreferenceHydration);
}
