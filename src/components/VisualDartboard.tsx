import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

import { createDartboardMissInput, DARTBOARD_BANDS, DARTBOARD_SECTORS } from '../engine/dartboardGeometry';
import { assistedSelectionAt, normalizeDartboardPoint, scoringDartAt, updatePrecisionGesture } from '../engine/dartboardSelection';
import type { DartboardInputMode, DartboardPoint, DartboardVisitDart, PrecisionEvent, PrecisionGesture } from '../engine/dartboardSelection';
import { getLandingScore } from '../engine/scoringValidation';
import ThemedButton from '../theme/ThemedButton';
import { useAppTheme } from '../theme/useAppTheme';
import type { DartLanding } from '../types/scoring';
import DartboardPrecisionSurface from './DartboardPrecisionSurface';

export type { DartboardVisitDart } from '../engine/dartboardSelection';

export const DARTBOARD_VISIT_LIMIT = 3;

type Props = {
    darts: readonly DartboardVisitDart[];
    onAddDart: (dart: DartboardVisitDart) => void;
    onUndo: () => void;
    onReset: () => void;
    mode?: DartboardInputMode;
    onSelectingChange?: (active: boolean) => void;
};

const boardColors = {
    surround: '#252320', black: '#191815', cream: '#F0DBAE',
    red: '#B83032', green: '#216C49', wire: '#E2CBA3', wireShadow: '#4C3D30',
};
const faceRadius = DARTBOARD_BANDS[DARTBOARD_BANDS.length - 1].outerRadius;
const viewBox = `${-faceRadius} ${-faceRadius} ${faceRadius * 2} ${faceRadius * 2}`;
const [bullseye, outerBull] = DARTBOARD_BANDS;
const ringWires = DARTBOARD_BANDS.slice(0, -1);
const scoringRadius = ringWires[ringWires.length - 1].outerRadius;
const labelRadius = (scoringRadius + faceRadius) / 2;
const numberFont = Platform.select({ android: 'sans-serif', ios: 'Helvetica Neue', default: 'system-ui' });

function polarPoint(radius: number, angle: number) {
    return { x: radius * Math.sin(angle), y: -radius * Math.cos(angle) };
}

function wedgePath(inner: number, outer: number, start: number, end: number) {
    const a = polarPoint(outer, start);
    const b = polarPoint(outer, end);
    const c = polarPoint(inner, end);
    const d = polarPoint(inner, start);
    return `M ${a.x} ${a.y} A ${outer} ${outer} 0 0 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${inner} ${inner} 0 0 0 ${d.x} ${d.y} Z`;
}

const wedges = DARTBOARD_BANDS.flatMap((band, bandIndex) => {
    if (band.kind === 'bullseye' || band.kind === 'outer-bull' || band.kind === 'miss') return [];
    const inner = DARTBOARD_BANDS[bandIndex - 1].outerRadius;
    const isMultiplier = band.kind === 'double' || band.kind === 'treble';
    return DARTBOARD_SECTORS.map(({ segment, startAngle, endAngle }, sectorIndex) => {
        const isDark = sectorIndex % 2 === 0;
        return {
            region: band.kind,
            segment,
            path: wedgePath(inner, band.outerRadius, startAngle, endAngle),
            fill: isMultiplier
                ? (isDark ? boardColors.red : boardColors.green)
                : (isDark ? boardColors.black : boardColors.cream),
        };
    });
});

const labels = DARTBOARD_SECTORS.map(({ segment, startAngle, endAngle }) => ({
    segment,
    ...polarPoint(labelRadius, (startAngle + endAngle) / 2),
}));

const sectorWires = DARTBOARD_SECTORS.map(({ startAngle }) => {
    const inner = polarPoint(outerBull.outerRadius, startAngle);
    const outer = polarPoint(scoringRadius, startAngle);
    return `M ${inner.x} ${inner.y} L ${outer.x} ${outer.y}`;
}).join(' ');

type DartMarker = { index: number; point: DartboardPoint; badge: DartboardPoint };

function placeMarkers(visit: readonly DartboardVisitDart[]) {
    const markers: DartMarker[] = [];
    const badgeDistance = 0.137;
    const directionCount = 8;
    visit.forEach(({ selection }, index) => {
        if (!selection) return;
        const candidates = Array.from({ length: directionCount }, (_, step) => {
            const offset = polarPoint(badgeDistance, (1 + index * 3 + step) * Math.PI / 4);
            return { x: selection.x + offset.x, y: selection.y + offset.y };
        });
        const badge = candidates.find(candidate => markers.every(({ badge }) =>
            Math.hypot(candidate.x - badge.x, candidate.y - badge.y) >= 0.122,
        )) ?? candidates[0];
        markers.push({ index, point: selection, badge });
    });
    return markers;
}

