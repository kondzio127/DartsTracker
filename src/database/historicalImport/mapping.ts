import { mapClassic } from './mapClassic';
import { mapPractice } from './mapPractice';
import { mapX01 } from './mapX01';
import { bindingFits, HistoricalMapping, row, type RecordView } from './mappingEvidence';
import type { CreateSha256 } from './sourceCapture';
import type { SourceIndex } from './sourceIndex';

const stateFields = ['players', 'matches', 'currentMatch', 'currentLegState', 'currentLegId', 'currentLegWins',
    'aroundTheClockSessions', 'aroundTheClockPlayerIds', 'aroundTheClockStatesByPlayer', 'aroundTheClockCurrentPlayerIndex',
    'aroundTheClockDartInTurn', 'aroundTheClockStartedAt', 'aroundTheClockWinnerPlayerId', 'aroundTheClockUndoStack', 'practice'] as const;

function mapPlayers(map: HistoricalMapping, state: RecordView) {
    const nodes = state.array('players', true) ?? [];
    const records = nodes.map(node => {
        const view = map.object(node, ['id', 'name', 'nickname', 'flag', 'isHidden', 'createdAt']);
        const id = view.text('id');
        const name = view.text('name', false, true);
        const nickname = view.text('nickname', true, true);
        const flag = view.text('flag', true, true);
        const hidden = view.boolean('isHidden', true);
        const createdAt = view.time('createdAt');
        return { node, id, name, nickname, flag, hidden, createdAt, valid: view.valid };
    });
    const ids = map.identityCounts(nodes);
    for (const player of records) {
        const { node, id, name, nickname, flag, hidden, createdAt, valid } = player;
        if (!valid || id === undefined || ids.get(id) !== 1 || !bindingFits(id) || name === undefined || createdAt === undefined) {
            const identityNode = map.index.entries(node).find(member => member.name === 'id');
            if (identityNode && id !== undefined && ids.get(id) !== 1) {
                map.decision(node, 'id', identityNode, 'compatibility', 'ambiguous', 'contradictory');
            }
            map.item(node, 'player', 'compatibility');
            map.result.compatibility.set(node.id, { kind: 'opaque', origin: map.origin(node) });
            continue;
        }
        map.item(node, 'player', 'normalized');
        map.bind(node, 'players', [id]);
        if (hidden === undefined) map.decision(node, 'isHidden', undefined, 'derived', 'default');
        map.result.players.add(id);
        map.result.gameplay.push([row('players', id, name, nickname ?? null, flag ?? null, Number(hidden ?? false), createdAt)]);
    }
}

export async function mapHistoricalSource(archiveId: string, index: SourceIndex, createSha256: CreateSha256) {
    const map = new HistoricalMapping(archiveId, index);
    const root = index.nodes[0];
    const envelope = map.object(root, ['state', 'version'], true);
    const version = envelope.number('version', 0, 4, true);
    const stateNode = envelope.use('state', 'object');
    if (!stateNode || (envelope.has('version') && version === undefined)) {
        map.block('envelope-uninspectable', root);
        map.result.compatibility.set(root.id, { kind: 'opaque', origin: map.origin(root) });
        return map.finish();
    }
    if (!envelope.valid) map.block('envelope-members-unresolved', root);
    const state = map.object(stateNode, stateFields, true);
    const recognized = (['players', 'matches', 'aroundTheClockSessions'] as const).some(name => state.get(name)?.kind === 'array') ||
        (state.get('currentMatch')?.kind === 'object' && state.get('currentLegState')?.kind === 'object' &&
            state.get('currentLegId')?.kind === 'string') ||
        (state.get('aroundTheClockPlayerIds')?.kind === 'array' && state.get('aroundTheClockStatesByPlayer')?.kind === 'object' &&
            state.get('aroundTheClockStartedAt')?.kind === 'string');
    if ((version === undefined || version === 0) && !recognized) {
        map.block('early-envelope-unrecognized', stateNode);
        map.result.compatibility.set(root.id, { kind: 'opaque', origin: map.origin(root) });
        return map.finish();
    }
    if (!state.valid) map.block('state-members-unresolved', stateNode);
    for (const name of ['players', 'matches', 'aroundTheClockSessions'] as const) {
        if (state.has(name) && state.get(name)?.kind !== 'array') map.block('source-collection-unresolved', state.get(name) ?? stateNode);
    }
    mapPlayers(map, state);
    await mapX01(map, state, createSha256);
    await mapClassic(map, state, createSha256);
    mapPractice(map, state);
    return map.finish();
}
