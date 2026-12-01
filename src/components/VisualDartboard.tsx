import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

import {
    createDartboardMissInput, DARTBOARD_BANDS, DARTBOARD_SECTORS, hitTestDartboard, toDartboardInput,
} from '../engine/dartboardGeometry';
import type { DartboardHit } from '../engine/dartboardGeometry';
import { getLandingScore } from '../engine/scoringValidation';
import ThemedButton from '../theme/ThemedButton';
import { useAppTheme } from '../theme/useAppTheme';
import type { DartLanding, DetailedDartInput } from '../types/scoring';

type ScoringHit = Extract<DartboardHit, { kind: 'hit' }>;
type Point = { x: number; y: number };

export type DartboardVisitDart = {
    input: DetailedDartInput;
    /** Normalized screen selection used only to draw the marker and highlight. */
    selection: (Point & { region: ScoringHit['region'] }) | null;
};

export const DARTBOARD_VISIT_LIMIT = 3;

type Props = {
    darts: readonly DartboardVisitDart[];
    onAddDart: (dart: DartboardVisitDart) => void;
    onUndo: () => void;
    onReset: () => void;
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

type DartMarker = { index: number; point: Point; badge: Point };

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

export default function VisualDartboard({ darts, onAddDart, onUndo, onReset }: Props) {
    const theme = useAppTheme();
    const [boardWidth, setBoardWidth] = useState(0);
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
        const radius = width / 2;
        const x = (locationX - radius) / radius * faceRadius;
        const y = (locationY - radius) / radius * faceRadius;
        const hit = hitTestDartboard(x, y);
        if (hit.kind !== 'hit') return;
        const input = toDartboardInput(hit);
        if (input) onAddDart({ input, selection: { x, y, region: hit.region } });
    }

    return (
        <View style={styles.layout}>
            <View style={styles.board} onLayout={event => setBoardWidth(event.nativeEvent.layout.width)}>
                <Svg width="100%" height="100%" viewBox={viewBox}>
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
                {/* One hit surface gives native and web coordinates relative to the same square. */}
                <Pressable testID="dartboard-target" accessibilityLabel="Dartboard"
                    accessibilityHint="Select a scoring area to add a dart" disabled={complete}
                    onPress={selectDart} style={StyleSheet.absoluteFill} />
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
                <Text style={[styles.status, { color: theme.muted }]} accessibilityLiveRegion="polite">
                    {complete ? 'Visit complete' : 'Select a scoring area or record a miss.'}
                </Text>
                <View style={styles.controls}>
                    <ThemedButton label="Miss" onPress={() => onAddDart({ input: createDartboardMissInput(), selection: null })}
                        variant="secondary" compact disabled={complete} style={styles.control} />
                    <ThemedButton label="Undo" onPress={onUndo} variant="secondary" compact disabled={!last} style={styles.control} />
                    <ThemedButton label="Reset" onPress={onReset} variant="secondary" compact disabled={!last} style={styles.control} />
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
    controls: { flexDirection: 'row', gap: 6 },
    control: { flex: 1, minWidth: 0, minHeight: 44, borderRadius: 8 },
});
