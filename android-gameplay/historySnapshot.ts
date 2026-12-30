import type { createGameplay } from './controller';

export async function readCommittedGameplay(game: ReturnType<typeof createGameplay>) {
    if (game.phase() === 'ready' && game.pending() === 0) return game.screen();
}
