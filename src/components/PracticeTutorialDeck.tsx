import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, PanResponder, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { KeyDownEvent, ScrollViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { focusPracticeAction, PracticeDialog, practiceStyles } from './PracticePresentation';
import { moveTutorialSlide, tutorialSwipe } from './tutorialNavigation';
import Button from '../theme/ThemedButton';
import Text from '../theme/ThemedText';
import { useAppTheme } from '../theme/useAppTheme';

export type TutorialDemoProps = { reducedMotion: boolean; compact: boolean };
export type TutorialSlide = {
    title: string;
    description: string;
    Demo: React.ComponentType<TutorialDemoProps>;
    note?: string;
};
export type TutorialSlides = readonly [TutorialSlide, ...TutorialSlide[]];

function useReducedMotion() {
    const [reduced, setReduced] = useState(true);
    useEffect(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.matchMedia) {
            const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
            const update = () => setReduced(preference.matches);
            update();
            preference.addEventListener('change', update);
            return () => preference.removeEventListener('change', update);
        }
        let active = true;
        let receivedChange = false;
        const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
            receivedChange = true;
            setReduced(value);
        });
        void AccessibilityInfo.isReduceMotionEnabled().then(
            value => { if (active && !receivedChange) setReduced(value); },
            () => {},
        );
        return () => { active = false; subscription.remove(); };
    }, []);
    return reduced;
}

export function TutorialMotion({ children, revision, reducedMotion, direction }: {
    children: React.ReactNode; revision: number; reducedMotion: boolean; direction?: -1 | 1;
}) {
    const progress = useRef(new Animated.Value(1)).current;
    const previous = useRef(revision);
    useLayoutEffect(() => {
        const changed = previous.current !== revision;
        previous.current = revision;
        if (reducedMotion || !changed) {
            progress.setValue(1);
            return;
        }
        progress.setValue(0);
        const animation = Animated.timing(progress, {
            toValue: 1, duration: direction ? 190 : 160, useNativeDriver: Platform.OS !== 'web',
        });
        animation.start();
        return () => animation.stop();
    }, [direction, progress, reducedMotion, revision]);
    const transform = direction
        ? [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [direction * 12, 0] }) }]
        : [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }];
    return <Animated.View testID={direction ? 'tutorial-slide-motion' : 'tutorial-demo-motion'} style={reducedMotion ? undefined : {
        opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }), transform,
    }}>{children}</Animated.View>;
}

