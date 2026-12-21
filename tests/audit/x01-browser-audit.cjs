// See README.md for the Node 24, Expo Web and isolated Chrome setup.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const url = new URL(process.env.DARTS_AUDIT_URL || 'http://localhost:8081/');
if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) {
    throw Error('Serve the audit app over HTTP on loopback.');
}
const key = 'darts-tracker-store-v1';
const expectCounts = (values, prefixes) => values.filter(value => prefixes.some(prefix => value.startsWith(prefix)));

async function chrome(portFile) {
    let port;
    for (let i = 0; i < 100 && !port; i++) {
        try { port = (await fs.readFile(portFile, 'utf8')).trim().split(/\r?\n/)[0]; }
        catch { await pause(100); }
    }
    if (!/^\d{1,5}$/.test(port ?? '')) throw Error('Chrome did not provide a local debugging port.');
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = pages.find(page => page.type === 'page' && page.url === 'about:blank');
    if (!page) throw Error('Open Chrome with a fresh audit profile and an about:blank tab.');
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener('error', reject, { once: true });
    });
    let seq = 0;
    const waiting = new Map(), errors = [];
    socket.addEventListener('message', ({ data }) => {
        const m = JSON.parse(data);
        if (m.id) {
            const pending = waiting.get(m.id);
            waiting.delete(m.id);
            if (m.error) pending.reject(Error(m.error.message)); else pending.resolve(m.result);
        } else if (m.method === 'Runtime.exceptionThrown') {
            errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
        }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        waiting.set(++seq, { resolve, reject });
        socket.send(JSON.stringify({ id: seq, method, params }));
    });
    const ev = async expression => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    const settled = () => send('Runtime.evaluate', {
        expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))',
        awaitPromise: true,
    });
    const body = () => ev('document.body?.innerText ?? ""');
    const wait = async (run, description) => {
        for (let i = 0; i < 220; i++) {
            const result = await run();
            if (result) return result;
            await pause(20);
        }
        throw Error(description + '\n' + await body());
    };
    const label = text => `[aria-label=${JSON.stringify(text)}]`;
    const elements = (query, text) => `[...document.querySelectorAll(${JSON.stringify(query)})].filter(e=>e.getBoundingClientRect().width>0 && !e.closest('[aria-hidden="true"]')${text === undefined ? '' : '&&e.childElementCount===0&&e.textContent.trim()===' + JSON.stringify(text)})`;
    const box = (query, text, index = 0) => wait(() => ev(`(${elements(query, text)})[${index}]?.getBoundingClientRect().toJSON()`), `box ${text ?? query} #${index}`);
    const mouse = (type, [x, y], buttons) => send('Input.dispatchMouseEvent', { type, x, y, buttons, button: 'left', clickCount: 1 });
    const down = p => mouse('mousePressed', p, 1);
    const up = p => mouse('mouseReleased', p, 0);
    const tap = async p => { await down(p); await up(p); };
    const click = async (query, text, index = 0) => {
        await box(query, text, index);
        const r = await ev(`(()=>{const e=(${elements(query, text)})[${index}];e.scrollIntoView({block:'nearest',behavior:'instant'});return e.getBoundingClientRect().toJSON()})()`);
        await tap([r.x + r.width / 2, r.y + r.height / 2]);
    };
    const clickLabel = text => click(label(text));
    const clickText = (text, index) => click('div,span', text, index);
    const hasText = text => wait(async () => (await body()).includes(text), `screen text ${text}`);
    const choose = async text => {
        const checked = () => ev(`(${elements(label(text))})[0]?.getAttribute('aria-checked') === 'true'`);
        if (!(await checked())) await clickLabel(text);
        await wait(checked, `checked ${text}`);
    };
    const saved = () => ev(`JSON.parse(localStorage.getItem(${JSON.stringify(key)}))?.state`);
    const savedWhen = (predicate, description) => wait(async () => {
        const snapshot = await saved();
        return snapshot && predicate(snapshot) && snapshot;
    }, description);
    const back = async () => {
        const selector = '[aria-label*="back" i]';
        if (await ev(`(${elements(selector)}).length`)) await click(selector);
        else await click('header img, header button, [role=banner] [role=button]');
    };
    try {
        await send('Page.enable');
        await send('Runtime.enable');
        await send('Emulation.setDeviceMetricsOverride', { width: 440, height: 956, deviceScaleFactor: 1, mobile: true });
        await send('Page.navigate', { url: url.href });
        await hasText('Darts Tracker');
        assert.equal(await ev(`localStorage.getItem(${JSON.stringify(key)}) === null`), true,
            'Refusing to audit a profile with any saved game data.');
    } catch (error) {
        socket.close();
        throw error;
    }
    return { send, ev, settled, wait, body, box, down, up, tap, click, clickText, clickLabel, hasText, choose, saved, savedWhen,
        back, errors, close: () => socket.close() };
}

const dart = (segment, multiplier = 1) => ({
    segment, multiplier, score: segment === 25 ? (multiplier === 2 ? 50 : 25) : segment * multiplier,
});
const miss = dart(0), bull = dart(25, 2), t20 = dart(20, 3), d20 = dart(20, 2);
const all = Array.from({ length: 20 }, (_, i) => [dart(i + 1), dart(i + 1, 2), dart(i + 1, 3)]).flat().concat([dart(25), bull]);
const opportunities = new Set();
for (const finish of all.filter(d => d.multiplier === 2)) {
    for (const a of [miss, ...all]) for (const b of [miss, ...all]) opportunities.add(finish.score + a.score + b.score);
}
const boardOrder = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const boardModes = ['Direct', 'Precision', 'Assisted'];

