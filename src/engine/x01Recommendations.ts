import type { BoardNumber, BoardTarget } from '../types/scoring';
import { getLandingScore } from './scoringValidation';

type RecommendationBase = {
    readonly nextTarget: BoardTarget;
    readonly remainingAfterNext: number;
};

export type X01Recommendation =
    | (RecommendationBase & {
        readonly kind: 'checkout';
        readonly reason: 'preferred-legal-finish';
        readonly remainingRoute: readonly BoardTarget[];
    })
    | (RecommendationBase & {
        readonly kind: 'setup';
        readonly reason: 'leave-finishable-score';
        readonly nextVisitRoute: readonly BoardTarget[];
    });

export type CheckoutAdvice =
    | { kind: 'checkout'; dartsNeeded: number; route: string[]; message: string }
    | { kind: 'no-checkout'; message: string; setup?: { aim: string; leaves: number; nextOut?: string[] } };

export function recommendationTargetLabel(target: BoardTarget): string {
    if (target.kind === 'bull') return target.multiplier === 2 ? 'BULL' : '25';
    const prefix = ['', 'D', 'T'][target.multiplier - 1];
    return prefix + target.segment;
}

type Target = { readonly landing: BoardTarget; readonly score: number; readonly label: string };
type Route = readonly Target[];

function target(landing: BoardTarget): Target {
    return Object.freeze({ landing: Object.freeze(landing), score: getLandingScore(landing), label: recommendationTargetLabel(landing) });
}

const setupTargets = Array.from({ length: 20 }, (_, i) => ([1, 2, 3] as const).map(multiplier =>
    target({ kind: 'number', segment: (i + 1) as BoardNumber, multiplier }))).flat();
setupTargets.push(target({ kind: 'bull', multiplier: 1 }), target({ kind: 'bull', multiplier: 2 }));
const finishByScore = new Map(setupTargets.filter(item => item.landing.multiplier === 2).map(item => [item.score, item]));

const finishPreference = [
    'D20', 'D16', 'D18', 'D10', 'D12', 'D8', 'D6', 'D4', 'D2', 'BULL',
    'D14', 'D9', 'D11', 'D13', 'D15', 'D17', 'D19', 'D1', 'D3', 'D5', 'D7',
];
const finishRanks = new Map(finishPreference.map((label, index) => [label, index]));
const finishRank = (route: Route) => finishRanks.get(route[route.length - 1].label) ?? 999;

function validBudget(dartsLeft: number): boolean {
    return Number.isInteger(dartsLeft) && dartsLeft >= 1 && dartsLeft <= 3;
}

/** Each positive prefix must leave at least two. Any route of the budget or shorter is legal. */
function* legalRoutes(remaining: number, dartsLeft: number): Generator<Route> {
    if (!Number.isInteger(remaining) || remaining < 2 || remaining > 170 || !validBudget(dartsLeft)) return;
    const one = finishByScore.get(remaining);
    if (one) yield [one];
    if (dartsLeft < 2) return;

    for (const first of setupTargets) {
        const finish = finishByScore.get(remaining - first.score);
        if (finish) yield [first, finish];
    }
    if (dartsLeft < 3) return;

    for (const first of setupTargets) {
        const afterFirst = remaining - first.score;
        if (afterFirst < 2) continue;
        for (const second of setupTargets) {
            const finish = finishByScore.get(afterFirst - second.score);
            if (finish) yield [first, second, finish];
        }
    }
}

export function isCheckoutReachable(remaining: number, dartsLeft = 3): boolean {
    return !legalRoutes(remaining, dartsLeft).next().done;
}

function rankDefaultRoute(route: Route): number {
    let rank = route.length * 10000 + finishRank(route) * 10 + 200 - route[0].score;
    if (route[route.length - 1].label === 'BULL') rank += 40;
    for (const aim of route.slice(0, -1)) {
        if (aim.label === 'BULL') rank += 60;
        if (aim.label === '25') rank += 15;
    }
    return rank;
}

function preferredRoute(remaining: number, dartsLeft: number): Route | null {
    let best: Route | null = null;
    let rank = Infinity;
    for (const route of legalRoutes(remaining, dartsLeft)) {
        // Dart count outranks all other preferences. Ties keep the first route in board-target order.
        if (best && route.length > best.length) break;
        const candidate = rankDefaultRoute(route);
        if (candidate >= rank) continue;
        best = route;
        rank = candidate;
    }
    return best;
}

function preferredSetup(remaining: number): { aim: Target; leaves: number; route: Route } | null {
    if (!Number.isInteger(remaining) || remaining < 2 || remaining > 230) return null;
    let best: { aim: Target; leaves: number; route: Route } | null = null;
    let rank = Infinity;
    const routesByLeave = new Map<number, Route | null>();
    for (const aim of setupTargets) {
        const leaves = remaining - aim.score;
        if (leaves < 2 || leaves > 170) continue;
        if (!routesByLeave.has(leaves)) routesByLeave.set(leaves, preferredRoute(leaves, 3));
        const route = routesByLeave.get(leaves);
        if (!route) continue;
        const bullPenalty = aim.label === 'BULL' ? 60 : aim.label === '25' ? 20 : 0;
        const candidate = route.length * 10000 + finishRank(route) * 10 + 200 - aim.score + bullPenalty;
        if (candidate >= rank) continue;
        best = { aim, leaves, route };
        rank = candidate;
    }
    return best;
}

export function getX01Recommendation(remaining: number, dartsLeft: number): X01Recommendation | null {
    if (!validBudget(dartsLeft) || !Number.isInteger(remaining) || remaining < 2 || remaining > 230) return null;
    const route = preferredRoute(remaining, dartsLeft);
    if (route) {
        const [next, ...rest] = route;
        return {
            kind: 'checkout', reason: 'preferred-legal-finish', nextTarget: next.landing,
            remainingAfterNext: remaining - next.score, remainingRoute: rest.map(item => item.landing),
        };
    }
    const setup = preferredSetup(remaining);
    if (!setup) return null;
    return {
        kind: 'setup', reason: 'leave-finishable-score', nextTarget: setup.aim.landing,
        remainingAfterNext: setup.leaves, nextVisitRoute: setup.route.map(item => item.landing),
    };
}

/** Legacy presentation adapter. The typed recommendation is the Scoreboard's input. */
export function getCheckoutAdvice(remaining: number, dartsLeft: number): CheckoutAdvice {
    if (remaining <= 1) return { kind: 'no-checkout', message: 'No checkout from 1.' };
    const route = preferredRoute(remaining, Math.min(3, Math.floor(dartsLeft)));
    if (route) {
        const labels = route.map(item => item.label);
        return { kind: 'checkout', dartsNeeded: route.length, route: labels, message: `Checkout in ${route.length}: ${labels.join(' → ')}` };
    }
    const setup = preferredSetup(remaining);
    const message = `No checkout with ${dartsLeft} dart${dartsLeft === 1 ? '' : 's'} left.`;
    return setup
        ? { kind: 'no-checkout', message, setup: { aim: setup.aim.label, leaves: setup.leaves, nextOut: setup.route.map(item => item.label) } }
        : { kind: 'no-checkout', message };
}
