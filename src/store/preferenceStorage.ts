import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage } from 'zustand/middleware';
import { useSyncExternalStore } from 'react';

export const usePreferenceErrors = create<Record<string, boolean>>(() => ({}));
export type PreferenceLoad = 'loading' | 'ready' | 'error' | 'corrupt' | 'unsupported';
class InvalidPreference extends Error {
    constructor(readonly reason: 'corrupt' | 'unsupported') { super(reason); }
}
export function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

// A preference store owns its hydration status, reset generation and writes.
export function preferencePersistence<T>(name: string, validate: (state: unknown) => boolean) {
    let status: PreferenceLoad = 'loading';
    let generation = 0;
    let readingGeneration = 0;
    let pendingSelection: (() => void) | undefined;
    let writeNumber = 0;
    const listeners = new Set<() => void>();
    const publish = (next: PreferenceLoad) => {
        status = next;
        listeners.forEach(fn => fn());
    };
    const subscribe = (fn: () => void) => {
        listeners.add(fn);
        return () => { listeners.delete(fn); };
    };
    const storage = createJSONStorage<T>(() => ({
        async getItem(key) {
            const raw = await AsyncStorage.getItem(key);
            if (raw === null) return null;
            let envelope: unknown;
            try { envelope = JSON.parse(raw); } catch { throw new InvalidPreference('corrupt'); }
            if (!isRecord(envelope) || !Number.isInteger(envelope.version)) throw new InvalidPreference('corrupt');
            if (envelope.version !== 1) throw new InvalidPreference('unsupported');
            if (!validate(envelope.state)) throw new InvalidPreference('corrupt');
            return raw;
        },
        removeItem: key => AsyncStorage.removeItem(key),
        async setItem(key, value) {
            const ticket = ++writeNumber;
            try {
                await AsyncStorage.setItem(key, value);
                if (ticket === writeNumber) usePreferenceErrors.setState({ [key]: false });
            } catch {
                if (ticket === writeNumber) usePreferenceErrors.setState({ [key]: true });
            }
        },
    }));
    return {
        status: () => status,
        useLoad: () => useSyncExternalStore(subscribe, () => status, () => status),
        // During a read, retain only the latest theme choice. Apply it once the
        // stored version has been checked. Failed reads require retry or reset.
        select(action: () => void) {
            if (status === 'ready') action();
            else if (status === 'loading' || status === 'error') pendingSelection = action;
        },
        reset(action: () => void) {
            generation++;
            pendingSelection = undefined;
            publish('ready');
            action();
        },
        options: {
            name, version: 1, storage,
            onRehydrateStorage: () => {
                const token = generation;
                readingGeneration = token;
                publish('loading');
                return (_state: unknown, error: unknown) => {
                    if (token !== generation) return;
                    publish(error instanceof InvalidPreference ? error.reason : error ? 'error' : 'ready');
                    if (!error && pendingSelection) {
                        const action = pendingSelection;
                        pendingSelection = undefined;
                        action();
                    }
                };
            },
        },
        merge(saved: unknown, current: T, normalize: (saved: unknown) => T) {
            return readingGeneration === generation ? { ...current, ...normalize(saved) } : current;
        },
    };
}

export function preferenceLoadMessage(status: PreferenceLoad) {
    if (status === 'unsupported') return 'Saved preferences use an unsupported version. Reset to replace them with current defaults, or retry after updating the app.';
    if (status === 'corrupt') return 'Saved preferences are damaged. Confirm reset to recover them.';
    return 'Preferences could not be read. Check device storage and retry, or confirm reset.';
}