function independentStats(matches, playerId) {
    const relevant = matches.filter(match => match.players.includes(playerId));
    const legs = relevant.flatMap(match => match.legs.map(leg => ({ ...leg, start: match.start, match: match.id })))
        .map(leg => ({ ...leg, visits: leg.visits.filter(visit => visit.player === playerId) }))
        .filter(leg => leg.visits.length);
    const visits = legs.flatMap(leg => leg.visits);
    const darts = visits.flatMap(visit => visit.darts);
    const points = visits.reduce((sum, visit) => sum + visit.credit, 0);
    const first = legs.flatMap(leg => leg.visits.flatMap(visit => visit.darts.map(d => visit.bust ? 0 : d.score)).slice(0, 9));
    const win = visits.filter(visit => visit.checkout).length;
    function conversion(min, max) {
        const eligible = visits.filter(v => v.start >= min && v.start <= max && opportunities.has(v.start));
        const made = eligible.filter(v => v.checkout).length;
        return { made, eligible: eligible.length, pct: eligible.length ? made * 100 / eligible.length : null };
    }
    function split(started) {
        const eligible = legs.filter(leg => (leg.starter === playerId) === started);
        const made = eligible.filter(leg => leg.winner === playerId).length;
        return { made, eligible: eligible.length, pct: eligible.length ? made * 100 / eligible.length : null };
    }
    const best = legs.filter(leg => leg.winner === playerId).map(leg => {
        const count = leg.visits.reduce((sum, visit) => sum + visit.darts.length, 0);
        return { start: leg.start, darts: count, avg: leg.visits.reduce((sum, visit) => sum + visit.credit, 0) * 3 / count };
    }).sort((a, b) => a.darts - b.darts || b.avg - a.avg)[0] ?? null;
    return {
        matches: relevant.length, matchWins: relevant.filter(match => match.winner === playerId).length,
        legWins: legs.filter(leg => leg.winner === playerId).length, count: darts.length, points,
        avg: darts.length ? points * 3 / darts.length : null,
        first9: first.length ? first.reduce((a, b) => a + b, 0) * 3 / first.length : null,
        wins: win, busts: visits.filter(v => v.bust).length,
        bands: [[2, 170], [40, 80], [81, 120], [121, 170]].map(([min, max]) => conversion(min, max)),
        doubles: Object.fromEntries([...Array(20)].map((_, i) => [i + 1, darts.filter(d => d.segment === i + 1 && d.multiplier === 2).length]).filter(([, n]) => n)),
        bulls: darts.filter(d => d.segment === 25 && d.multiplier === 2).length,
        high: [100, 140, 180].map(threshold => visits.filter(v => v.credit >= threshold).length),
        split: [split(true), split(false)], best,
    };
}

const metric = value => value === null ? '—' : value.toFixed(1);
const percent = value => value === null ? '—' : `${metric(value)}%`;
const ratio = value => value.pct === null ? '—' : `${value.made}/${value.eligible} (${percent(value.pct)})`;
const winRatio = value => value.pct === null ? '—' : `${percent(value.pct)} (${value.made}/${value.eligible})`;
const prefixes = ['3-dart avg:', 'Recorded darts:', 'Checkout visits converted:', 'Recorded checkouts:'];
const expectsMetrics = (stats, conversion) => [
    `3-dart avg: ${metric(stats.avg)}`, `Recorded darts: ${stats.count || '—'}`,
    ...(conversion ? [`Checkout visits converted: ${ratio(stats.bands[0])}`] : []),
    `Recorded checkouts: ${stats.count ? stats.wins : '—'}`,
];
const bodyLines = async c => (await c.body()).split(/\r?\n/).map(s => s.trim()).filter(Boolean);

function visitRecord(id, player, start, darts) {
    const remainder = start - darts.reduce((sum, d) => sum + d.score, 0);
    const checkout = remainder === 0 && darts.at(-1).multiplier === 2;
    const bust = remainder < 2 && !checkout;
    return { id, player, start, darts, checkout, bust,
        end: bust ? start : remainder, credit: bust ? 0 : start - remainder };
}

