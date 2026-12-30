const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const board = '[data-testid="dartboard-target"]';
const target = '[data-testid="practice-target"]';
const names = ['Clock Audit Avery', 'Clock Audit Bianca', 'Clock Audit Cameron', 'Clock Audit Daniela'];
const themes = ['Neon Arena', 'Clubhouse Paper', 'Precision Lab', 'Tournament Broadcast'];
const themeIds = ['neonArena', 'clubhousePaper', 'precisionLab', 'tournamentBroadcast'];
const order = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const modes = ['Direct', 'Precision', 'Assisted'];
const rings = ['Single', 'Double', 'Treble'];
const shot = (segment, multiplier = 1) => ({ kind: 'number', segment, multiplier });
const bull = multiplier => ({ kind: 'bull', multiplier });
const miss = { kind: 'miss' };
const hitsTarget = row => row.outcome ? row.outcome === 'hit' : row.landing.kind === 'number' && row.landing.segment === row.target;
const pct = (a, b) => b ? (100 * a / b).toFixed(1) + '%' : '—';
const label = value => '[aria-label=' + JSON.stringify(value) + ']';
const svgPart = name => '[data-testid="' + name + '"],[testid="' + name + '"]';

function stats(attempts, playerId) {
    const rows = attempts.filter(row => row.playerId === playerId);
    const hits = rows.filter(hitsTarget);
    const quick = rows.filter(row => row.outcome);
    const exact = rows.filter(row => row.landing);
    const explicitMisses = exact.filter(row => row.landing.kind === 'miss').length;
    const byTarget = Array.from({ length: 20 }, (_, index) => {
        const target = index + 1;
        return { target, darts: rows.filter(row => row.target === target).length, hits: hits.filter(row => row.target === target).length };
    }).filter(row => row.darts);
    return {
        recorded: rows.length, targets: hits.length, accuracy: pct(hits.length, rows.length),
        detailed: exact.length, detailedAccuracy: pct(exact.filter(hitsTarget).length, exact.length),
        detailedCoverage: pct(exact.length, rows.length), explicitMisses,
        offTarget: exact.length - exact.filter(hitsTarget).length - explicitMisses,
        quickHits: quick.filter(hitsTarget).length, quickMissed: quick.filter(row => !hitsTarget(row)).length,
        dartsPerTarget: hits.length ? (byTarget.filter(row => row.hits).reduce((total, row) => total + row.darts, 0) / hits.length).toFixed(2) : '—',
        byTarget,
    };
}

function turn(model) {
    const slot = model.rows.length % 3;
    const playerId = model.ids[Math.floor(model.rows.length / 3) % model.ids.length];
    return { playerId, slot, target: stats(model.rows, playerId).targets + 1 };
}

function compareLedger(session, model) {
    assert.equal(session.id, model.id);
    assert.deepEqual(session.playerIds, model.ids);
    assert.equal(session.nextOrdinal, model.nextOrdinal);
    assert.deepEqual(session.attempts, model.rows.map(row => {
        const intendedTarget = { kind: 'any-ring', segment: row.target };
        const input = row.outcome ? { kind: 'reported-outcome', outcome: row.outcome, intendedTarget }
            : { kind: 'dart', source: row.source, landing: row.landing, intendedTarget };
        return { ordinal: row.ordinal, playerId: row.playerId, input };
    }));
    return model.ids.map(playerId => stats(model.rows, playerId));
}

