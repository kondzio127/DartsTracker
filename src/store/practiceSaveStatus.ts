export type PracticeSaveStatus = 'idle' | 'saving' | 'saved' | 'failed';

let latest: { payload: unknown; status: PracticeSaveStatus } | undefined;
const listeners = new Set<() => void>();

export function getPracticeSaveStatus(payload: unknown): PracticeSaveStatus {
    return latest?.payload === payload ? latest?.status ?? 'idle' : 'idle';
}

export function subscribePracticeSaveStatus(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function publish(payload: unknown, status: PracticeSaveStatus) {
    const ticket = { payload, status };
    latest = ticket;
    listeners.forEach(listener => listener());
    return ticket;
}

export function trackPracticeWrite(payload: unknown, write: Promise<unknown> | undefined) {
    if (payload === undefined || getPracticeSaveStatus(payload) === 'saved') return;
    const ticket = publish(payload, 'saving');
    Promise.resolve(write).then(
        () => { if (latest === ticket) publish(payload, 'saved'); },
        () => { if (latest === ticket) publish(payload, 'failed'); },
    );
}

export function acknowledgePracticeWrite(payload: unknown) {
    if (payload !== undefined && getPracticeSaveStatus(payload) !== 'saved') publish(payload, 'saved');
}
