const test = require('node:test');
const assert = require('node:assert/strict');
const { exportNativeJSON } = require('../build/engine-tests/src/application/nativeFileExport');
const { historyJSON } = require('../build/engine-tests/src/application/gameplayExport');
const now = Date.UTC(2026,11,22);
function fixture() {
    const data = new Map(), removed = [], shared = [];
    const api = {
        cache: 'file:///cache/',
        available: async () => true,
        mkdir: async () => {},
        list: async () => [String(now-8*86400000)+'-abc', String(now-86400000)+'-abc', 'other'],
        remove: async uri => { removed.push(uri); data.delete(uri); },
        write: async (uri, json) => { data.set(uri, Buffer.from(json,'utf8')); },
        share: async uri => { shared.push(uri); assert.ok(data.has(uri)); },
        chooseDirectory: async () => 'content://folder',
        createDocument: async (folder,name) => folder+'/'+name+'.json',
    };
    return { api, data, removed, shared };
}
const state = { players: [{id:'a', name:'\u0141ukasz \u{1f3af} \u6f22\u5b57',isHidden:true}], matches: Array.from({length:10000},(_,i)=>({
    id:'m'+i,status:'COMPLETED',playerIds:['a'],legs:[{id:'l'+i, visits:[{id:'v'+i,playerId:'a',scores:[20,20,40],remainingBefore:80,remainingAfter:0,isCheckout:true}]}],
})), aroundTheClockSessions:[], aroundTheClockPlayerIds:[], practice:undefined };
test('mock native share and SAF save preserve a complete Unicode export over 1 MB', async () => {
    const json = historyJSON(state);
    assert.ok(Buffer.byteLength(json) > 1000000);
    const f = fixture();
    assert.match(await exportNativeJSON(json,false,f.api,now), /Share sheet closed/);
    const uri = f.shared[0];
    assert.ok(uri.endsWith('.json'));
    assert.equal(f.data.get(uri).toString('utf8'),json);
    assert.equal(f.removed.length,1);
    assert.ok(f.data.has(uri));
    assert.match(await exportNativeJSON(json,true,f.api,now), /saved/);
    assert.equal([...f.data.values()][1].toString('utf8'),json);
});
test('mock native cancellation, unavailable share, low storage and chooser failure', async () => {
    const f = fixture();
    f.api.available = async () => false;
    assert.match(await exportNativeJSON('{}',false,f.api,now), /unavailable/);
    f.api.chooseDirectory = async () => undefined;
    assert.match(await exportNativeJSON('{}',true,f.api,now), /cancelled/);
    assert.equal(f.data.size,0);
    f.api.available = async () => true;
    f.api.write = async () => { throw Error('disk full'); };
    assert.match(await exportNativeJSON('{}',false,f.api,now), /Could not/);
    assert.equal(f.removed.length,2);
    f.api.chooseDirectory = async () => 'content://folder';
    assert.match(await exportNativeJSON('{}',true,f.api,now), /Could not/);
    assert.match(f.removed.at(-1),/^content:/);
    f.api.write = async (uri,json) => f.data.set(uri,Buffer.from(json));
    f.api.share = async () => { throw Error('chooser'); };
    assert.match(await exportNativeJSON('{}',false,f.api,now), /Could not/);
    assert.equal(f.data.size,1);
});
