/** Preserve synchronous screen actions. A durable action settles with false or
 * undefined when no verified change is available for the screen. */
export function afterSave<T>(result: T | Promise<T>, navigation: { isFocused(): boolean }, apply: (value: T) => void) {
    if (result instanceof Promise) {
        void result.then(value => {
            if (value !== false && value !== undefined && navigation.isFocused()) apply(value);
        });
    } else if (result !== false) apply(result);
}
