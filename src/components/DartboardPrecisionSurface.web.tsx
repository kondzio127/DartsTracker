import React from 'react';
import { normalizeDartboardPoint } from '../engine/dartboardSelection';
import type { PrecisionSurfaceProps } from './DartboardPrecisionSurface';

export default function DartboardPrecisionSurface({ disabled, onGesture }: PrecisionSurfaceProps) {
    function send(kind: 'start' | 'move' | 'release', event: React.PointerEvent<HTMLDivElement>) {
        const bounds = event.currentTarget.getBoundingClientRect();
        return onGesture({
            kind,
            pointerId: event.pointerId,
            point: normalizeDartboardPoint(event.clientX - bounds.left, event.clientY - bounds.top, bounds.width),
        });
    }

    return (
        <div
            role="img"
            aria-label="Dartboard"
            data-testid="dartboard-target"
            style={{
                position: 'absolute', inset: 0, clipPath: 'circle(50%)',
                touchAction: disabled ? 'auto' : 'none', cursor: disabled ? 'default' : 'crosshair',
            }}
            onContextMenu={event => { if (!disabled) event.preventDefault(); }}
            onPointerDown={event => {
                if (!disabled && event.isPrimary && event.button === 0 && send('start', event)) {
                    event.currentTarget.setPointerCapture(event.pointerId);
                }
            }}
            onPointerMove={event => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) send('move', event);
            }}
            onPointerUp={event => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) send('release', event);
            }}
            onPointerCancel={event => onGesture({ kind: 'cancel', pointerId: event.pointerId })}
            onLostPointerCapture={event => onGesture({ kind: 'cancel', pointerId: event.pointerId })}
        />
    );
}