async function gameplay(c, results, output) {
    const names = ['Audit A', 'Audit B', 'Audit C', 'Audit D'];
    const matches = [];
    const matrix = [
        [301, 1, 1, false, 'Keypad', 'double', 'equivalent'],
        [301, 1, 1, true, 'Direct', 'double', 'equivalent'],
        [301, 2, 3, false, 'Precision', 'bull', 'special'],
        [501, 2, 3, true, 'Assisted', 'bull', 'reload-checkout'],
        [501, 4, 5, false, 'mixed', 'double', 'reload-draft'],
        [301, 4, 5, true, 'mixed', 'bull', 'correction'],
        [501, 1, 1, false, 'Assisted', 'bull'],
        [501, 1, 1, true, 'Precision', 'double'],
        [301, 2, 1, false, 'Direct', 'bull'],
        [501, 2, 1, true, 'Keypad', 'double'],
        [301, 4, 3, false, 'mixed', 'bull'],
        [501, 4, 3, true, 'mixed', 'double'],
    ];
    const rawLine = value => JSON.stringify(value);
    const save = () => fs.writeFile(output, JSON.stringify(results, null, 2));
    async function home() {
        await c.send('Page.reload');
        await c.hasText('Darts Tracker');
        await c.box('[aria-label="New Game"]');
    }
    await c.clickLabel('Players');
    for (const name of names) {
        await c.clickText('Add player');
        const r = await c.box('input[placeholder="e.g. Konrad"]');
        await c.tap([r.x + r.width / 2, r.y + r.height / 2]);
        await c.send('Input.insertText', { text: name });
        await c.clickText('Save');
        await c.savedWhen(s => s.players.some(p => p.name === name), `created ${name}`);
        await c.hasText(name);
    }
    const ids = (await c.saved()).players.map(p => p.id);
    const playerName = id => names[ids.indexOf(id)];
    await home();
    const board = '[data-testid="dartboard-target"]';
    let inputCount = 0;
    const modesSeen = new Set();
    async function readTimeline(size) {
        const read = () => c.ev(`[...document.querySelectorAll('div,span')].filter(e => !e.childElementCount
            && /^#[0-9]+ /.test(e.textContent) && !e.closest('[aria-hidden="true"]')).map(e =>
            ({ key:Number(e.textContent.match(/^#([0-9]+)/)[1]), lines:e.parentElement.innerText.split(/\\r?\\n/) }))`);
        const rows = new Map();
        for (let pass = 0; pass < size + 1 && rows.size < size; pass++) {
            const rendered = await read();
            for (const row of rendered) rows.set(row.key, row.lines);
            if (rows.size < size) {
                const last = Math.max(...rows.keys());
                await c.ev(`[...document.querySelectorAll('div,span')].find(e => !e.childElementCount
                    && e.textContent.startsWith('#${last} '))?.scrollIntoView({block:'start',behavior:'instant'})`);
                await c.settled();
            }
        }
        assert.equal(rows.size, size, 'rendered timeline visit count');
        return [...rows].sort(([a], [b]) => a - b).map(([, lines]) => lines);
    }

    async function enter(d, style) {
        if (d.segment === 0) return c.clickLabel('Miss');
        modesSeen.add(style);
        if (style === 'Keypad') {
            await c.choose('Keypad');
            if (d.segment === 25) return c.clickLabel(d.multiplier === 2 ? 'Bull' : '25');
            if (d.multiplier > 1) await c.clickLabel(d.multiplier === 2 ? 'Double multiplier' : 'Treble multiplier');
            return c.clickLabel(`Score ${d.segment}`);
        }
        await c.choose('Dartboard');
        await c.choose(style);
        await c.settled();
        const rect = await c.box(board);
        const angle = boardOrder.indexOf(d.segment) * Math.PI / 10;
        const radius = d.segment === 25 ? (d.multiplier === 2 ? 0 : 0.049)
            : style === 'Assisted' || d.multiplier === 1 ? 0.32 : d.multiplier === 3 ? 0.46 : 0.736;
        const p = [rect.x + rect.width * (1 + Math.sin(angle) * radius) / 2,
            rect.y + rect.height * (1 - Math.cos(angle) * radius) / 2];
        if (style === 'Precision') {
            await c.down(p);
            await c.box('[data-testid="dartboard-precision-preview"]');
            await c.up(p);
        } else {
            await c.tap(p);
        }
        if (style === 'Assisted') {
            const option = d.segment === 25 ? String(d.score) : ['Single', 'Double', 'Treble'][d.multiplier - 1];
            await c.clickLabel(`${option}, ${d.score} points`);
        }
    }

    for (const [index, [start, count, bestOf, manual, method, finish, feature]] of matrix.entries()) {
        const scenario = `${index + 1}. ${start} · ${count}p · BO${bestOf} · ${manual ? 'Manual' : 'Automatic'} · ${method}${feature ? ' · ' + feature : ''}`;
        console.log('PLAY ' + scenario);
        await c.clickLabel('New Game');
        await c.hasText('Visit completion');
        for (const name of names.slice(0, count)) await c.clickText(name);
        await c.clickText(String(start));
        if (bestOf > 1) {
            await c.clickText('Best of');
            await c.clickText(String(bestOf));
        }
        await c.choose(manual ? 'Manual' : 'Automatic');
        await c.clickText('Start X01');
        const initial = await c.savedWhen(s => s.currentMatch?.startScore === start && s.currentMatch?.playerIds?.length === count, 'new match');
        const id = initial.currentMatch.id;
        const model = { id, scenario, start, players: ids.slice(0, count), legs: [], wins: {}, actions: [] };
        assert.deepEqual(initial.currentMatch.playerIds, model.players);
        assert.equal(initial.currentMatch.bestOfLegs, bestOf);
        assert.equal(initial.currentMatch.visitCompletionPolicy, manual ? 'manual' : 'automatic');
        const matchWinner = model.players[index < 3 ? 0 : index % count];
        const competitive = index === 3 || index === 5;
        let turn, remaining, player, active, winner;
        const persistedMatch = snapshot => snapshot.matches.find(m => m.id === id);
        const ledgerRows = visits => visits.map(v => ({
            playerId: v.player, remainingBefore: v.start, remainingAfter: v.end, totalScore: v.credit,
            isBust: v.bust, isCheckout: v.checkout, scores: v.darts.map(d => d.score), segments: v.darts.map(d => d.segment),
            multipliers: v.darts.map(d => d.multiplier),
        }));
        const snapshotRows = visits => visits.map(({ playerId, remainingBefore, remainingAfter, totalScore, isBust, isCheckout, scores, segments, multipliers }) =>
            ({ playerId, remainingBefore, remainingAfter, totalScore, isBust, isCheckout, scores, segments, multipliers }));
        const snapshotDraft = (list, note) => c.savedWhen(s =>
            s.currentLegId === active && rawLine(s.currentLegState.turnDarts) === rawLine(list), note);
        async function reloadDraft(list, checkout) {
            await home();
            const restored = await snapshotDraft(list, 'draft after reload');
            assert.equal(restored.currentLegState.turnStatus, checkout ? 'CHECKOUT' : 'IN_PROGRESS');
            assert.equal(restored.currentMatch.legs.length, model.legs.indexOf(turn));
            await c.clickLabel('Resume X01 Match');
            await c.box('[data-testid="x01-remaining"]');
            model.actions.push({ reload: checkout ? 'checkout' : 'ordinary', player, darts: list });
        }
        function styleFor(d) {
            return d.segment === 0 ? 'Miss' : method === 'mixed' ? ['Keypad', ...boardModes][inputCount++ % 4] : method;
        }
        async function input(list, { undoFirst = false, reload = false, undoCheckout = false } = {}) {
            const visit = visitRecord(turn.visits.length, player, remaining[player], list);
            const commitAutomatically = !manual && (visit.bust || visit.checkout || list.length === 3);
            let draft = [];
            for (const [at, d] of list.entries()) {
                const entered = at === 0 && undoFirst ? dart(1) : d;
                const style = styleFor(entered);
                await enter(entered, style);
                model.actions.push({ player, style, dart: entered });
                draft.push(entered);
                if (!commitAutomatically || at + 1 < list.length) await snapshotDraft(draft, `accepted ${style} ${d.score}`);
                if (at === 0 && undoFirst) {
                    await c.clickLabel('Undo');
                    await snapshotDraft([], 'first dart undone');
                    model.actions.push({ undo: 'dart', player, dart: entered });
                    const replacement = styleFor(d);
                    await enter(d, replacement);
                    draft[0] = d;
                    await snapshotDraft(draft, 'replacement dart accepted');
                    model.actions.push({ player, style: replacement, dart: d });
                }
                if (at === 0 && reload && !visit.checkout) await reloadDraft(draft, false);
            }
            if (undoCheckout) {
                await c.clickLabel('Undo');
                await snapshotDraft(list.slice(0, -1), 'pending checkout undone');
                model.actions.push({ undo: 'checkout', player, dart: list.at(-1) });
                const d = list.at(-1), style = styleFor(d);
                await enter(d, style);
                await snapshotDraft(list, 'checkout corrected');
                model.actions.push({ player, dart: d, style });
            }
            if (reload && visit.checkout) await reloadDraft(list, true);
            if (!commitAutomatically) {
                const label = visit.bust ? 'Confirm Bust' : visit.checkout ? 'Confirm Checkout' : list.length === 3 ? 'Confirm Visit' : 'End Turn';
                await c.clickLabel(label);
            }
            turn.visits.push(visit);
            remaining[player] = visit.end;
            if (visit.checkout) {
                turn.winner = player;
                model.wins[player] = (model.wins[player] ?? 0) + 1;
                const after = await c.savedWhen(s => persistedMatch(s)?.legs.length === model.legs.length, 'checkout archived');
                const leg = persistedMatch(after).legs.at(-1);
                assert.equal(leg.winnerPlayerId, player);
                assert.equal(leg.startingPlayerId, turn.starter);
                assert.deepEqual(snapshotRows(leg.visits), ledgerRows(turn.visits));
            } else {
                player = model.players[(model.players.indexOf(player) + 1) % count];
                const after = await c.savedWhen(s => s.currentLegState?.visits.length === turn.visits.length
                    && s.currentLegState?.turnDarts.length === 0, 'visit archived');
                assert.equal(after.currentLegState.currentPlayerId, player);
                assert.deepEqual(after.currentLegState.scoresByPlayer, remaining);
                assert.deepEqual(snapshotRows(after.currentLegState.visits), ledgerRows(turn.visits));
            }
        }
        async function winnerTurn() {
            while (player !== winner) await input([miss]);
        }
        async function toScore(target, reload = false) {
            await winnerTurn();
            let delta = remaining[winner] - target;
            const wanted = [];
            while (delta >= 60) { wanted.push(t20); delta -= 60; }
            if (delta > 0) {
                const exact = all.find(d => d.score === delta);
                if (exact) wanted.push(exact);
                else wanted.push(dart(20), all.find(d => d.score === delta - 20));
            }
            for (let i = 0; i < wanted.length; i += 3) {
                await winnerTurn();
                await input(wanted.slice(i, i + 3), { reload: reload && i === 0 });
            }
            assert.equal(remaining[winner], target);
        }
        for (let i = 0; i < (competitive ? bestOf : (bestOf + 1) / 2); i++) {
            winner = competitive && i % 2 === 1 ? model.players[(model.players.indexOf(matchWinner) + 1) % count] : matchWinner;
            const startState = await c.savedWhen(s => s.currentMatch?.id === id && s.currentMatch.legs.length === i, 'new leg');
            active = startState.currentLegId;
            player = model.players[i % count];
            assert.equal(startState.currentLegState.currentPlayerId, player);
            turn = { id: active, starter: player, visits: [] };
            model.legs.push(turn);
            remaining = Object.fromEntries(model.players.map(p => [p, start]));
            if (i === 0 && feature === 'special') {
                await toScore(169);
                await winnerTurn();
                await input([miss]);
                await toScore(40);
                for (const darts of [[t20], [dart(20), t20], [dart(5), dart(5), t20]]) {
                    await winnerTurn();
                    await input(darts);
                }
                await winnerTurn();
                await input([d20]);
                continue;
            }
            if (i === 0 && feature === 'correction') {
                await winnerTurn();
                await input([miss], { undoFirst: true });
            }
            const target = index === 6 ? 101 : index === 7 ? 141 : finish === 'bull' ? 50 : 40;
            const checkoutDarts = target === 101 ? [dart(17, 3), bull] : target === 141
                ? [t20, dart(19, 3), dart(12, 2)] : [finish === 'bull' ? bull : d20];
            await toScore(target, i === 0 && feature === 'reload-draft');
            await winnerTurn();
            await input(checkoutDarts, {
                reload: i === 0 && feature === 'reload-checkout',
                undoCheckout: i === 0 && feature === 'correction',
            });
        }
        model.winner = matchWinner;
        const final = await c.savedWhen(s => !s.currentMatch && persistedMatch(s)?.status === 'COMPLETED', 'finished match');
        const actual = persistedMatch(final);
        assert.deepEqual(actual.legWinsByPlayer, Object.fromEntries(model.players.map(p => [p, model.wins[p] ?? 0])));
        matches.push(model);
        const expected = Object.fromEntries(model.players.map(p => [playerName(p), independentStats([model], p)]));
        const screenExpect = model.players.flatMap(p => expectsMetrics(independentStats([model], p), true));
        await c.hasText('Match Summary');
        const summary = expectCounts(await bodyLines(c), prefixes);
        assert.deepEqual(summary, screenExpect, scenario + ' summary');
        assert.ok((await c.body()).includes(`Winner: ${playerName(matchWinner)}`));
        // Exercise both completion policies, including two- and three-dart finishes.
        const winning = turn.visits.at(-1).darts;
        await c.clickLabel('Undo Last Dart');
        const restored = await snapshotDraft(winning.slice(0, -1), 'summary correction');
        assert.equal(restored.currentMatch.id, id);
        assert.equal(restored.currentLegState.currentPlayerId, matchWinner);
        assert.equal(restored.currentLegState.scoresByPlayer[matchWinner], winning.at(-1).score);
        assert.equal(persistedMatch(restored).legs.length, model.legs.length - 1);
        await c.box('[data-testid="x01-remaining"]');
        await enter(winning.at(-1), 'Keypad');
        if (manual) await c.clickLabel('Confirm Checkout');
        await c.hasText('Match Summary');
        const corrected = await c.savedWhen(s => !s.currentMatch && persistedMatch(s)?.status === 'COMPLETED', 'corrected finish');
        assert.deepEqual(snapshotRows(persistedMatch(corrected).legs.at(-1).visits), ledgerRows(turn.visits));
        assert.deepEqual(expectCounts(await bodyLines(c), prefixes), screenExpect);
        await c.clickText('Done');
        await c.clickLabel('History');
        await c.hasText('View details');
        const history = await bodyLines(c);
        for (const line of [`Mode: X01 (${start})`, `Legs recorded: ${model.legs.length}`, `Winner: ${playerName(matchWinner)}`]) assert.ok(history.includes(line), line);
        await c.clickText('View details');
        await c.hasText('Match Detail');
        assert.ok(!(await c.body()).includes('Undo Last Dart'));
        const detail = expectCounts(await bodyLines(c), prefixes);
        assert.deepEqual(detail, screenExpect, scenario + ' detail');
        const legs = [];
        for (const [legIndex, played] of model.legs.entries()) {
            await c.clickText('Tap for details', legIndex);
            await c.hasText('Per-player (this leg)');
            const legLines = await bodyLines(c);
            const actualMetrics = expectCounts(legLines, prefixes);
            const expectedMetrics = model.players.flatMap(p => expectsMetrics(independentStats([{ ...model, legs: [played] }], p), false));
            assert.deepEqual(actualMetrics, expectedMetrics);
            assert.ok(legLines.includes(`Winner: ${playerName(played.winner)}`));
            assert.ok(legLines.includes(`Started: ${playerName(played.starter)}`));
            const timeline = await readTimeline(played.visits.length);
            for (const [at, visit] of played.visits.entries()) {
                assert.ok(timeline[at][0].endsWith(playerName(visit.player)), 'timeline player');
                assert.ok(timeline[at].includes(`Darts: ${visit.darts.map(d => d.score).join(', ')}`), 'timeline darts');
                assert.ok(timeline[at].includes(`Remaining after: ${visit.end}`), 'timeline remaining');
                assert.equal(Number(timeline[at].find(line => line.startsWith('Score:')).match(/^Score: (\d+)/)[1]), visit.credit);
            }
            legs.push({ expected: expectedMetrics, actual: actualMetrics, timeline });
            await c.back();
            await c.hasText('Match Detail');
        }
        results.matches.push({ scenario, visits: model.legs.flatMap(l => l.visits).length,
            darts: model.legs.flatMap(l => l.visits).reduce((n, v) => n + v.darts.length, 0), expected,
            actual: { summary, detail, legs, persisted: actual }, ledger: model, pass: true });
        await save();
        console.log('PASS ' + scenario);
        await home();
    }
    assert.deepEqual(independentStats([matches[0]], ids[0]), independentStats([matches[1]], ids[0]));
    results.equivalent = { matches: [matches[0].scenario, matches[1].scenario], pass: true };
    results.modes = [...modesSeen];
    await c.clickLabel('Players');
    for (const [index, id] of ids.entries()) {
        await c.clickText('Stats', index);
        await c.hasText('Recorded double landings');
        const expected = independentStats(matches, id);
        const lines = await bodyLines(c);
        const expectedPairs = [
            ['Recorded darts', String(expected.count)], ['Matches', String(expected.matches)], ['Legs won', String(expected.legWins)],
            ['Overall', ratio(expected.bands[0])], ['40–80', ratio(expected.bands[1])], ['81–120', ratio(expected.bands[2])],
            ['121–170', ratio(expected.bands[3])], ['Started', winRatio(expected.split[0])], ['Didn’t start', winRatio(expected.split[1])],
            ['Recorded checkouts', String(expected.wins)], ['Inner bull', String(expected.bulls)], ['100+', String(expected.high[0])],
            ['140+', String(expected.high[1])], ['180s', String(expected.high[2])],
            ...Object.entries(expected.doubles).map(([segment, n]) => [`D${segment}`, String(n)]),
        ];
        const seenPairs = expectedPairs.map(([label, value]) => {
            const actual = lines[lines.lastIndexOf(label) + (['Matches', 'Legs won'].includes(label) ? -1 : 1)];
            assert.equal(actual, value, label + ' for ' + names[index]);
            return [label, actual];
        });
        for (const [label, value] of [['3-dart avg', expected.avg], ['First 9 avg', expected.first9]]) {
            assert.equal(lines[lines.indexOf(label) - 1], metric(value));
        }
        const best = lines[lines.indexOf('Fastest recorded win') + 1];
        assert.equal(best, expected.best ? `${expected.best.start} start · ${expected.best.darts} darts · ${metric(expected.best.avg)} avg` : '—');
        await c.clickText('7d');
        const seven = await bodyLines(c);
        assert.equal(seven[seven.indexOf('Matches') - 1], String(expected.matches));
        await c.clickText('Session');
        const latest = independentStats([matches.filter(m => m.players.includes(id)).at(-1)], id);
        const session = await bodyLines(c);
        assert.equal(session[session.indexOf('Matches') - 1], '1');
        assert.equal(session[session.indexOf('3-dart avg') - 1], metric(latest.avg));
        await c.clickText('Compare');
        await c.hasText('Compare against');
        const comparison = await bodyLines(c);
        const avgAt = comparison.lastIndexOf('3-dart avg');
        for (const [label, a, b, format] of [
            ['3-dart avg', latest.avg, expected.avg, metric],
            ['First 9 avg', latest.first9, expected.first9, metric],
            ['Checkout visits converted', latest.bands[0].pct, expected.bands[0].pct, percent],
        ]) {
            const at = comparison.lastIndexOf(label);
            const delta = a - b;
            assert.deepEqual(comparison.slice(at + 1, at + 4), [
                format(a), format(b), a === null || b === null ? '—' : (delta > 0 ? '+' : '') + format(delta),
            ]);
        }
        const highAt = comparison.lastIndexOf('180s');
        assert.deepEqual(comparison.slice(highAt + 1, highAt + 4),
            [latest.high[2], expected.high[2], latest.high[2] - expected.high[2]].map(String));
        for (const [j, label] of ['Started win %', 'Not-started win %'].entries()) {
            const a = latest.split[j].pct, b = expected.split[j].pct;
            const at = comparison.indexOf(label);
            assert.deepEqual(comparison.slice(at + 1, at + 4), [percent(a), percent(b),
                a === null || b === null ? '—' : (a > b ? '+' : '') + percent(a - b)]);
        }
        results.aggregate.push({ player: names[index], expected, actual: { pairs: seenPairs, first9: lines[lines.indexOf('First 9 avg') - 1],
            average: lines[lines.indexOf('3-dart avg') - 1], best, comparison: comparison.slice(avgAt) }, pass: true });
        await save();
        await c.back();
        await c.hasText('Add player');
    }
}