export default function PracticeTutorialDeck({ title, slides, dismiss }: {
    title: string; slides: TutorialSlides; dismiss: () => void;
}) {
    const [position, setPosition] = useState<{ index: number; direction: -1 | 1 }>({ index: 0, direction: 1 });
    const { index, direction } = position;
    const theme = useAppTheme();
    const reducedMotion = useReducedMotion();
    const { height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const availableHeight = height - insets.top - insets.bottom;
    const compact = availableHeight < 650;
    const [bodyHeight, setBodyHeight] = useState(0);
    const [contentHeight, setContentHeight] = useState(0);
    const scrolls = contentHeight > bodyHeight + 1;
    const close = useRef<React.ElementRef<typeof Pressable>>(null);
    const content = useRef<ScrollViewInstance>(null);
    const move = useCallback((step: -1 | 1) => {
        setPosition(previous => {
            const next = moveTutorialSlide(previous.index, step, slides.length);
            return previous.index === next ? previous : { index: next, direction: step };
        });
    }, [slides.length]);
    const swipe = useMemo(() => PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) => tutorialSwipe(gesture.dx, gesture.dy, 18) !== undefined,
        onPanResponderTerminationRequest: () => true,
        onPanResponderRelease: (_event, gesture) => {
            const step = tutorialSwipe(gesture.dx, gesture.dy, 42);
            if (step) move(step);
        },
    }), [move]);
    const keyboard = Platform.OS === 'web' ? {
        onKeyDown: (event: KeyDownEvent) => {
            const { altKey, ctrlKey, metaKey, shiftKey, repeat, key } = event.nativeEvent;
            if (altKey || ctrlKey || metaKey || shiftKey || repeat) return;
            if (key === 'ArrowLeft' || key === 'ArrowRight') {
                event.preventDefault();
                move(key === 'ArrowLeft' ? -1 : 1);
            }
        },
    } : {};
    useLayoutEffect(() => {
        content.current?.scrollTo({ y: 0, animated: false });
    }, [index]);
    const slide = slides[index];
    const last = index === slides.length - 1;
    return <PracticeDialog label={`How to play ${title}`} onClose={dismiss}
        onShow={() => requestAnimationFrame(() => focusPracticeAction(close.current))}>
        <View testID="practice-tutorial" style={[styles.deck, { height: Math.max(0, Math.min(464, availableHeight - 64)) }]} {...keyboard}>
            <View style={styles.header}>
                <View style={styles.headerCopy}>
                    <Text accessibilityRole="header" style={practiceStyles.heading}>How to play</Text>
                    <Text style={{ color: theme.muted }}>{title}</Text>
                </View>
                <Pressable ref={close} accessibilityRole="button" accessibilityLabel="Close tutorial" onPress={dismiss} style={styles.close}>
                    <Text style={{ fontWeight: '700' }}>Close</Text>
                </Pressable>
            </View>
            <View style={styles.progress}>
                <View aria-hidden accessible={false} style={styles.dots}>
                    {slides.map((item, dot) => <View key={item.title} style={[styles.dot, {
                        width: dot === index ? 22 : 8, backgroundColor: dot === index ? theme.accent : theme.muted,
                        opacity: dot === index ? 1 : 0.45,
                    }]} />)}
                </View>
                <Text style={{ color: theme.muted }} accessibilityLiveRegion="polite"
                    accessibilityLabel={`Step ${index + 1} of ${slides.length}, ${slide.title}`}>Step {index + 1} of {slides.length}</Text>
            </View>
            <View testID="tutorial-swipe-area" style={styles.body} {...swipe.panHandlers}>
                <ScrollView ref={content} testID="tutorial-scroll" style={styles.body} scrollEnabled={scrolls}
                    showsVerticalScrollIndicator={scrolls} keyboardShouldPersistTaps="handled"
                    onLayout={event => setBodyHeight(event.nativeEvent.layout.height)} onContentSizeChange={(_width, size) => setContentHeight(size)}>
                    <TutorialMotion revision={index} direction={direction} reducedMotion={reducedMotion}>
                        <View style={styles.slide}>
                            <Text accessibilityRole="header" style={practiceStyles.title}>{slide.title}</Text>
                            <Text>{slide.description}</Text>
                            <slide.Demo reducedMotion={reducedMotion} compact={compact} />
                            {slide.note && <Text style={[styles.note, { color: theme.muted }]}>{slide.note}</Text>}
                        </View>
                    </TutorialMotion>
                </ScrollView>
            </View>
            <View style={practiceStyles.split}>
                <Button label="Back" variant="secondary" disabled={index === 0} style={practiceStyles.action} onPress={() => move(-1)} />
                <Button label={last ? 'Done' : 'Next'} style={practiceStyles.action} onPress={() => last ? dismiss() : move(1)} />
            </View>
        </View>
    </PracticeDialog>;
}

const styles = StyleSheet.create({
    deck: { flexShrink: 1, gap: 7 },
    header: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'space-between' },
    headerCopy: { flex: 1, gap: 2 },
    close: { minWidth: 44, minHeight: 44, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
    progress: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
    dots: { flexDirection: 'row', gap: 6, alignItems: 'center' },
    dot: { height: 8, borderRadius: 6 },
    body: { flex: 1 },
    slide: { gap: 6, paddingVertical: 2 },
    note: { fontSize: 13 },
});
