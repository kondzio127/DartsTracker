export interface ExportFiles {
    cache: string | null;
    available(): Promise<boolean>;
    mkdir(uri: string): Promise<void>;
    list(uri: string): Promise<string[]>;
    remove(uri: string): Promise<void>;
    write(uri: string, contents: string): Promise<void>;
    share(uri: string): Promise<void>;
    chooseDirectory(): Promise<string | undefined>;
    createDocument(directory: string, name: string): Promise<string>;
}

const retentionMs = 7 * 24 * 60 * 60 * 1000;
let active = false;

export async function exportNativeJSON(json: string, save: boolean, files: ExportFiles, now = Date.now()) {
    if (active) return 'Another file export is in progress.';
    active = true;
    let incomplete: string | undefined;
    try {
        const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
        const basename = 'DartsTracker-' + stamp;
        if (save) {
            const directory = await files.chooseDirectory();
            if (!directory) return 'Save cancelled.';
            incomplete = await files.createDocument(directory, basename);
            await files.write(incomplete, json);
            incomplete = undefined;
            return 'JSON saved to the selected folder.';
        }
        if (!await files.available() || !files.cache) return 'File sharing is unavailable on this device.';
        const folder = files.cache + 'gameplay-exports/';
        await files.mkdir(folder);
        // Keep shared files available for receiving apps. Remove only our own
        // dated export directories after a generous retention interval.
        for (const name of await files.list(folder)) {
            if (!/^\d{13}-[a-z0-9]+$/.test(name)) continue;
            if (now - Number(name.slice(0, 13)) > retentionMs) {
                try { await files.remove(folder + name); } catch { /* retry on a later export */ }
            }
        }
        const session = folder + now + '-' + Math.random().toString(36).slice(2) + '/';
        await files.mkdir(session);
        incomplete = session;
        const uri = session + basename + '.json';
        await files.write(uri, json);
        incomplete = undefined;
        // Even a rejected chooser may have handed a URI to another app.
        await files.share(uri);
        return 'Share sheet closed. Check your chosen app or Files for the exported JSON.';
    } catch {
        if (incomplete) {
            try { await files.remove(incomplete); } catch { /* storage may be inaccessible */ }
        }
        return 'Could not export JSON. Check available storage or file permissions and retry.';
    } finally {
        active = false;
    }
}
