export function moveTutorialSlide(index: number, step: -1 | 1, length: number) {
    return Math.max(0, Math.min(length - 1, index + step));
}

export function tutorialSwipe(dx: number, dy: number, threshold: number): -1 | 1 | undefined {
    if (Math.abs(dx) < threshold || Math.abs(dx) < 1.45 * Math.abs(dy)) return undefined;
    return dx < 0 ? 1 : -1;
}
