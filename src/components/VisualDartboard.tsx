import React, { useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, G, Line, Path, Text as SvgText } from 'react-native-svg';

import { DARTBOARD_BANDS, DARTBOARD_SECTORS } from '../engine/dartboardGeometry';
import { assistedSelectionAt, normalizeDartboardPoint, scoringDartAt, updatePrecisionGesture } from '../engine/dartboardSelection';
import type {
    DartboardInputMode, DartboardPoint, DartboardSelection, PrecisionEvent, PrecisionGesture, SubmitBoardDart,
} from '../engine/dartboardSelection';
import { getLandingScore } from '../engine/scoringValidation';
import { useAppTheme } from '../theme/useAppTheme';
import DartboardPrecisionSurface from './DartboardPrecisionSurface';
import { landingLabel } from './DartboardVisitCards';
import { boardLabels, boardPoint, magnifierCorner, markerBadgeRadius, placeDartBadges, targetRegions } from './dartboardLayout';
import type { DartboardHighlight, PlacedDart } from './dartboardLayout';

export type DartboardMarker = { index: number; selection: DartboardSelection };

type Props = {
    markers: readonly DartboardMarker[];
    disabled: boolean;
    mode: DartboardInputMode;
    selectionKey: unknown;
    beginSelection: () => SubmitBoardDart | null;
    onSelectingChange?: (active: boolean) => void;
    size?: number;
    viewport?: { width: number; height: number };
    showInstructions?: boolean;
    recommendationTarget?: DartboardHighlight;
};

const boardColors = {
    surround: '#252320', black: '#191815', cream: '#F0DBAE',
    red: '#B83032', green: '#216C49', wire: '#A6AAA8',
};
const faceRadius = DARTBOARD_BANDS[DARTBOARD_BANDS.length - 1].outerRadius;
const viewBox = `${-faceRadius} ${-faceRadius} ${faceRadius * 2} ${faceRadius * 2}`;
const [bullseye, outerBull] = DARTBOARD_BANDS;
const ringWires = DARTBOARD_BANDS.slice(0, -1);
const scoringRadius = ringWires[ringWires.length - 1].outerRadius;
const markerInk = '#17202a';
const markerPaper = '#fff7dd';
const numberFont = Platform.select({ android: 'sans-serif', ios: 'Helvetica Neue', default: 'system-ui' });

// Android SVG text rounds sub-unit font metrics, displacing glyphs in this
// unit-radius viewBox. Lay text out at 100x and scale the group back down.
const textScale = 100;
function BoardText({ x, y, size, weight, fill, children }: {
    x: number; y: number; size: number; weight: '700' | '800'; fill: string; children: React.ReactNode;
}) {
    return (
        <G transform={`scale(${1 / textScale})`}>
            <SvgText x={x * textScale} y={(y + size * 0.355) * textScale} fill={fill} fontFamily={numberFont}
                fontSize={size * textScale} fontWeight={weight} textAnchor="middle">{children}</SvgText>
        </G>
    );
}

function wedgePath(inner: number, outer: number, start: number, end: number) {
    const a = boardPoint(outer, start);
    const b = boardPoint(outer, end);
    const c = boardPoint(inner, end);
    const d = boardPoint(inner, start);
    return `M ${a.x} ${a.y} A ${outer} ${outer} 0 0 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${inner} ${inner} 0 0 0 ${d.x} ${d.y} Z`;
}