async function fixtures(c, results) {
    const a = 'fixture-a';
    const b = 'fixture-b';
    const today = Date.now();
    const date = days => new Date(today - days * 86400000).toISOString();
    const visit = (id, rest, data) => ({ id, playerId: a, legId: 'leg-' + rest, totalScore: 0, remainingBefore: 301,
        remainingAfter: 301, isBust: false, isCheckout: false, ...data });
    const records = [
        [1, [visit('inner', 1, { scores: [25, 0, 50], segments: [25, 0, 25], multipliers: [1, 1, 2], totalScore: 75, remainingAfter: 226 })]],
        [10, [visit('unknown', 10, { totalScore: 50, remainingAfter: 251 })]],
        [40, [visit('contradictory', 40, { scores: [25, 0, 50], segments: [25, 25, 25], multipliers: [2, 2, 1], totalScore: 75, remainingAfter: 226 })]],
    ].map(([rest, visits]) => ({ id: 'fixture-' + rest, status: 'COMPLETED', mode: 'X01', createdAt: date(rest),
        startScore: 301, playerIds: [a], bestOfLegs: 1,
        legs: [{ id: 'leg-' + rest, sequence: 1, visits, startingPlayerId: a }],
    }));
    const missing = { ...records[1], id: 'fixture-unavailable', playerIds: [b],
        legs: [{ ...records[1].legs[0], startingPlayerId: b, visits: [
            { ...records[1].legs[0].visits[0], playerId: b, scores: [], totalScore: undefined, remainingBefore: undefined,
                remainingAfter: undefined, isBust: undefined, isCheckout: true },
        ] }],
    };
    const fixtureState = { players: [{ id: a, name: 'Legacy audit', createdAt: date(41) },
        { id: b, name: 'Legacy unavailable', createdAt: date(41) }], matches: [...records, missing] };
    await c.ev(`localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(JSON.stringify({ version: 4, state: fixtureState }))})`);
    await c.send('Page.reload');
    await c.hasText('Darts Tracker');
    await c.clickLabel('Players');
    await c.clickText('Stats');
    await c.hasText('Incomplete landing data in 2 of 3 visits.');
    const all = await bodyLines(c);
    assert.equal(all[all.indexOf('Inner bull') + 1], '1');
    assert.equal(all[all.indexOf('Recorded darts') + 1], '6 (partial count)');
    await c.clickText('30d');
    const thirty = await bodyLines(c);
    assert.equal(thirty[thirty.indexOf('Matches') - 1], '2');
    await c.clickText('7d');
    const seven = await bodyLines(c);
    assert.equal(seven[seven.indexOf('Matches') - 1], '1');
    assert.equal(seven[seven.indexOf('Inner bull') + 1], '1');
    assert.equal(seven[seven.indexOf('Recorded darts') + 1], '3');
    await c.clickText('Compare');
    await c.hasText('Partial coverage.');
    const comparison = await bodyLines(c);
    const average = comparison.lastIndexOf('3-dart avg');
    assert.deepEqual(comparison.slice(average + 1, average + 4), ['75.0', '75.0*', '—']);
    await c.back();
    await c.hasText('Legacy unavailable');
    await c.clickText('Stats', 1);
    await c.hasText('Landing data unavailable');
    const unavailable = await bodyLines(c);
    assert.equal(unavailable[unavailable.indexOf('Recorded darts') + 1], '—');
    assert.equal(unavailable[unavailable.indexOf('3-dart avg') - 1], '—');
    assert.equal(unavailable[unavailable.indexOf('Overall') + 1], '—');
    assert.equal(unavailable[unavailable.indexOf('Recorded checkouts') + 1], '1');
    assert.equal(unavailable[unavailable.indexOf('Didn’t start') + 1], '—');
    results.fixtures = {
        expected: { allMatches: 3, thirtyMatches: 2, sevenMatches: 1, innerBull: 1, partialRecordedDarts: 6 },
        actual: { all, thirty, seven, comparison, unavailable }, records: [...records, missing], pass: true,
    };
}

