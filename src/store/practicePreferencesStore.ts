import { isRecord, preferencePersistence } from './preferenceStorage';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { DartboardInputMode } from '../engine/dartboardSelection';

export const practiceInputs = [
    { id: 'quick', label: 'Quick' }, { id: 'grid', label: 'Grid' }, { id: 'dartboard', label: 'Dartboard' },
] as const;
export type PracticeInput = typeof practiceInputs[number]['id'];

type Preferences = { input: PracticeInput; dartboardMode: DartboardInputMode; highlight: boolean };
type PreferenceStore = Preferences & {
    setPreferences: (update: Partial<Preferences>) => void;
    restoreDefaults: () => void;
    recoverDefaults: () => void;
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

const persistence = preferencePersistence<PreferenceStore>('darts-tracker-practice-preferences-v1',
    state => isRecord(state) && ['input', 'dartboardMode', 'highlight'].every(key => key in state));
export const getPracticePreferenceHydration = persistence.status;
export const usePracticePreferenceHydration = persistence.useLoad;

export const usePracticePreferences = create<PreferenceStore>()(persist<PreferenceStore>((set, get) => ({
    ...practiceDefaults,
    setPreferences: update => { if (persistence.status() === 'ready') set(normalize({ ...get(), ...update })); },
    restoreDefaults: () => { if (persistence.status() === 'ready') set(practiceDefaults); },
    recoverDefaults: () => persistence.reset(() => set(practiceDefaults)),
}), {
    ...persistence.options,
    merge: (saved, current) => persistence.merge(saved, current, value => ({
        ...current, ...normalize(value as Partial<Preferences> | undefined),
    })),
}));
