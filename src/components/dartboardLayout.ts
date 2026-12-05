import type { DartboardPoint } from '../engine/dartboardSelection';
import { DARTBOARD_BANDS, DARTBOARD_SECTORS } from '../engine/dartboardGeometry';
import type { IntendedTarget } from '../types/scoring';

export type DartboardHighlight = Exclude<IntendedTarget, { kind: 'unknown' }>;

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

export function boardPoint(radius: number, angle: number): DartboardPoint {
    return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
}

const labelRadius = (1 + DARTBOARD_BANDS[5].outerRadius) / 2;
export const boardLabels = DARTBOARD_SECTORS.map(({ segment, startAngle, endAngle }) => ({
    segment, ...boardPoint(labelRadius, (startAngle + endAngle) / 2),
}));

export function targetRegions(target: DartboardHighlight) {
    const sector = target.kind !== 'bull' ? DARTBOARD_SECTORS.find(item => item.segment === target.segment) : undefined;
    if (target.kind !== 'bull' && !sector) return [];
    return DARTBOARD_BANDS.flatMap((band, index) => {
        if (band.kind === 'miss' || (!!sector !== (index >= 2))
            || (target.kind !== 'any-ring' && band.multiplier !== target.multiplier)) return [];
        return [{ kind: band.kind, inner: DARTBOARD_BANDS[index - 1]?.outerRadius ?? 0, outer: band.outerRadius, sector }];
    });
}

type Landing = { index: number; selection: DartboardPoint };
export type PlacedDart = Landing & { badge: DartboardPoint };
export const markerBadgeRadius = 0.047;
const distance = (a: DartboardPoint, b: DartboardPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** Stored landing points stay fixed. Only their numbered captions are placed. */
export function placeDartBadges(landings: readonly Landing[], target?: DartboardHighlight, previous: readonly PlacedDart[] = []): PlacedDart[] {
    const reserved = target ? targetRegions(target) : [];
    const placed: PlacedDart[] = [];
    const clearance = markerBadgeRadius + 0.012;
    const ordered = [...landings].sort((a, b) => a.index - b.index);
    for (const landing of ordered) {
        const prior = previous.find(item => item.index === landing.index && item.selection === landing.selection);
        const candidates = Array.from({ length: 48 }, (_, step) => {
            const offset = boardPoint(0.14 + Math.floor(step / 16) * 0.052, (landing.index * 5 + step) * Math.PI / 8);
            return { x: landing.selection.x + offset.x, y: landing.selection.y + offset.y };
        }).filter(point => Math.hypot(point.x, point.y) <= 1 - clearance);
        if (prior) candidates.unshift(prior.badge);
        let best = candidates[0] ?? { x: 0, y: 0 };
        let bestCost = Infinity;
        for (const point of candidates) {
            const radius = Math.hypot(point.x, point.y);
            const overlapsTarget = reserved.some(({ inner, outer, sector }) => {
                if (radius + clearance < inner || radius - clearance > outer) return false;
                if (!sector || radius <= clearance) return true;
                const centre = (sector.startAngle + sector.endAngle) / 2;
                const angle = Math.atan2(point.x, -point.y) - centre;
                return Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)))
                    < (sector.endAngle - sector.startAngle) / 2 + Math.asin(clearance / radius);
            });
            const overlapsNumber = boardLabels.some(label => Math.abs(point.x - label.x) < clearance + 0.061
                && Math.abs(point.y - label.y) < clearance + 0.05);
            const overlapsBadge = placed.some(item => distance(item.badge, point) < 2 * clearance);
            const overlapsLanding = landings.some(item => distance(item.selection, point) < clearance + 0.01);
            // When space is tight, favour reading the dart numbers and seeing the recommended target.
            const cost = Number(overlapsBadge) * 8 + Number(overlapsTarget) * 4
                + Number(overlapsNumber) * 2 + Number(overlapsLanding);
            if (cost < bestCost) {
                best = point;
                bestCost = cost;
                if (cost === 0) break;
            }
        }
        placed.push({ ...landing, badge: best });
    }
    return placed;
}