async function recommendations(c, results, output) {
    const board = '[data-testid="dartboard-target"]';
    const toggle = '[aria-label="Highlight target"]';
    const svgPart = name => `[data-testid="${name}"],[testid="${name}"]`;
    const rectOf = part => c.box(part);
    const overlay = svgPart('dartboard-recommendation');
    const count = selector => c.ev(`document.querySelectorAll(${JSON.stringify(selector)}).length`);
    const recommendation = () => c.ev('document.querySelector("[data-testid=x01-recommendation]")?.getAttribute("aria-label")');
    const advice = value => c.wait(async () => (await recommendation()) === value, `advice: ${value}`);
    const checked = () => c.ev(`document.querySelector(${JSON.stringify(toggle)})?.getAttribute('aria-checked')`);
    const useDartboard = async () => {
        if (await count('[data-testid=x01-compact-input]')) await c.clickLabel('Use Dartboard');
        else await c.choose('Dartboard');
    };
    const useMode = async mode => {
        if (await count('[data-testid=x01-compact-mode]')) {
            await c.click('[data-testid=x01-compact-mode]');
            await c.box('[data-testid=x01-mode-menu]');
            await c.clickLabel(mode);
            await c.wait(async () => !(await count('[data-testid=x01-mode-menu]')), 'mode chooser closes');
        } else {
            await c.choose(mode);
        }
    };
    const changed = async () => {
        const was = await checked();
        await c.clickLabel('Highlight target');
        await c.wait(async () => (await checked()) !== was, 'highlight switch changes');
    };
    const part = name => c.wait(() => count(svgPart(name)), name);
    const photo = async name => {
        const image = await c.send('Page.captureScreenshot', { format: 'png' });
        const file = path.join(path.dirname(output), `${path.basename(output, '.json')}-${name}.png`);
        await fs.writeFile(file, Buffer.from(image.data, 'base64'), { flag: 'wx' });
        return path.basename(file);
    };
    async function prepare(score, theme, manual = true) {
        const date = '2026-01-01T12:00:00Z';
        const player = { id: 'recommendations-player', name: 'Checkout audit', createdAt: date };
        const match = { id: 'recommendations-match', status: 'IN_PROGRESS', mode: 'X01', createdAt: date,
            startScore: score, bestOfLegs: 1, playerIds: [player.id], legs: [], legWinsByPlayer: { [player.id]: 0 },
            visitCompletionPolicy: manual ? 'manual' : 'automatic' };
        const leg = { startScore: score, playerOrder: [player.id], scoresByPlayer: { [player.id]: score },
            currentPlayerId: player.id, visits: [], turnStartRemaining: score, turnDarts: [], turnStatus: 'IN_PROGRESS' };
        const state = { players: [player], currentMatch: match, matches: [match], currentLegState: leg,
            currentLegWins: { [player.id]: 0 }, currentLegId: 'recommendations-leg' };
        await c.ev(`localStorage.setItem(${JSON.stringify(key)},${JSON.stringify(JSON.stringify({ version: 4, state }))});
          localStorage.setItem('darts-tracker-theme-v1',${JSON.stringify(JSON.stringify({ version: 1, state: { themeId: theme } }))})`);
        await c.send('Page.reload');
        await c.box('[aria-label="Resume X01 Match"]');
        await c.clickLabel('Resume X01 Match');
        await c.box('[data-testid="x01-remaining"]');
    }
    async function point(x, y) {
        const r = await rectOf(board);
        return [r.x + r.width * (1 + x) / 2, r.y + r.height * (1 + y) / 2];
    }
    async function dimensions() {
        return c.ev(`(() => {
            const board = document.querySelector(${JSON.stringify(board)});
            let scroll = board;
            while (scroll && !['auto','scroll'].includes(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement;
            const box = board.getBoundingClientRect(), viewport = scroll.getBoundingClientRect();
            const controls = ['Miss', 'Undo', 'End Turn'].map(label => document.querySelector('[aria-label="' + label + '"]').getBoundingClientRect().bottom);
            return { board: box.width, boardTop: box.top, viewport: viewport.height,
                controlsScroll: Math.max(0, Math.ceil(Math.max(...controls) - viewport.bottom)),
                maxScroll: scroll.scrollHeight - scroll.clientHeight };
        })()`);
    }
    const themes = ['neonArena', 'clubhousePaper', 'precisionLab', 'tournamentBroadcast'];
    results.layouts = [];
    for (const [width, height] of [[320, 568], [375, 667], [393, 852], [440, 956]]) {
        await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
        for (const theme of themes) {
            await prepare(170, theme);
            await advice('Checkout: T20 → T20 → BULL');
            assert.equal(await count(overlay), 0);
            await useDartboard();
            await c.settled();
            const before = await dimensions();
            assert.equal(await checked(), 'false');
            const wire = svgPart('dartboard-wire-layer');
            const readWire = () => c.ev(`document.querySelector(${JSON.stringify(wire)})?.firstElementChild?.getAttribute('d')`);
            const wireBefore = await readWire();
            await changed();
            await part('recommended-treble-20');
            assert.equal(await readWire(), wireBefore);
            const after = await dimensions();
            assert.equal(after.board, before.board, 'toggle does not resize board');
            assert.equal(after.boardTop, before.boardTop, 'toggle does not move board');
            const layerStyle = await c.ev(`getComputedStyle(document.querySelector(${JSON.stringify(overlay)})).pointerEvents`);
            assert.equal(layerStyle, 'none');
            const direct = await photo(`${width}x${height}-${theme}-direct`);

            await c.clickLabel('Miss');
            await advice('Setup: Aim T20 → leave 110');
            assert.equal(await c.ev('document.querySelector("[data-testid=x01-remaining]").textContent'), '170');
            assert.equal((await dimensions()).board, before.board, 'advice category does not resize board');
            await c.clickLabel('Undo');
            await advice('Checkout: T20 → T20 → BULL');
            await c.tap(await point(0, -0.46));
            await c.savedWhen(s => s.currentLegState?.turnDarts.length === 1, 'direct records one dart through highlight');
            await part('dartboard-marker-1');
            await advice('Checkout: T20 → BULL');
            const marker = await photo(`${width}x${height}-${theme}-marker`);
            await useMode('Precision');
            await c.settled();
            const p = await point(0, -0.46);
            await c.down(p);
            await c.box('[data-testid="dartboard-precision-preview"]');
            await c.wait(async () => (await count(overlay)) === 2, 'same highlight in the magnifier');
            const lens = await rectOf('[data-testid="dartboard-magnifier"]');
            for (const [x, y] of [[0.2, 0.2], [-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0, -0.46]]) {
                const [px, py] = await point(x, y);
                await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, buttons: 1, button: 'left' });
                const moved = await rectOf('[data-testid="dartboard-magnifier"]');
                assert.deepEqual([moved.x, moved.y], [lens.x, lens.y]);
            }
            const precision = await photo(`${width}x${height}-${theme}-precision`);
            await c.settled();
            await c.up(p);
            await advice('Checkout: BULL');
            await part('recommended-inner-bull');
            await useMode('Assisted');
            await c.settled();
            await c.tap(await point(0, 0));
            await c.box('[data-testid="dartboard-assisted-panel"]');
            const assisted = await photo(`${width}x${height}-${theme}-assisted`);
            await c.clickLabel('50, 50 points');
            await c.box('[aria-label="Confirm Checkout"]');
            assert.equal(await count(overlay), 0);
            assert.equal(await recommendation(), undefined);
            await c.savedWhen(s => s.currentLegState?.turnStatus === 'CHECKOUT', 'pending checkout persisted');
            results.layouts.push({ width, height, theme, before, after, direct, marker, precision, assisted });
        }
    }

    for (const [score, shape] of [[25, 'inner-single-5'], [40, 'double-20']]) {
        await prepare(score, 'neonArena');
        await useDartboard();
        await changed();
        await part(`recommended-${shape}`);
        if (score === 25) await part('recommended-outer-single-5');
    }
    const parity = [];
    for (const manual of [false, true]) {
        for (const activated of [false, true]) {
            await prepare(110, 'neonArena', manual);
            await useDartboard();
            await c.settled();
            if (activated) await changed();
            await c.tap(await point(0, -0.46));
            await advice('Checkout: BULL');
            await c.tap(await point(0, 0));
            if (manual) await c.clickLabel('Confirm Checkout');
            await c.hasText('Match Summary');
            const saved = await c.savedWhen(s => !s.currentMatch, 'saved match');
            const result = saved.matches[0];
            const visit = result.legs[0].visits[0];
            parity.push({
                darts: visit.scores, segments: visit.segments, multipliers: visit.multipliers, credited: visit.totalScore,
                winner: result.legs[0].winnerPlayerId, wins: result.legWinsByPlayer,
                metrics: expectCounts(await bodyLines(c), prefixes),
            });
        }
    }
    for (const result of parity.slice(1)) assert.deepEqual(result, parity[0]);
    assert.deepEqual(parity[0].darts, [60, 50]);
    results.parity = parity;
    console.log(`Recommendation audit: ${results.layouts.length} viewport/theme combinations and saved gameplay parity passed.`);
}