module.exports = async function practice(c, results, output) {
    const read = selector => c.ev('document.querySelector(' + JSON.stringify(selector) + ')?.textContent');
    const count = selector => c.ev('document.querySelectorAll(' + JSON.stringify(selector) + ').length');
    const waitCount = (selector, expected) => c.wait(async () => (await count(selector)) === expected, selector + ' count ' + expected);
    const tutorial = '[data-testid="practice-tutorial"]';
    const targetCell = number => '[data-testid="practice-target-cell-' + number + '"]';
    const performance = '[data-testid^="practice-performance-"]';
    const saved = predicate => c.savedWhen(state => predicate(state.practice), 'practice snapshot');
    const home = async () => { await c.send('Page.reload'); await c.box(label('Practice Arena')); };
    const arena = () => c.clickLabel('Practice Arena');
    const turnShown = expected => c.wait(async () => (await read(target)) === 'Target ' + expected.target, 'current target ' + expected.target);
    const screenshot = async name => {
        const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
        const file = path.basename(output, '.json') + '-' + name + '.png';
        await fs.writeFile(path.join(path.dirname(output), file), Buffer.from(data, 'base64'), { flag: 'wx' });
        return file;
    };
    const scrollStart = selector => c.ev('document.querySelector(' + JSON.stringify(selector) + ')?.scrollIntoView({block:"start"})');
    const settleTutorial = () => c.wait(() => c.ev(
        '[...document.querySelectorAll("[data-testid=tutorial-slide-motion],[data-testid=tutorial-demo-motion]")]'
        + '.every(e=>{const style=getComputedStyle(e);return style.opacity==="1" && ["none","matrix(1, 0, 0, 1, 0, 0)"].includes(style.transform)})'
    ), 'tutorial motion settled');
    const tutorialLayout = () => c.ev(`(() => {
        const deck = document.querySelector('[data-testid=practice-tutorial]');
        const body = deck.querySelector('[data-testid=tutorial-scroll]');
        const content = body.querySelector('[data-testid=tutorial-slide-motion]');
        const bounds = deck.getBoundingClientRect();
        const controls = [...deck.querySelectorAll('button,[role=button]')].map(node => node.getBoundingClientRect());
        return { top: bounds.top, height: bounds.height, bottom: bounds.bottom, viewport: innerHeight,
            overflow: Math.max(0, body.scrollHeight - body.clientHeight), scrollStyle: getComputedStyle(body).overflowY,
            clipped: content.getBoundingClientRect().bottom > body.getBoundingClientRect().bottom + 1,
            shortestControl: Math.min(...controls.map(rect => rect.height)) };
    })()`);
    async function checkTutorialFit(expected) {
        await settleTutorial();
        const layout = await tutorialLayout();
        assert.ok(layout.top >= 0 && layout.bottom <= layout.viewport, JSON.stringify(layout));
        assert.equal(layout.overflow, 0, 'Tutorial body should fit at standard sizing');
        assert.equal(layout.clipped, false);
        assert.ok(layout.shortestControl >= 44);
        if (expected) assert.deepEqual([layout.top, layout.height, layout.bottom], [expected.top, expected.height, expected.bottom]);
        return layout;
    }
    const enlargeText = selector => c.ev('for (const n of document.querySelectorAll('
        + JSON.stringify(selector + ' div,' + selector + ' span') + ')) {'
        + 'if ([...n.childNodes].some(child=>child.nodeType===Node.TEXT_NODE&&child.textContent.trim())) n.style.setProperty("font-size",parseFloat(getComputedStyle(n).fontSize)*1.45+"px","important");}');
    const sessionMenu = () => c.clickLabel('Session controls');
    const pause = async () => {
        await sessionMenu();
        await c.clickLabel('Pause practice');
        await saved(p => p?.current?.status === 'paused');
    };
    const resume = async () => { await c.clickLabel('Resume Standard practice'); await c.box(target); };
    const chooseMode = async mode => {
        const trigger = '[aria-label^="Dartboard mode, "]';
        const available = await c.ev('document.querySelector(' + JSON.stringify(trigger) + ')?.getAttribute("aria-label")');
        if (available === 'Dartboard mode, ' + mode) return;
        await c.click(trigger);
        await c.clickLabel(mode);
        await c.box(label('Dartboard mode, ' + mode));
    };
    async function keyStroke(key, code = key, windowsVirtualKeyCode = 13) {
        const text = key === 'Enter' ? '\r' : undefined;
        await c.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode, text, unmodifiedText: text });
        await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    }
    function focus(name) {
        return c.ev('document.querySelector(' + JSON.stringify(label(name)) + ')?.focus()');
    }
    async function start(size, firstInput) {
        const previous = (await c.saved())?.practice?.current?.id;
        await c.clickLabel('Play');
        for (const name of names.slice(0, size)) await c.clickLabel(name);
        if (firstInput) await c.choose(firstInput);
        await c.clickLabel('Start practice');
        const session = (await saved(p => p?.current?.playerIds.length === size && p.current.id !== previous)).practice.current;
        await turnShown({ target: 1 });
        return { id: session.id, ids: session.playerIds, rows: [], nextOrdinal: 1 };
    }
    async function point(landing, sampleRadius) {
        const rect = await c.box(board);
        const angle = landing.kind === 'bull' ? 0 : order.indexOf(landing.segment) * Math.PI / 10;
        const radius = sampleRadius ?? (landing.kind === 'bull' ? (landing.multiplier === 2 ? 0 : 0.049)
            : landing.multiplier === 1 ? 0.31 : landing.multiplier === 2 ? 0.736 : 0.46);
        return [rect.x + rect.width * (1 + Math.sin(angle) * radius) / 2, rect.y + rect.height * (1 - Math.cos(angle) * radius) / 2];
    }
    async function enter(value, method, keyboard = false) {
        if (method === 'Quick') {
            await c.choose('Quick');
            await c.clickLabel(value === 'hit' ? 'Hit target' : 'Missed target');
            return;
        }
        if (method === 'Grid') {
            await c.choose('Grid');
            if (value.kind === 'miss') return c.clickLabel('Miss');
            if (value.kind === 'bull') return c.clickLabel(value.multiplier === 1 ? 'Outer bull, 25' : 'Inner bull, 50');
            const multiplier = rings[value.multiplier - 1];
            await c.choose(multiplier);
            const button = 'Record ' + multiplier.toLowerCase() + ' ' + value.segment;
            if (keyboard) { await focus(button); await keyStroke('Enter'); }
            else await c.clickLabel(button);
            return;
        }
        await c.choose('Dartboard');
        await chooseMode(method);
        if (value.kind === 'miss') return c.clickLabel('Miss');
        const landing = await point(value, method === 'Assisted' && value.kind === 'number' ? 0.32 : undefined);
        if (method === 'Precision') {
            await c.down(landing);
            await c.box('[data-testid="dartboard-precision-preview"]');
            await c.up(landing);
            return;
        }
        await c.tap(landing);
        if (method === 'Assisted') {
            const choice = value.kind === 'bull' ? (value.multiplier === 1 ? '25' : '50') : rings[value.multiplier - 1];
            await c.click('[data-testid="dartboard-assisted-panel"] [aria-label^="' + choice + ',"]');
        }
    }
    async function play(model, value, method, keyboard = false) {
        const before = turn(model);
        await turnShown(before);
        assert.ok((await read('[data-testid="practice-turn"]')).endsWith('Dart ' + (before.slot + 1) + '/3'));
        await enter(value, method, keyboard);
        model.rows.push({ ...before, ordinal: model.nextOrdinal++, ...(method === 'Quick' ? { outcome: value }
            : { landing: value, source: method === 'Grid' || value.kind === 'miss' ? 'keypad' : 'dartboard' }) });
        const won = stats(model.rows, before.playerId).targets === 20;
        const { practice } = await saved(p => won ? p?.reviewSessionId === model.id : p?.current?.id === model.id && p.current.attempts.length === model.rows.length);
        const session = won ? practice.history.find(row => row.id === model.id) : practice.current;
        compareLedger(session, model);
        if (!won) {
            if (method === 'Grid' && value.kind === 'number') await c.box(label('Record single ' + value.segment));
            if (method !== 'Quick' && value.kind !== 'miss' && before.slot < 2) {
                const marker = svgPart('dartboard-marker-' + (before.slot + 1));
                if (method === 'Direct' || method === 'Precision') await c.wait(() => count(marker), 'accepted point has a marker');
                else assert.equal(await count(marker), 0);
            }
            const next = turn(model);
            await turnShown(next);
            const nextStats = stats(model.rows, next.playerId);
            await c.wait(async () => (await read('[data-testid="practice-live-stats"]')) === nextStats.recorded + ' attempts · ' + nextStats.accuracy + ' accuracy', 'live accuracy');
        }
        return won;
    }
    async function undo(model) {
        await c.clickLabel('Undo');
        model.rows.pop();
        const state = await saved(p => p?.current?.id === model.id && p.current.attempts.length === model.rows.length);
        compareLedger(state.practice.current, model);
        await turnShown(turn(model));
    }
    async function abandon(model) {
        await sessionMenu();
        await c.clickLabel('Abandon practice');
        await c.clickLabel('Abandon and keep in history');
        const { practice } = await saved(p => p?.history.some(row => row.id === model.id && row.status === 'abandoned'));
        const session = practice.history.find(row => row.id === model.id);
        compareLedger(session, model);
        assert.equal(session.winnerPlayerId, undefined);
        return session;
    }
    async function verifyResult(model, session, deep = true, screenshotName) {
        const totals = compareLedger(session, model);
        await c.hasText('Final standings');
        await c.hasText(session.status === 'completed' ? 'Completed session' : 'Abandoned session');
        await waitCount('[data-testid^="practice-performance-"]', 0);
        if (screenshotName) await screenshot(screenshotName + '-overview');
        for (const [i, id] of model.ids.entries()) {
            const expected = totals[i];
            const name = names[i];
            const body = await c.ev('[...document.querySelectorAll("[data-testid=practice-result-player]")].find(e=>e.innerText.startsWith('+JSON.stringify(name)+'))?.innerText');
            assert.ok(body, name + ' is present in final standings');
            for (const token of [expected.targets + '/20', String(expected.recorded), expected.accuracy]) assert.ok(body.split('\n').includes(token), token + ' for ' + name);
        }
        if (deep) {
            await c.clickLabel('Performance details');
            if (screenshotName) await screenshot(screenshotName + '-expanded-top');
            for (const [i, id] of model.ids.entries()) {
                if (model.ids.length > 1) await c.clickLabel('Details for ' + names[i]);
                const expected = totals[i];
                const panel = '[data-testid="practice-performance-' + id + '"]';
                await c.box(panel);
                const summaryCopy = await c.ev('document.querySelector(' + JSON.stringify(panel) + ').innerText');
                assert.ok(summaryCopy.includes(expected.accuracy));
                assert.ok(summaryCopy.includes('Darts per completed target') && summaryCopy.includes(expected.dartsPerTarget));
                assert.ok(summaryCopy.includes(expected.detailed + '/' + expected.recorded + ' recorded · ' + expected.detailedCoverage));
                assert.equal(await count(panel + ' [data-testid^="practice-target-cell-"]'), 20);
                const arc = await c.ev('document.querySelector("[data-testid=practice-accuracy-arc],[testid=practice-accuracy-arc]")?.getAttribute("stroke-dashoffset")');
                if (expected.targets > 0) {
                    assert.ok(arc !== undefined && arc !== null);
                    assert.ok(Math.abs(Number(arc) - 2 * Math.PI * 38 * (1 - expected.targets / expected.recorded)) < 0.001);
                } else assert.equal(arc, undefined);
                for (const value of expected.byTarget) {
                    const cell = targetCell(value.target);
                    const aria = await c.ev('document.querySelector(' + JSON.stringify(cell) + ')?.getAttribute("aria-label")');
                    assert.ok(aria.includes(pct(value.hits, value.darts)), 'accessible target ' + value.target);
                    assert.ok(aria.includes(value.hits + (value.hits === 1 ? ' hit from ' : ' hits from ') + value.darts));
                    const bar = await c.ev(`(() => {
                        const track = document.querySelector(${JSON.stringify(cell + ' [data-testid=target-accuracy-track]')});
                        return track ? track.querySelector('[data-testid=target-accuracy-fill]').getBoundingClientRect().width / track.getBoundingClientRect().width : null;
                    })()`);
                    assert.ok(bar !== null && Math.abs(bar - value.hits / value.darts) < 0.002, 'bar for target ' + value.target);
                }
                if (expected.byTarget.length < 20) {
                    const unattempted = Array.from({ length: 20 }, (_, n) => n + 1).find(n => !expected.byTarget.some(row => row.target === n));
                    assert.equal(await count(targetCell(unattempted) + ' [data-testid=target-accuracy-unavailable]'), 1);
                    assert.equal(await count(targetCell(unattempted) + ' [data-testid=target-accuracy-fill]'), 0);
                    await c.click(targetCell(unattempted));
                    await c.hasText('Target ' + unattempted + ' · Unattempted');
                }
                const selected = expected.byTarget.find(value => value.hits === 0) ?? expected.byTarget[0];
                if (selected) {
                    const cell = targetCell(selected.target);
                    await c.ev('document.querySelector(' + JSON.stringify(cell) + ').focus()');
                    await keyStroke('Enter');
                    await c.hasText('Target ' + selected.target + ' · ' + selected.hits + (selected.hits === 1 ? ' hit from ' : ' hits from ') + selected.darts);
                }
                if (expected.quickHits + expected.quickMissed) await c.clickLabel('Quick outcomes');
                await c.clickLabel('Landing distribution');
                const body = await c.ev('document.querySelector(' + JSON.stringify(panel) + ').innerText');
                for (const token of [
                    'Detailed-entry target-hit accuracy · ' + expected.detailedAccuracy,
                ]) assert.ok(body.includes(token), token + ' for ' + names[i]);
                if (expected.quickHits + expected.quickMissed) {
                    assert.ok(body.includes('Quick · ' + expected.quickHits + ' reported hits · ' + expected.quickMissed + ' missed targets'));
                }
                if (expected.detailed) {
                    assert.ok(body.includes('Off-target landings · ' + expected.offTarget));
                    assert.ok(body.includes('Explicit board misses\n' + expected.explicitMisses));
                    await c.clickLabel('Exact landings');
                    await c.box('[data-testid="practice-exact-landings"]');
                } else assert.ok(body.includes('Exact landing analytics are unavailable.'));
            }
            if (screenshotName) {
                await c.ev('document.querySelector(' + JSON.stringify(performance) + ').scrollIntoView({block:"start"})');
                await screenshot(screenshotName + '-details');
                await scrollStart('[data-testid="practice-landing-distribution"]');
                await screenshot(screenshotName + '-landings');
            }
        }
        return totals;
    }

    await c.clickLabel('Players');
    for (const name of names) {
        await c.clickText('Add player');
        await c.click('input');
        await c.send('Input.insertText', { text: name });
        await c.clickText('Save');
        await c.savedWhen(state => state.players.some(player => player.name === name), 'synthetic player ' + name);
    }
    await home();
    await arena();
    await screenshot('arena');
    const beforeTutorial = await c.saved();
    await c.send('Emulation.setEmulatedMedia',{ features:[{ name:'prefers-reduced-motion', value:'reduce' }] });
    await c.clickLabel('How to play');
    await c.hasText('Step 1 of 4');
    await screenshot('tutorial');
    await c.clickLabel('Advance demo target'); await c.hasText('Target 2 · 1/20 complete');
    await focus('Close tutorial'); await keyStroke('ArrowRight', 'ArrowRight', 39);
    await c.hasText('Step 2 of 4');
    assert.equal(await c.ev('getComputedStyle(document.querySelector("[data-testid=tutorial-slide-motion]")).transform'), 'none');
    for (const [ring, notation] of [['Single 6','S6'],['Double 6','D6'],['Treble 6','T6']]) {
        await c.clickLabel(ring);
        await c.hasText(notation + ' advances Target 6 to 7.');
        assert.equal(await c.ev('getComputedStyle(document.querySelector("[data-testid=tutorial-demo-motion]")).transform'), 'none');
        if (notation === 'D6') await screenshot('tutorial-scoring-ring');
    }
    await c.click(tutorial + ' ' + label('Next')); await c.hasText('Step 3 of 4');
    for (let dart = 0; dart < 3; dart++) await c.clickLabel('Throw a dart');
    await c.hasText('Leo · Dart 1 of 3');
    await screenshot('tutorial-player-rotation');
    await c.click(tutorial + ' ' + label('Back')); await c.hasText('Step 2 of 4');
    const rect = await c.box('[data-testid="tutorial-swipe-area"]');
    const swipeX = rect.left + rect.width * 0.73, swipeY = rect.top + 14;
    await c.send('Emulation.setTouchEmulationEnabled',{enabled:true});
    await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:swipeX,y:swipeY,id:1}]});
    for (const delta of [24, 48, 84]) {
        await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:swipeX-delta,y:swipeY,id:1}]});
    }
    await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await c.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await c.hasText('Step 3 of 4');
    await c.click(tutorial + ' ' + label('Next')); await c.hasText('Step 4 of 4');
    await c.clickLabel('Hit the final target'); await c.hasText('Winner · All targets complete');
    await screenshot('tutorial-winning-dart');
    await c.click(tutorial + ' ' + label('Done'));
    await c.wait(() => c.ev('document.activeElement?.getAttribute("aria-label") === "How to play"'), 'Done returns focus');
    await c.send('Emulation.setEmulatedMedia',{ features:[{ name:'prefers-reduced-motion', value:'no-preference' }] });
    await c.clickLabel('How to play'); await c.hasText('Step 1 of 4');
    await c.click(tutorial + ' ' + label('Next'));
    assert.notEqual(await c.ev('getComputedStyle(document.querySelector("[data-testid=tutorial-slide-motion]")).transform'), 'none');
    await keyStroke('Escape', 'Escape', 27);
    await c.wait(() => c.ev('document.activeElement?.getAttribute("aria-label") === "How to play"'), 'tutorial returns focus');
    await c.clickLabel('How to play'); await c.hasText('Step 1 of 4'); await c.clickLabel('Close tutorial');
    assert.deepEqual(await c.saved(), beforeTutorial, 'tutorial demonstrations leave the saved players, practice and X01 fields untouched');

    await c.clickLabel('Practice Preferences');
    await c.choose('Dartboard'); await c.choose('Precision'); await c.choose('Highlight off');
    const prefKey = 'darts-tracker-practice-preferences-v1';
    const prefs = () => c.ev('JSON.parse(localStorage.getItem(' + JSON.stringify(prefKey) + '))?.state');
    const expected = { input: 'dartboard', dartboardMode: 'precision', highlight: false };
    assert.deepEqual(await prefs(), expected);
    await screenshot('preferences');
    await home(); await arena();
    const preferenceSession = await start(1);
    await c.box(label('Dartboard mode, Precision'));
    assert.equal(await count(svgPart('dartboard-recommendation')), 0);
    await c.choose('Grid');
    assert.deepEqual(await prefs(), expected);
    await abandon(preferenceSession);
    await c.clickLabel('Practice Preferences');
    await c.clickLabel('Restore defaults');
    assert.deepEqual(await prefs(), { input: 'grid', dartboardMode: 'direct', highlight: true });
    await home(); await arena();

    results.sessions = [];
    for (const [size, scenario, first] of [[1,'Quick-only','Quick'],[2,'Grid-only','Grid'],[3,'Dartboard-only','Dartboard'],[4,'Mixed','Grid']]) {
        console.log('PRACTICE ' + scenario);
        const model = await start(size, first);
        if (size === 1) { await play(model,'target-missed','Quick'); await play(model,'target-missed','Quick'); }
        if (size === 2) {
            // First three entries exercise both bulls, keyboard activation and rotation.
            await play(model,bull(1),'Grid');
            await play(model,bull(2),'Grid');
            await play(model,shot(1,3),'Grid',true);
            await undo(model);
            await play(model,shot(1,2),'Grid');
        }
        if (size === 3) {
            await chooseMode('Precision');
            const stale = await point(shot(1));
            await c.down(stale);
            await c.box('[data-testid="dartboard-magnifier"]');
            assert.equal(await count(svgPart('recommendation-outline')),8);
            await focus('Grid');
            await keyStroke('Enter');
            await c.box(label('Record single 1'));
            await c.up(stale); await c.up(stale);
            assert.equal((await c.saved()).practice.current.attempts.length,0);
            await c.choose('Dartboard');
            await chooseMode('Assisted');
            await c.tap(await point(shot(1)));
            await c.box('[data-testid="dartboard-assisted-panel"]');
            await c.ev('void (window.auditStaleChoice = document.querySelector("[data-testid=dartboard-assisted-panel] [aria-label^=Single]"))');
            // Simulate an input change behind the modal and release its old choice.
            // Normal users dismiss the chooser first because it traps focus.
            await c.ev('document.querySelector("[role=radio][aria-label=Quick]").click()');
            await c.box(label('Hit target'));
            await waitCount('[data-testid="dartboard-assisted-panel"]', 0);
            await c.ev('window.auditStaleChoice?.click()');
            assert.equal((await c.saved()).practice.current.attempts.length,0);
        }
        if (size === 4) {
            await play(model,'hit','Quick');
            await play(model,shot(2,2),'Grid');
            await play(model,shot(3,3),'Precision');
            const cards = await c.ev('[...document.querySelectorAll("[data-testid^=practice-standing-]")].map(e=>e.innerText)');
            assert.ok(cards[0].includes('Leader') && !cards[0].includes('Active') && cards[1].includes('Active'));
            await undo(model);
            await play(model,shot(3),'Assisted');
            await pause(); await home(); await arena(); await resume();
            assert.equal(await count(svgPart('dartboard-marker-1')),0);
        }
        let won = false;
        while (!won) {
            const next = turn(model);
            const willHit = next.playerId === model.ids[0] || next.slot !== 0;
            const method = size === 1 ? 'Quick' : size === 2 ? 'Grid'
                : size === 3 ? modes[model.nextOrdinal % modes.length] : ['Grid','Quick','Direct','Assisted','Precision'][model.nextOrdinal % 5];
            const value = method === 'Quick' ? (willHit ? 'hit' : 'target-missed')
                : willHit ? shot(next.target, 1 + (next.target % 3)) : miss;
            won = await play(model, value, method);
        }
        if (size === 1) {
            await home(); await arena(); await c.clickLabel('Review practice result');
            await c.clickLabel('Undo winning dart');
            model.rows.pop();
            await play(model,'hit','Quick');
        }
        const { practice } = await saved(p => p?.reviewSessionId === model.id);
        const session = practice.history.find(row => row.id === model.id);
        assert.equal(session.winnerPlayerId, model.ids[0]);
        const totals = await verifyResult(model,session,true,size === 4 ? 'mixed-finish' : undefined);
        results.sessions.push({ scenario, players:size, attempts:model.rows.length, totals });
        await c.clickLabel('Done');
        await saved(p => !p?.reviewSessionId && p.history.filter(row => row.id === model.id).length === 1);
        await c.box(label('Play'));
    }
    const weighted = await start(1);
    for (const outcome of ['hit','target-missed','hit','target-missed','hit']) await play(weighted,outcome,'Quick');
    await play(weighted,miss,'Grid');
    for (const m of [1,2,3,1]) await play(weighted,shot(turn(weighted).target,m),'Grid');
    const readOnly = await abandon(weighted);
    await c.clickLabel('Practice History');
    await c.hasText('Abandoned Standard practice');
    await c.clickLabel('View practice details');
    assert.equal(await count(label('Undo winning dart')),0);
    results.weighted = (await verifyResult(weighted,readOnly,true,'weighted-abandoned'))[0];
    assert.deepEqual([results.weighted.accuracy,results.weighted.detailedAccuracy,results.weighted.detailedCoverage],['70.0%','80.0%','50.0%']);
    assert.equal((await c.saved()).matches.length,0);
    await home(); await arena();

    const simultaneous = await start(4);
    await pause();
    await c.clickLabel('Play'); await c.clickLabel(names[0]); await c.choose('Classic'); await c.clickLabel('Maximum 25');
    await screenshot('classic-setup');
    await c.clickLabel('Start practice');
    await c.hasText('Current target');
    await c.clickLabel('Hit');
    await c.savedWhen(state => state.aroundTheClockStatesByPlayer[simultaneous.ids[0]]?.currentTarget === 2, 'Classic progress');
    await home(); await arena();
    await c.box(label('Resume Classic practice')); await c.box(label('Resume Standard practice'));
    await screenshot('two-resume-paths');

    results.layouts = [];
    for (const [width, height] of [[320,568],[375,667],[393,852],[440,956]]) {
        await c.send('Emulation.setDeviceMetricsOverride',{ width,height,deviceScaleFactor:2,mobile:true });
        for (const [index, theme] of themes.entries()) {
            await c.back(); await c.clickLabel('Settings'); await c.clickLabel(theme);
            await c.wait(() => c.ev("JSON.parse(localStorage.getItem('darts-tracker-theme-v1'))?.state.themeId === " + JSON.stringify(themeIds[index])), 'theme applied');
            await c.back();
            const prefix = width+'x'+height+'-'+themeIds[index];
            await arena();
            await c.clickLabel('How to play');
            const before = await checkTutorialFit();
            const tutorialSlides = [];
            for (const [index, action] of ['Advance demo target', 'Double 6', 'Throw a dart', 'Hit the final target'].entries()) {
                await checkTutorialFit(before);
                await c.clickLabel(action);
                if (index === 2) { await c.clickLabel(action); await c.clickLabel(action); }
                await checkTutorialFit(before);
                tutorialSlides.push(await screenshot(prefix + '-tutorial-' + (index + 1)));
                if (index < 3) await c.click(tutorial + ' ' + label('Next'));
            }
            let enlargedTutorial;
            let enlargedTutorialOverflow;
            if (width === 320 || width === 393) {
                await c.click(tutorial + ' ' + label('Back'));
                await c.click(tutorial + ' ' + label('Back'));
                await settleTutorial();
                await enlargeText(tutorial);
                await c.box(tutorial + ' ' + label('Next'));
                await c.settled();
                const enlargedLayout = await tutorialLayout();
                assert.ok(enlargedLayout.top >= 0 && enlargedLayout.bottom <= enlargedLayout.viewport && enlargedLayout.shortestControl >= 44);
                if (enlargedLayout.overflow) assert.ok(['auto', 'scroll'].includes(enlargedLayout.scrollStyle));
                enlargedTutorialOverflow = enlargedLayout.overflow;
                enlargedTutorial = await screenshot(prefix+'-enlarged-tutorial');
            }
            const tutorialWidth = await c.ev('document.querySelector("[data-testid=practice-tutorial]").getBoundingClientRect().width');
            assert.ok(tutorialWidth < width);
            await c.clickLabel('Close tutorial');

            await c.clickLabel('Practice History');
            await c.clickLabel('View practice details');
            await c.hasText('70.0%');
            await c.clickLabel('Performance details');
            await c.click(targetCell(2));
            await c.hasText('Target 2 · 1 hit from 2 attempts · 50.0%');
            await scrollStart(performance);
            await c.settled();
            const performanceImage = await screenshot(prefix+'-performance');
            const control = await c.box(targetCell(2));
            assert.ok(control.height >= 44 && control.width >= 44);
            const contrast = await c.ev(`(() => {
                const track = document.querySelector(${JSON.stringify(targetCell(2) + ' [data-testid=target-accuracy-track]')});
                const luminance = node => getComputedStyle(node).backgroundColor.match(/[0-9]+/g).slice(0, 3)
                    .map(raw => Number(raw) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
                    .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index], 0);
                const tones = [luminance(track), luminance(track.firstElementChild)].sort((a, b) => b - a);
                return (tones[0] + 0.05) / (tones[1] + 0.05);
            })()`);
            assert.ok(contrast >= 3, 'Accuracy fill contrast in ' + theme);
            let enlargedPerformance;
            if (width === 320 || width === 393) {
                await enlargeText(performance);
                await scrollStart(performance);
                await c.settled();
                enlargedPerformance = await screenshot(prefix+'-enlarged-performance');
            }
            await c.back(); await c.box(label('View practice details')); await c.settled();
            await c.back(); await c.box(label('Resume Standard practice'));
            await resume(); await c.settled();
            const dimensions = () => c.ev('(() => {const screen=document.querySelector("[data-testid=practice-live]");'
                +'const r=screen.getBoundingClientRect();const board=document.querySelector("[data-testid=dartboard-target]")?.getBoundingClientRect();'
                +'const controls=[...screen.querySelectorAll("[aria-label=Miss],[aria-label=Undo],[aria-label=\\"Record single 20\\"]")].map(e=>e.getBoundingClientRect());'
                +'return {dpr:devicePixelRatio,width:innerWidth,height:innerHeight,available:r.height,diameter:board?.width??null,'
                +'boardScroll:board?Math.max(0,Math.ceil(board.bottom-r.bottom)):null,controlsScroll:Math.max(0,Math.ceil(Math.max(...controls.map(r=>r.bottom))-r.bottom)),'
                +'minControlHeight:Math.min(...controls.map(r=>r.height)),overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)}})()');
            const grid = await dimensions();
            assert.deepEqual([grid.width,grid.height,grid.dpr,grid.overflow],[width,height,2,0]);
            assert.ok(grid.minControlHeight >= 44);
            const gridImage = await screenshot(prefix+'-grid');
            await c.choose('Dartboard'); await c.settled();
            const direct = await dimensions();
            assert.ok(direct.diameter >= 260);
            const boardImage = await screenshot(prefix+'-dartboard');
            await chooseMode('Precision');
            await c.ev('document.querySelector("[data-testid=dartboard-target]").scrollIntoView({block:"nearest"})');
            const [x,y] = await point(shot(1));
            await c.send('Emulation.setTouchEmulationEnabled',{enabled:true});
            await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
            await c.box('[data-testid="dartboard-magnifier"]');
            const precision = await screenshot(prefix+'-precision');
            await c.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
            await c.send('Emulation.setTouchEmulationEnabled',{enabled:false});
            await waitCount('[data-testid="dartboard-magnifier"]',0);
            assert.equal((await c.saved()).practice.current.attempts.length,0);
            await chooseMode('Assisted');
            await c.tap(await point(shot(1)));
            const options = await c.box('[data-testid="dartboard-assisted-panel"]');
            assert.ok(options.top >= 0 && options.bottom <= height + 1);
            const assisted = await screenshot(prefix+'-assisted');
            await c.clickLabel('Cancel');
            await c.choose('Quick'); await c.settled();
            const quick = await screenshot(prefix+'-quick');
            await c.choose('Grid');
            await enlargeText('[data-testid=practice-live]');
            await c.settled();
            const enlarged = await dimensions();
            assert.equal(enlarged.overflow,0);
            const large = await screenshot(prefix+'-enlarged-grid');
            await pause();
            results.layouts.push({ width,height,theme,grid,direct,enlarged,screenshots:{grid:gridImage,direct:boardImage,precision,assisted,quick,large,
                tutorial:tutorialSlides[1], tutorialSlides, performance:performanceImage, enlargedTutorial, enlargedPerformance}, enlargedTutorialOverflow, accuracyBarContrast:contrast });
        }
    }
    assert.equal((await c.saved()).practice.current.id,simultaneous.id);
    assert.equal((await c.saved()).aroundTheClockStatesByPlayer[simultaneous.ids[0]].maxTarget,25);
    // Corrupt one target only in the already-isolated profile to check partial historical coverage.
    const key = 'darts-tracker-store-v1';
    const durable = await c.ev('localStorage.getItem(' + JSON.stringify(key) + ')');
    const partial = JSON.parse(durable);
    assert.deepEqual(partial.state.players.map(player => player.name).sort(), [...names].sort());
    const attempts = partial.state.practice.history.find(session => session.id === weighted.id).attempts;
    attempts.at(-2).input.landing = { kind: 'miss' };
    attempts.at(-1).input.intendedTarget.segment = 20;
    await c.ev('localStorage.setItem(' + JSON.stringify(key) + ',' + JSON.stringify(JSON.stringify(partial)) + ')');
    await home(); await arena();
    await c.clickLabel('Practice History'); await c.clickLabel('View practice details'); await c.clickLabel('Performance details');
    await c.hasText('Target-outcome coverage · 9 of 10 known attempts.');
    await c.hasText('4/10 recorded · 40.0%');
    await c.click(targetCell(6));
    await c.hasText('Target 6 · 0 hits from 1 attempt · 0.0%');
    assert.equal(await count(targetCell(6) + ' [data-testid=target-accuracy-track]'), 1);
    assert.equal(await c.ev('document.querySelector(' + JSON.stringify(targetCell(6) + ' [data-testid=target-accuracy-fill]') + ').getBoundingClientRect().width'), 0);
    await c.click(targetCell(20));
    await c.hasText('Target 20 · No verified attempts');
    assert.equal(await count(targetCell(20) + ' [data-testid=target-accuracy-unavailable]'), 1);
    await scrollStart(performance);
    await screenshot('partial-performance');
    await c.ev('localStorage.setItem(' + JSON.stringify(key) + ',' + JSON.stringify(durable) + ')');
    results.interactions = {
        gridSingleOrBull: 1, gridDoubleOrTreble: 2, previousNumberedEntry: 3,
        quickReport: 1, directTap: 1, assistedSelectAndChoose: 2,
        tutorialFocus: true, preferencesIsolated: true, stalePrecision: true,
        staleAssisted: true, concurrentClassicAndStandard: true,
        tutorialSwipe: true, tutorialReducedMotion: true, tutorialStorageUnchanged: true, accessiblePerformanceSelection: true,
        partialLandingCoverage: true,
    };
    console.log('Practice audit passed ' + results.sessions.length + ' complete sessions, the 70/80/50 example and ' + results.layouts.length + ' viewport/theme combinations.');
};
