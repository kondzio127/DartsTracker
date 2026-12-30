import { isRecord, preferencePersistence } from '../store/preferenceStorage';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_THEME_ID, isThemeId, ThemeId } from './themes';

type ThemePreferences = {
    themeId: ThemeId;
    setTheme: (themeId: ThemeId) => void;
    reset: () => void;
};
const persistence = preferencePersistence<ThemePreferences>('darts-tracker-theme-v1',
    state => isRecord(state) && 'themeId' in state);
export const useThemeLoad = persistence.useLoad;
export const useThemeStore = create<ThemePreferences>()(persist<ThemePreferences>(set => ({
    themeId: DEFAULT_THEME_ID,
    setTheme: themeId => {
        if (isThemeId(themeId)) persistence.select(() => set({ themeId }));
    },
    reset: () => persistence.reset(() => set({ themeId: DEFAULT_THEME_ID })),
}), {
    ...persistence.options,
    merge: (saved, current) => persistence.merge(saved, current, value => {
        const themeId = (value as Partial<ThemePreferences> | undefined)?.themeId;
        return { ...current, themeId: isThemeId(themeId) ? themeId : DEFAULT_THEME_ID };
    }),
}));
