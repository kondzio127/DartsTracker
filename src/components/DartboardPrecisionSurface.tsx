import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { GestureResponderEvent } from 'react-native';
import { normalizeDartboardPoint } from '../engine/dartboardSelection';
import type { PrecisionEvent } from '../engine/dartboardSelection';

export type PrecisionSurfaceProps = {
    width: number;
    disabled: boolean;
    onGesture: (event: PrecisionEvent) => boolean;
};

export default function DartboardPrecisionSurface({ width, disabled, onGesture }: PrecisionSurfaceProps) {
    function send(kind: 'start' | 'move' | 'release', event: GestureResponderEvent) {
        const { identifier, locationX, locationY } = event.nativeEvent;
        onGesture({ kind, pointerId: identifier, point: normalizeDartboardPoint(locationX, locationY, width) });
    }

    return (
        <View
            style={StyleSheet.absoluteFill}
            testID="dartboard-target"
            accessibilityLabel="Dartboard"
            accessibilityHint="Drag to aim and release to record"
            onStartShouldSetResponder={() => !disabled && width > 0}
            onResponderGrant={event => send('start', event)}
            onResponderStart={event => {
                if (event.nativeEvent.touches.length > 1) onGesture({ kind: 'cancel' });
            }}
            onResponderMove={event => send('move', event)}
            onResponderRelease={event => send('release', event)}
            onResponderTerminate={() => onGesture({ kind: 'cancel' })}
            onResponderTerminationRequest={() => false}
        />
    );
}
