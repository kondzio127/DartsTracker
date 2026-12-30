import React, { useState } from 'react';
import { preferenceLoadMessage, usePreferenceErrors } from '../store/preferenceStorage';
import { View } from 'react-native';
import DartboardInputModeSelector, { InputModeSelector } from '../components/DartboardInputModeSelector';
import { PracticeFrame, practiceStyles } from '../components/PracticePresentation';
import { ClockTutorialButton } from '../components/PracticeTutorial';
import { practiceInputs, usePracticePreferenceHydration, usePracticePreferences } from '../store/practicePreferencesStore';
import Button from '../theme/ThemedButton';
import Card from '../theme/ThemedCard';
import Text from '../theme/ThemedText';

export default function PracticePreferencesScreen() {
    const hydration = usePracticePreferenceHydration();
    const { input, dartboardMode, highlight, setPreferences, restoreDefaults, recoverDefaults } = usePracticePreferences();
    const [confirm, setConfirm] = useState(false);
    const failed = usePreferenceErrors(s => s['darts-tracker-practice-preferences-v1']);
    return <PracticeFrame>
        <Text accessibilityRole="header" style={practiceStyles.title}>Practice Preferences</Text>
        {hydration === 'loading' && <Text>Loading practice preferences…</Text>}
        {failed && <Text accessibilityRole="alert">Practice preferences could not be saved. Check storage and retry.</Text>}
        {hydration !== 'ready' && hydration !== 'loading' && <>
            <Text>{preferenceLoadMessage(hydration)}</Text>
            <Button label="Retry preferences" onPress={() => { void usePracticePreferences.persist.rehydrate(); }} />
        </>}
        {hydration === 'ready' && <>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Default scoring input</Text>
                <InputModeSelector label="Default scoring input" options={practiceInputs} value={input}
                    onChange={value => setPreferences({ input: value })} compact />
                <Text>Quick records whether you hit the target. Grid and Dartboard record the actual landing. Classic always uses Hit and Miss.</Text>
            </Card>
            <Card style={practiceStyles.card}>
                <Text accessibilityRole="header" style={practiceStyles.heading}>Dartboard</Text>
                <DartboardInputModeSelector mode={dartboardMode} onChange={value => setPreferences({ dartboardMode: value })} compact />
                <InputModeSelector label="Default target highlighting" options={[{ id: 'on', label: 'Highlight on' }, { id: 'off', label: 'Highlight off' }]}
                    value={highlight ? 'on' : 'off'} onChange={value => setPreferences({ highlight: value === 'on' })} compact />
            </Card>
            <Button label="Restore defaults" onPress={restoreDefaults} variant="secondary" />
        </>}
        {hydration !== 'ready' && (confirm ? <>
            <Text>Replace saved practice preferences, including unreadable or unsupported versions, with defaults?</Text>
            <Button label="Confirm practice reset" onPress={() => { recoverDefaults(); setConfirm(false); }} />
            <Button label="Cancel" variant="secondary" onPress={() => setConfirm(false)} />
        </> : <Button label="Recover practice preferences" variant="secondary" onPress={() => setConfirm(true)} />)}
        <View style={practiceStyles.split}><ClockTutorialButton /></View>
    </PracticeFrame>;
}