async function main() {
    const [, , portFile, output, mode = 'gameplay'] = process.argv;
    if (!portFile || !output || !['gameplay', 'fixtures', 'recommendations', 'practice'].includes(mode)) {
        throw Error('Pass a fresh Chrome CDP port file, report path and gameplay, fixtures, recommendations or practice.');
    }
    const results = { mode, matches: [], aggregate: [] };
    const c = await chrome(portFile);
    try {
        await fs.writeFile(output, JSON.stringify(results, null, 2), { flag: 'wx' });
    } catch (error) {
        c.close();
        throw error;
    }
    try {
        if (mode === 'gameplay') await gameplay(c, results, output);
        else if (mode === 'fixtures') await fixtures(c, results);
        else if (mode === 'recommendations') await recommendations(c, results, output);
        else await require('./practice-browser-audit.cjs')(c, results, output);
        assert.deepEqual(c.errors, []);
    } catch (error) {
        results.failure = { error: String(error.stack ?? error), body: await c.body(), saved: await c.saved() };
        throw error;
    } finally {
        results.browserErrors = c.errors;
        await fs.writeFile(output, JSON.stringify(results, null, 2));
        c.close();
    }
}

let completed = false;
process.once('beforeExit', () => {
    if (completed) return;
    console.error('The browser connection ended before the audit completed.');
    process.exitCode = 1;
});
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { completed = true; });
