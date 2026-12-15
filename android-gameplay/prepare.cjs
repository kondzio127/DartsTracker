const fs = require('node:fs');
const path = require('node:path');
const { planPatches } = require('../native-harness/prepare.cjs');

const root = path.resolve(__dirname, '..');
const sqlite = path.join(root, 'node_modules', 'expo-sqlite');
if (process.argv[2] !== '--android-debug' || process.cwd() !== root ||
    !/^dt261[a-z0-9-]*$/.test(path.basename(root)) ||
    ['android', 'ios', '.git'].some(file => fs.existsSync(file)) ||
    fs.realpathSync(sqlite) !== path.join(fs.realpathSync(root), 'node_modules', 'expo-sqlite')) {
    throw Error('Prepare only a separate dt261 build copy with its own npm ci before prebuild');
}
const manifest = require('../package.json');
manifest.main = 'android-gameplay/index.tsx';
manifest.expo = { autolinking: { nativeModulesDir: './native-harness/modules', buildFromSource: ['expo-sqlite'] } };
const app = require('../app.json');
app.expo.name = 'Darts SQLite Dev';
app.expo.android.package = 'com.dartstracker.sqliteplay.dev';
app.expo.android.allowBackup = false;
app.expo.platforms = ['android'];
for (const [file, output] of planPatches(sqlite)) fs.writeFileSync(file, output);
for (const [file, data] of [['package.json', manifest], ['app.json', app]]) {
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}
// Resolve only the Android debug graph to the coordinator-backed screen adapter.
fs.writeFileSync('metro.config.js', `
const config = require('expo/metro-config').getDefaultConfig(__dirname);
const path = require('node:path');
const legacy = path.join(__dirname, 'src/store/gameStore.ts');
config.resolver.resolveRequest = (context, name, platform) => {
    const resolved = context.resolveRequest(context, name, platform);
    if (resolved.type === 'sourceFile' && path.relative(legacy, resolved.filePath) === '') {
        if (platform !== 'android') throw Error('SQLite gameplay requires the Android debug build');
        return { type: 'sourceFile', filePath: path.join(__dirname, 'android-gameplay/store.ts') };
    }
    return resolved;
};
module.exports = config;
`);