function landingLabel(landing: DartLanding) {
    if (landing.kind === 'miss') return 'Miss';
    if (landing.kind === 'bull') return landing.multiplier === 2 ? 'Bull' : '25';
    return ['S', 'D', 'T'][landing.multiplier - 1] + landing.segment;
}

const BoardFace = React.memo(function BoardFace() {
    return (
        <>
            <Circle r={faceRadius} fill={boardColors.surround} />
            {wedges.map(({ region, segment, path, fill }) => (
                <Path key={`${region}-${segment}`} d={path} fill={fill} />
            ))}
            <Circle r={outerBull.outerRadius} fill={boardColors.green} />
            <Circle r={bullseye.outerRadius} fill={boardColors.red} />
            {[
                { color: boardColors.wireShadow, width: 0.011 },
                { color: boardColors.wire, width: 0.005 },
            ].map(({ color, width }) => (
                <G key={color} fill="none" stroke={color} strokeWidth={width}>
                    <Path d={sectorWires} />
                    {ringWires.map(({ kind, outerRadius }) => <Circle key={kind} r={outerRadius} />)}
                </G>
            ))}
            {labels.map(({ segment, x, y }) => (
                <SvgText key={segment} x={x} y={y + 0.033} fill={boardColors.cream}
                    fontFamily={numberFont} fontSize={0.093} fontWeight="700" textAnchor="middle">
                    {segment}
                </SvgText>
            ))}
        </>
    );
});

function DartboardMagnifier({ point, boardWidth }: { point: DartboardPoint; boardWidth: number }) {
    const theme = useAppTheme();
    const { x, y } = point;
    const radius = magnifierSize / boardWidth / 2.6;
    const zoomBox = `${x - radius} ${y - radius} ${radius * 2} ${radius * 2}`;
    const crosshair = radius * 0.15;
    const dart = scoringDartAt(point);
    const landing = dart?.input.landing;
    return (
        <View testID="dartboard-magnifier" style={[
            styles.magnifier,
            x > 0 ? { left: 8 } : { right: 8 },
            y > 0 ? { top: 8 } : { bottom: 8 },
            { backgroundColor: theme.surface, borderColor: theme.accent },
        ]}>
            <Svg width={magnifierSize} height={magnifierSize} viewBox={zoomBox}>
                <BoardFace />
                <G stroke={boardColors.black} strokeWidth={radius * 0.078}>
                    <Line x1={x - crosshair} y1={y} x2={x + crosshair} y2={y} />
                    <Line x1={x} y1={y - crosshair} x2={x} y2={y + crosshair} />
                </G>
                <G stroke={boardColors.cream} strokeWidth={radius * 0.035}>
                    <Line x1={x - crosshair} y1={y} x2={x + crosshair} y2={y} />
                    <Line x1={x} y1={y - crosshair} x2={x} y2={y + crosshair} />
                </G>
            </Svg>
            <Text testID="dartboard-precision-preview" accessibilityLiveRegion="polite"
                style={[styles.preview, { color: theme.foreground }]}>
                {landing ? `${landingLabel(landing)} · ${getLandingScore(landing)}` : 'Outside scoring area'}
            </Text>
        </View>
    );
}

type AssistedSelection = NonNullable<ReturnType<typeof assistedSelectionAt>>;
const magnifierSize = 110;

