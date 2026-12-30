// The native implementation is resolved by Metro on Android and iOS.
export async function deliverNativeFile(_json: string, _save: boolean): Promise<string> {
    throw Error('Native file export is unavailable on web');
}