function circlePath(radius: number) {
    return `M ${radius} 0 A ${radius} ${radius} 0 1 0 ${-radius} 0 A ${radius} ${radius} 0 1 0 ${radius} 0 Z`;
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

const sectorWires = DARTBOARD_SECTORS.map(({ startAngle }) => {
    const inner = boardPoint(outerBull.outerRadius, startAngle);
    const outer = boardPoint(scoringRadius, startAngle);
    return `M ${inner.x} ${inner.y} L ${outer.x} ${outer.y}`;
});

const circularWires = ringWires.map(({ outerRadius }) => circlePath(outerRadius));
// Stroke the compound path once so intersections share the same antialiasing pass.
const wirePath = [...sectorWires, ...circularWires].join(' ');
const darkSectors = DARTBOARD_SECTORS.filter((_, index) => index % 2 === 0).map(({ segment, startAngle, endAngle }) => {
    const start = boardPoint(scoringRadius, startAngle);
    const end = boardPoint(scoringRadius, endAngle);
    return { segment, path: `M 0 0 L ${start.x} ${start.y} A ${scoringRadius} ${scoringRadius} 0 0 1 ${end.x} ${end.y} Z` };
});
const redRings = DARTBOARD_BANDS.flatMap(({ kind, outerRadius }, index) =>
    kind === 'double' || kind === 'treble' ? [
        circlePath(outerRadius), circlePath(DARTBOARD_BANDS[index - 1].outerRadius),
    ] : [],
).join(' ');
const greenWedges = wedges.filter(wedge => wedge.fill === boardColors.green);

function recommendationTint(accent: string): string {
    // A little board cream keeps warm accents distinguishable on red scoring bands.
    const channels = [1, 3, 5].map(offset => {
        const tint = Number.parseInt(accent.slice(offset, offset + 2), 16);
        const cream = Number.parseInt(boardColors.cream.slice(offset, offset + 2), 16);
        return Math.round(tint * 0.55 + cream * 0.45).toString(16).padStart(2, '0');
    });
    return `#${channels.join('')}`;
}

function RecommendationHighlight({ target, color }: { target: DartboardHighlight; color: string }) {
    return (
        <G testID="dartboard-recommendation" pointerEvents="none" accessible={false} aria-hidden
            fill={color} fillOpacity={0.3}>
            {targetRegions(target).map(({ kind, inner, outer, sector }) => {
                const inset = Math.min(0.01, (outer - inner) / 4);
                let fill: React.ReactNode;
                let outline: string;
                if (sector) {
                    const { startAngle, endAngle } = sector;
                    const angularLimit = (endAngle - startAngle) / 3;
                    const turn = (radius: number) => Math.min(angularLimit, Math.asin(Math.min(1, inset / radius)));
                    const inside = inner + inset, outside = outer - inset;
                    const a = boardPoint(outside, startAngle + turn(outside));
                    const b = boardPoint(outside, endAngle - turn(outside));
                    const c = boardPoint(inside, endAngle - turn(inside));
                    const d = boardPoint(inside, startAngle + turn(inside));
                    outline = `M ${a.x} ${a.y} A ${outside} ${outside} 0 0 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${inside} ${inside} 0 0 0 ${d.x} ${d.y} Z`;
                    fill = <Path testID={`recommended-${kind}-${sector.segment}`} d={wedgePath(inner, outer, startAngle, endAngle)} />;
                } else if (inner > 0) {
                    outline = circlePath(outer - inset) + ' ' + circlePath(inner + inset);
                    fill = <Path testID="recommended-outer-bull" d={circlePath(outer) + ' ' + circlePath(inner)} fillRule="evenodd" />;
                } else {
                    outline = circlePath(outer - inset);
                    fill = <Circle testID="recommended-inner-bull" r={outer} />;
                }
                return (
                    <React.Fragment key={kind}>
                        {fill}
                        <Path d={outline} fill="none" stroke={markerInk} strokeWidth={0.013} />
                        <Path testID="recommendation-outline" d={outline} fill="none" stroke={markerPaper} strokeWidth={0.0065} />
                    </React.Fragment>
                );
            })}
        </G>
    );
}

function LandingDots({ markers, magnified = false }: { markers: readonly DartboardMarker[]; magnified?: boolean }) {
    return (
        <G testID={magnified ? 'magnified-landing-dots' : 'dartboard-landing-dots'} pointerEvents="none" aria-hidden>
            {markers.map(({ index, selection }) => (
                <Circle key={index} cx={selection.x} cy={selection.y} r={magnified ? 0.0055 : 0.008}
                    fill={markerPaper} stroke={markerInk} strokeWidth={0.0035} />
            ))}
        </G>
    );
}

const BoardFace = React.memo(function BoardFace({ recommendationTarget }: { recommendationTarget?: DartboardHighlight }) {
    const theme = useAppTheme();
    return (
        <>
            <Circle r={faceRadius} fill={boardColors.surround} />
            {/* Paint adjoining colours over solid bases so their antialiased edges cannot expose the surround. */}
            <Circle r={scoringRadius} fill={boardColors.cream} />
            {darkSectors.map(({ segment, path }) => <Path key={segment} d={path} fill={boardColors.black} />)}
            <Path d={redRings} fill={boardColors.red} fillRule="evenodd" />
            {greenWedges.map(({ region, segment, path }) => (
                <Path key={`${region}-${segment}`} d={path} fill={boardColors.green} />
            ))}
            <Circle r={outerBull.outerRadius} fill={boardColors.green} />
            <Circle r={bullseye.outerRadius} fill={boardColors.red} />
            {recommendationTarget && <RecommendationHighlight target={recommendationTarget} color={recommendationTint(theme.accent)} />}
            <G testID="dartboard-wire-layer">
                <Path d={wirePath} fill="none" stroke={boardColors.wire} strokeWidth={0.008} strokeLinecap="round" />
            </G>
            {boardLabels.map(({ segment, x, y }) => (
                <BoardText key={segment} x={x} y={y} size={0.093} weight="700" fill={boardColors.cream}>{segment}</BoardText>
            ))}
        </>
    );
});

type PrecisionPreview = { point: DartboardPoint; corner: ReturnType<typeof magnifierCorner> };

function DartboardMagnifier({ point, corner, boardWidth, recommendationTarget, markers }: PrecisionPreview & {
    boardWidth: number;
    recommendationTarget?: DartboardHighlight;
    markers: readonly DartboardMarker[];
}) {
    const theme = useAppTheme();
    const { fontScale } = useWindowDimensions();
    const { x, y } = point;
    const radius = magnifierSize / boardWidth / 2.6;
    const zoomBox = `${x - radius} ${y - radius} ${radius * 2} ${radius * 2}`;
    const crosshair = radius * 0.15;
    const dart = scoringDartAt(point);
    const landing = dart?.input.landing;
    return (
        <View testID="dartboard-magnifier" style={[
            styles.magnifier,
            { [corner.horizontal]: 8, [corner.vertical]: 8 },
            { backgroundColor: theme.surface, borderColor: theme.accent },
        ]}>
            <Svg width={magnifierSize} height={magnifierSize} viewBox={zoomBox}>
                <BoardFace recommendationTarget={recommendationTarget} />
                <LandingDots markers={markers} magnified />
                <G pointerEvents="none" stroke={boardColors.black} strokeWidth={radius * 0.078}>
                    <Line x1={x - crosshair} y1={y} x2={x + crosshair} y2={y} />
                    <Line x1={x} y1={y - crosshair} x2={x} y2={y + crosshair} />
                </G>
                <G pointerEvents="none" stroke={boardColors.cream} strokeWidth={radius * 0.035}>
                    <Line x1={x - crosshair} y1={y} x2={x + crosshair} y2={y} />
                    <Line x1={x} y1={y - crosshair} x2={x} y2={y + crosshair} />
                </G>
            </Svg>
            <Text testID="dartboard-precision-preview" accessibilityLiveRegion="polite" numberOfLines={1}
                style={[styles.preview, { color: theme.foreground, height: Math.ceil(18 * fontScale) + 8 }]}>
                {landing ? `${landingLabel(landing)} · ${getLandingScore(landing)}` : 'No score'}
            </Text>
        </View>
    );
}

type AssistedSelection = NonNullable<ReturnType<typeof assistedSelectionAt>> & { submit: SubmitBoardDart };
const magnifierSize = 110;

function AssistedChooser({ selection, onCancel, onChoose }: {
    selection: AssistedSelection;
    onCancel: () => void;
    onChoose: (dart: Parameters<SubmitBoardDart>[0]) => void;
}) {
    const theme = useAppTheme();
    const heading = useRef<React.ElementRef<typeof Text>>(null);
    const cancel = useRef<React.ElementRef<typeof Pressable>>(null);
    return (
        <Modal transparent statusBarTranslucent navigationBarTranslucent animationType="none" onRequestClose={onCancel}
            onShow={() => {
                if (Platform.OS === 'web') {
                    requestAnimationFrame(() => cancel.current?.focus());
                    return;
                }
                const node = findNodeHandle(heading.current);
                if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
            }}>
            <View style={styles.modal}>
                <View aria-hidden style={StyleSheet.absoluteFill}
                    onPointerDown={Platform.OS === 'web' ? event => event.preventDefault() : undefined} />
                <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.sheetArea}>
                    <View testID="dartboard-assisted-panel" accessibilityViewIsModal onAccessibilityEscape={onCancel}
                        style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                        <View style={styles.assistedHeader}>
                            <Text ref={heading} accessible accessibilityRole="header"
                                style={[styles.assistedTitle, { color: theme.foreground }]}>{selection.title}</Text>
                            <Pressable ref={cancel} accessibilityRole="button" accessibilityLabel="Cancel" onPress={onCancel}
                                style={[styles.cancel, { backgroundColor: theme.surfaceRaised }]}>
                                <Text style={{ color: theme.foreground }}>Cancel</Text>
                            </Pressable>
                        </View>
                        <View style={styles.controls}>
                            {selection.options.map(({ label, dart }) => {
                                const score = getLandingScore(dart.input.landing);
                                return (
                                    <Pressable key={label} accessibilityRole="button"
                                        accessibilityLabel={`${label}, ${score} points`}
                                        onPress={() => onChoose(dart)}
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
                </SafeAreaView>
            </View>
        </Modal>
    );
}

export default function VisualDartboard({
    markers: acceptedMarkers, disabled, mode, selectionKey, beginSelection, onSelectingChange,
    size, viewport, showInstructions = true, recommendationTarget,
}: Props) {
    const theme = useAppTheme();
    const window = useWindowDimensions();
    const [boardWidth, setBoardWidth] = useState(0);
    const [preview, setPreview] = useState<PrecisionPreview | null>(null);
    const precisionRef = useRef<PrecisionGesture | null>(null);
    const [assisted, setAssisted] = useState<AssistedSelection | null>(null);
    const assistedRef = useRef<AssistedSelection | null>(null);
    // Web uses only pointer events so compatibility mouse events cannot resubmit a touch.
    const pressSubmission = useRef<{ submit: SubmitBoardDart; pointerId: number | string } | null>(null);
    const precisionSubmission = useRef<SubmitBoardDart | null>(null);
    useLayoutEffect(() => {
        setPreview(null);
        setAssisted(null);
        return () => {
            pressSubmission.current = null;
            precisionSubmission.current = null;
            assistedRef.current = null;
            if (precisionRef.current) onSelectingChange?.(false);
            precisionRef.current = null;
        };
    }, [disabled, mode, onSelectingChange, selectionKey]);
    useLayoutEffect(() => {
        if (!precisionRef.current) return;
        precisionRef.current = null;
        precisionSubmission.current = null;
        setPreview(null);
        onSelectingChange?.(false);
    }, [boardWidth, size, viewport?.width, viewport?.height, window.width, window.height, onSelectingChange]);

    const selection = acceptedMarkers[acceptedMarkers.length - 1]?.selection;
    const lastLanding = selection && scoringDartAt(selection)?.input.landing;
    const region = selection?.region;
    const highlightedWedge = lastLanding?.kind === 'number'
        ? wedges.find(wedge => wedge.segment === lastLanding.segment && wedge.region === region)
        : undefined;
    const highlightedBull = region === 'bullseye' ? bullseye : region === 'outer-bull' ? outerBull : undefined;
    const previousBadges = useRef<readonly PlacedDart[]>([]);
    const markers = placeDartBadges(acceptedMarkers, recommendationTarget, previousBadges.current);
    useLayoutEffect(() => { previousBadges.current = markers; });
    const outlineOverlaps = lastLanding && recommendationTarget && (
        recommendationTarget.kind === 'any-ring'
            ? lastLanding.kind === 'number' && lastLanding.segment === recommendationTarget.segment
            : lastLanding.kind === recommendationTarget.kind && lastLanding.multiplier === recommendationTarget.multiplier
                && (lastLanding.kind === 'bull' || (recommendationTarget.kind === 'number' && lastLanding.segment === recommendationTarget.segment))
    );

    function selectDart(point: DartboardPoint) {
        const press = pressSubmission.current;
        pressSubmission.current = null;
        if (!press || disabled) return;
        const { submit } = press;
        if (mode === 'assisted') {
            const selection = assistedSelectionAt(point);
            if (selection) {
                const choice = { ...selection, submit };
                assistedRef.current = choice;
                setAssisted(choice);
            }
        } else {
            const dart = scoringDartAt(point);
            if (dart) submit(dart);
        }
    }

    function handlePrecision(event: PrecisionEvent) {
        const previous = precisionRef.current;
        if (disabled && event.kind === 'start') return false;
        const { gesture, dart } = updatePrecisionGesture(previous, event);
        if (gesture === previous) return false;
        if (!previous && gesture) {
            precisionSubmission.current = beginSelection();
            if (!precisionSubmission.current) return false;
        }
        precisionRef.current = gesture;
        setPreview(current => gesture ? {
            point: gesture.point,
            corner: current?.corner ?? magnifierCorner(gesture.point),
        } : null);
        if (Boolean(previous) !== Boolean(gesture)) onSelectingChange?.(Boolean(gesture));
        if (!gesture) {
            const submit = precisionSubmission.current;
            precisionSubmission.current = null;
            if (dart) submit?.(dart);
        }
        return true;
    }

    function clearPending() {
        handlePrecision({ kind: 'cancel' });
        assistedRef.current = null;
        setAssisted(null);
    }

    return (
        <View style={[styles.layout, size !== undefined && { width: size }]}>
            <View style={styles.board} onLayout={event => setBoardWidth(event.nativeEvent.layout.width)}>
                <Svg width="100%" height="100%" viewBox={viewBox}>
                    <BoardFace recommendationTarget={recommendationTarget} />
                    {!outlineOverlaps && (highlightedWedge || highlightedBull) && (
                        <G testID="dartboard-highlight" fill="none" pointerEvents="none" aria-hidden>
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
                    <G pointerEvents="none" aria-hidden>
                        {markers.map(({ index, selection: point, badge }) => {
                            const length = Math.hypot(badge.x - point.x, badge.y - point.y);
                            if (length <= markerBadgeRadius + 0.012) return null;
                            const dx = (badge.x - point.x) / length, dy = (badge.y - point.y) / length;
                            const line = { x1: point.x + dx * 0.012, y1: point.y + dy * 0.012,
                                x2: badge.x - dx * markerBadgeRadius, y2: badge.y - dy * markerBadgeRadius };
                            return (
                                <G key={index} strokeLinecap="round">
                                    <Line {...line} stroke={markerInk} strokeWidth={0.011} />
                                    <Line {...line} stroke={markerPaper} strokeWidth={0.0045} />
                                </G>
                            );
                        })}
                        <LandingDots markers={acceptedMarkers} />
                        {markers.map(({ index, badge }) => (
                            <G key={index} testID={`dartboard-marker-${index + 1}`}>
                                <Circle cx={badge.x} cy={badge.y} r={markerBadgeRadius}
                                    fill={markerInk} stroke={markerPaper} strokeWidth={0.006} />
                                <BoardText x={badge.x} y={badge.y} size={0.074} weight="800" fill={markerPaper}>{index + 1}</BoardText>
                            </G>
                        ))}
                    </G>
                </Svg>
                {preview && boardWidth > 0 && <DartboardMagnifier {...preview} boardWidth={boardWidth} recommendationTarget={recommendationTarget} markers={acceptedMarkers} />}
                {mode === 'precision' ? (
                    <DartboardPrecisionSurface disabled={disabled} width={boardWidth} onGesture={handlePrecision} />
                ) : (
                    <View testID="dartboard-target" accessibilityLabel="Dartboard"
                        accessibilityHint={mode === 'assisted' ? 'Tap a sector or bull to choose a score' : 'Select a scoring area'}
                        aria-disabled={disabled} tabIndex={Platform.OS === 'web' && mode === 'assisted' ? 0 : undefined}
                        onStartShouldSetResponder={Platform.OS === 'web' ? undefined : () => !disabled && boardWidth > 0}
                        onResponderGrant={Platform.OS === 'web' ? undefined : event => {
                            const submit = beginSelection();
                            pressSubmission.current = submit ? { submit, pointerId: event.nativeEvent.identifier } : null;
                        }}
                        onResponderStart={Platform.OS === 'web' ? undefined : event => {
                            if (event.nativeEvent.touches.length > 1) pressSubmission.current = null;
                        }}
                        onResponderRelease={Platform.OS === 'web' ? undefined : event => {
                            const { locationX, locationY, identifier } = event.nativeEvent;
                            if (pressSubmission.current?.pointerId !== identifier) return;
                            selectDart(normalizeDartboardPoint(locationX, locationY, boardWidth));
                        }}
                        onResponderTerminate={Platform.OS === 'web' ? undefined : () => { pressSubmission.current = null; }}
                        onPointerDown={Platform.OS === 'web' ? event => {
                            const { isPrimary, button, pointerId } = event.nativeEvent;
                            if (isPrimary && button === 0 && !disabled && !pressSubmission.current) {
                                const submit = beginSelection();
                                if (submit) pressSubmission.current = { submit, pointerId };
                            }
                        } : undefined}
                        onPointerUp={Platform.OS === 'web' ? event => {
                            const { pointerId, clientX, clientY } = event.nativeEvent;
                            if (pressSubmission.current?.pointerId !== pointerId) return;
                            const bounds = (event.currentTarget as unknown as HTMLElement).getBoundingClientRect();
                            selectDart(normalizeDartboardPoint(clientX - bounds.left, clientY - bounds.top, bounds.width));
                        } : undefined}
                        onPointerCancel={Platform.OS === 'web' ? event => {
                            if (pressSubmission.current?.pointerId === event.nativeEvent.pointerId) pressSubmission.current = null;
                        } : undefined}
                        onPointerLeave={Platform.OS === 'web' ? event => {
                            if (pressSubmission.current?.pointerId === event.nativeEvent.pointerId) pressSubmission.current = null;
                        } : undefined}
                        style={StyleSheet.absoluteFill} />
                )}
            </View>
            {showInstructions && (
                <Text style={[styles.status, { color: theme.muted }]} accessibilityLiveRegion="polite">
                    {disabled ? 'Visit complete' : mode === 'precision' ? 'Hold and drag to aim. Release to score.'
                        : mode === 'assisted' ? 'Tap a sector or bull to choose a score.' : 'Select a scoring area or record a miss.'}
                </Text>
            )}
            {assisted && !disabled && (
                <AssistedChooser selection={assisted} onCancel={clearPending} onChoose={dart => {
                    if (assistedRef.current !== assisted) return;
                    clearPending();
                    assisted.submit(dart);
                }} />
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    layout: {
        width: '100%', maxWidth: 520, alignSelf: 'center', gap: 6,
    },
    board: { width: '100%', maxWidth: 520, aspectRatio: 1 },
    magnifier: { position: 'absolute', borderWidth: 2, borderRadius: 12, overflow: 'hidden', width: magnifierSize + 4, pointerEvents: 'none' },
    preview: { textAlign: 'center', fontSize: 12, fontWeight: '700', padding: 4 },
    status: { fontSize: 13 },
    modal: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.32)' },
    sheetArea: { width: '100%', maxWidth: 520, alignSelf: 'center', padding: 8 },
    sheet: { borderWidth: 1, borderRadius: 12, padding: 8, gap: 6 },
    assistedHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
    assistedTitle: { flexShrink: 1, fontSize: 13, fontWeight: '700' },
    cancel: { minHeight: 44, minWidth: 64, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
    option: { flex: 1, minWidth: 0, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 8 },
    optionScore: { fontSize: 18, fontWeight: '800' },
    controls: { flexDirection: 'row', gap: 6 },
});
