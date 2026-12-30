import { isRecord, preferencePersistence } from './preferenceStorage';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ScoringView } from '../application/checkoutCorrection';
import type { X01VisitCompletionPolicy } from '../types/domain';

export const scores = [301, 501, 701];
export const formats = [1, 3, 5, 7, 9];
export type Defaults = ScoringView & {
    startScore: number;
    bestOfLegs: number;
    visitCompletionPolicy: X01VisitCompletionPolicy;
};
export function normalizeDefaults(value?: Partial<Defaults> | null): Defaults {
    const { startScore = 501, bestOfLegs = 1 } = value ?? {};
    return {
        startScore: scores.includes(startScore) ? startScore : 501,
        bestOfLegs: formats.includes(bestOfLegs) ? bestOfLegs : 1,
        visitCompletionPolicy: value?.visitCompletionPolicy === 'manual' ? 'manual' : 'automatic',
        method: value?.method === 'dartboard' ? 'dartboard' : 'keypad',
        mode: value?.mode === 'precision' || value?.mode === 'assisted' ? value.mode : 'direct',
        highlightTarget: value?.highlightTarget === true,
    };
}

type Store = { defaults: Defaults; update: (change: Partial<Defaults>) => void; reset: () => void };
const persistence = preferencePersistence<Store>('darts-tracker-x01-defaults-v1',
    state => isRecord(state) && isRecord(state.defaults) && Object.keys(normalizeDefaults()).every(key => key in (state.defaults as object)));
export const useDefaultsLoad = persistence.useLoad;
export const useX01Preferences = create<Store>()(persist<Store>(set => ({
    defaults: normalizeDefaults(),
    update: change => {
        if (persistence.status() === 'ready') set(state => ({ defaults: normalizeDefaults({ ...state.defaults, ...change }) }));
    },
    reset: () => persistence.reset(() => set({ defaults: normalizeDefaults() })),
}), {
    ...persistence.options,
    merge: (saved, current) => persistence.merge(saved, current, value => ({
        ...current, defaults: normalizeDefaults((value as Partial<Store> | undefined)?.defaults),
    })),
}));