export default function VisualDartboard({
    darts, onAddDart, onUndo, onReset, mode = 'direct', onSelectingChange,
}: Props) {
    const theme = useAppTheme();
    const [boardWidth, setBoardWidth] = useState(0);
    const [precisionPoint, setPrecisionPoint] = useState<DartboardPoint | null>(null);
    const precisionRef = useRef<PrecisionGesture | null>(null);
    const [assisted, setAssisted] = useState<AssistedSelection | null>(null);
    const assistedRef = useRef<AssistedSelection | null>(null);
    useEffect(() => () => onSelectingChange?.(false), [onSelectingChange]);
    const visit = darts.slice(0, DARTBOARD_VISIT_LIMIT);
    const complete = visit.length === DARTBOARD_VISIT_LIMIT;
    const last = visit[visit.length - 1];
    const lastLanding = last?.input.landing;
    const region = last?.selection?.region;
    const highlightedWedge = lastLanding?.kind === 'number'
        ? wedges.find(wedge => wedge.segment === lastLanding.segment && wedge.region === region)
        : undefined;
    const highlightedBull = region === 'bullseye' ? bullseye : region === 'outer-bull' ? outerBull : undefined;
    const total = visit.reduce((sum, dart) => sum + getLandingScore(dart.input.landing), 0);
    const markers = placeMarkers(visit);

    function selectDart(event: GestureResponderEvent) {
        if (complete) return;
        let width = boardWidth;
        let { locationX, locationY } = event.nativeEvent;
        if (Platform.OS === 'web') {
            // React Native Web's onPress receives a DOM click, including after a touch.
            const click = event.nativeEvent as unknown as MouseEvent;
            if (click.detail === 0) return;
            const bounds = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
            width = bounds.width;
            locationX = click.clientX - bounds.left;
            locationY = click.clientY - bounds.top;
        }
        if (width <= 0) return;
        const point = normalizeDartboardPoint(locationX, locationY, width);
        if (mode === 'assisted') {
            const selection = assistedSelectionAt(point);
            if (selection) {
                assistedRef.current = selection;
                setAssisted(selection);
            }
        } else {
            const dart = scoringDartAt(point);
            if (dart) onAddDart(dart);
        }
    }

    function handlePrecision(event: PrecisionEvent) {
        const previous = precisionRef.current;
        if (complete && event.kind === 'start') return false;
        const { gesture, dart } = updatePrecisionGesture(previous, event);
        if (gesture === previous) return false;
        precisionRef.current = gesture;
        setPrecisionPoint(gesture?.point ?? null);
        if (Boolean(previous) !== Boolean(gesture)) onSelectingChange?.(Boolean(gesture));
        if (dart) onAddDart(dart);
        return true;
    }

    function clearPending() {
        handlePrecision({ kind: 'cancel' });
        assistedRef.current = null;
        setAssisted(null);
    }

    return (
        <View style={styles.layout}>
            <View style={styles.board} onLayout={event => setBoardWidth(event.nativeEvent.layout.width)}>
                <Svg width="100%" height="100%" viewBox={viewBox}>
                    <BoardFace />
                    {(highlightedWedge || highlightedBull) && (
                        <G testID="dartboard-highlight" fill="none">
                            {highlightedWedge ? (
                                <>
                                    <Path d={highlightedWedge.path} stroke={boardColors.black} strokeWidth={0.017} />
                                    <Path d={highlightedWedge.path} stroke={theme.accent} strokeWidth={0.009} />
                                </>
                            ) : highlightedBull && (
                                <>
                                    <Circle r={highlightedBull.outerRadius} stroke={boardColors.black} strokeWidth={0.017} />
                                    <Circle r={highlightedBull.outerRadius} stroke={theme.accent} strokeWidth={0.009} />
                                </>
                            )}
                        </G>
                    )}
                    {markers.map(({ index, point, badge }) => (
                        <G key={index} strokeLinecap="round">
                            <Line x1={point.x} y1={point.y} x2={badge.x} y2={badge.y}
                                stroke={boardColors.black} strokeWidth={0.021} />
                            <Line x1={point.x} y1={point.y} x2={badge.x} y2={badge.y}
                                stroke={theme.accent} strokeWidth={0.011} />
                        </G>
                    ))}
                    {markers.map(({ index, point }) => (
                        <Circle key={index} cx={point.x} cy={point.y} r={0.018}
                            fill={boardColors.cream} stroke={boardColors.black} strokeWidth={0.009} />
                    ))}
                    {markers.map(({ index, badge }) => (
                        <G key={index} testID={`dartboard-marker-${index + 1}`}>
                            <Circle cx={badge.x} cy={badge.y} r={0.051}
                                fill={theme.accent} stroke={boardColors.black} strokeWidth={0.012} />
                            <SvgText x={badge.x} y={badge.y + 0.023} fontFamily={numberFont}
                                fontSize={0.066} fontWeight="800" fill={theme.onAccent} textAnchor="middle">
                                {index + 1}
                            </SvgText>
                        </G>
                    ))}
                </Svg>
                {precisionPoint && boardWidth > 0 && <DartboardMagnifier point={precisionPoint} boardWidth={boardWidth} />}
                {mode === 'precision' ? (
                    <DartboardPrecisionSurface disabled={complete} width={boardWidth} onGesture={handlePrecision} />
                ) : (
                    <Pressable testID="dartboard-target" accessibilityLabel="Dartboard"
                        accessibilityHint="Select a scoring area" disabled={complete}
                        onPress={selectDart} style={StyleSheet.absoluteFill} />
                )}
            </View>
            <View style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <View style={styles.totalRow} accessibilityLiveRegion="polite">
                    <Text style={[styles.totalLabel, { color: theme.foreground }]}>Visit total</Text>
                    <Text testID="dartboard-total" style={[styles.total, { color: theme.accent }]}>{total}</Text>
                </View>
                <View style={styles.dartCards}>
                    {Array.from({ length: DARTBOARD_VISIT_LIMIT }, (_, index) => {
                        const landing = visit[index]?.input.landing;
                        return (
                            <View key={index} testID={`dartboard-card-${index + 1}`}
                                style={[styles.dartCard, { backgroundColor: theme.surfaceRaised }]}>
                                <Text style={[styles.dartLabel, { color: theme.muted }]}>Dart {index + 1}</Text>
                                <View style={styles.dartResult}>
                                    <Text style={[styles.dartLanding, { color: theme.foreground }]}>
                                        {landing ? landingLabel(landing) : '—'}
                                    </Text>
                                    <Text style={[styles.dartScore, { color: theme.foreground }]}>
                                        {landing ? getLandingScore(landing) : '—'}
                                    </Text>
                                </View>
                            </View>
                        );
                    })}
                </View>
                {assisted ? (
                    <View style={styles.assisted}>
                        <View style={styles.assistedHeader}>
                            <Text style={[styles.assistedTitle, { color: theme.foreground }]}>{assisted.title}</Text>
                            <ThemedButton label="Cancel" onPress={clearPending} compact variant="secondary" />
                        </View>
                        <View style={styles.controls}>
                            {assisted.options.map(({ label, dart }) => {
                                const score = getLandingScore(dart.input.landing);
                                return (
                                    <Pressable key={label} accessibilityRole="button"
                                        accessibilityLabel={`${label}, ${score} points`}
                                        onPress={() => {
                                            if (complete || assistedRef.current !== assisted) return;
                                            clearPending();
                                            onAddDart(dart);
                                        }}
                                        style={({ pressed }) => [styles.option, {
                                            backgroundColor: theme.surfaceRaised, borderColor: theme.border,
                                            opacity: pressed ? 0.82 : 1,
                                        }]}>
                                        <Text style={{ color: theme.foreground }}>{label}</Text>
                                        {label !== String(score) && <Text style={[styles.optionScore, { color: theme.accent }]}>{score}</Text>}
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>
                ) : (
                    <Text style={[styles.status, { color: theme.muted }]} accessibilityLiveRegion="polite">
                        {complete ? 'Visit complete' : mode === 'precision' ? 'Hold and drag to aim. Release to score.'
                            : mode === 'assisted' ? 'Tap a sector or bull to choose a score.' : 'Select a scoring area or record a miss.'}
                    </Text>
                )}
                <View style={styles.controls}>
                    <ThemedButton label="Miss" onPress={() => {
                        clearPending();
                        onAddDart({ input: createDartboardMissInput(), selection: null });
                    }}
                        variant="secondary" compact disabled={complete} style={styles.control} />
                    <ThemedButton label="Undo" onPress={() => { clearPending(); onUndo(); }}
                        variant="secondary" compact disabled={!last} style={styles.control} />
                    <ThemedButton label="Reset" onPress={() => { clearPending(); onReset(); }}
                        variant="secondary" compact disabled={!last && !assisted && !precisionPoint} style={styles.control} />
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    layout: {
        width: '100%', maxWidth: 924, alignSelf: 'center', flexDirection: 'row', flexWrap: 'wrap',
        alignItems: 'center', justifyContent: 'center', gap: 12,
    },
    board: { width: '100%', maxWidth: 520, aspectRatio: 1 },
    magnifier: { position: 'absolute', borderWidth: 2, borderRadius: 12, overflow: 'hidden', width: magnifierSize + 4 },
    preview: { textAlign: 'center', fontSize: 12, fontWeight: '700', padding: 4, minHeight: 26 },
    panel: { flexGrow: 1, flexBasis: 280, maxWidth: 420, minWidth: 0, borderWidth: 1, borderRadius: 16, padding: 12, gap: 9 },
    totalRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
    totalLabel: { fontSize: 18, fontWeight: '700' },
    total: { fontSize: 32, lineHeight: 36, fontWeight: '800', fontVariant: ['tabular-nums'] },
    dartCards: { flexDirection: 'row', gap: 6 },
    dartCard: { flex: 1, minWidth: 0, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, gap: 3 },
    dartLabel: { fontSize: 11, fontWeight: '600' },
    dartResult: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 3 },
    dartLanding: { fontSize: 13, fontWeight: '600' },
    dartScore: { fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] },
    status: { fontSize: 13 },
    assisted: { gap: 6 },
    assistedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
    assistedTitle: { flexShrink: 1, fontSize: 13, fontWeight: '700' },
    option: { flex: 1, minWidth: 0, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8 },
    optionScore: { fontSize: 18, fontWeight: '800' },
    controls: { flexDirection: 'row', gap: 6 },
    control: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 8 },
});
