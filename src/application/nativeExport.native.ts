import * as FileSystem from 'expo-file-system/legacy';
import { exportNativeJSON } from './nativeFileExport';

export async function deliverNativeFile(json: string, save: boolean) {
    let sharing: typeof import('expo-sharing') | undefined;
    if (!save) {
        try { sharing = require('expo-sharing'); } catch { return 'File sharing requires an updated native app build.'; }
    }
    return exportNativeJSON(json, save, {
        cache: FileSystem.cacheDirectory,
        available: async () => sharing ? sharing.isAvailableAsync() : false,
        mkdir: uri => FileSystem.makeDirectoryAsync(uri, { intermediates: true }),
        list: FileSystem.readDirectoryAsync,
        remove: uri => FileSystem.deleteAsync(uri, { idempotent: true }),
        write: (uri, contents) => FileSystem.writeAsStringAsync(uri, contents, { encoding: FileSystem.EncodingType.UTF8 }),
        share: async uri => {
            if (!sharing) throw Error('Sharing unavailable');
            await sharing.shareAsync(uri, { mimeType: 'application/json', UTI: 'public.json' });
        },
        chooseDirectory: async () => {
            const result = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
            return result.granted ? result.directoryUri : undefined;
        },
        createDocument: (directory, name) => FileSystem.StorageAccessFramework.createFileAsync(directory, name, 'application/json'),
    });
}
