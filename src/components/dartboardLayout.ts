import type { DartboardPoint } from '../engine/dartboardSelection';

export function fitBoardDiameter(usableWidth: number, usableHeight: number) {
    const width = Math.min(520, Math.floor(usableWidth));
    // On short screens keep enough board surface for the narrow scoring bands.
    return Math.max(0, Math.min(width, Math.max(260, Math.floor(usableHeight))));
}

export function magnifierCorner(start: DartboardPoint) {
    return {
        horizontal: start.x > 0 ? 'left' : 'right',
        vertical: start.y > 0 ? 'top' : 'bottom',
    } as const;
}
