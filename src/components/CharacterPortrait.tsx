import { useEffect, useRef } from 'react';
import { bodyFrontX, bodySideX } from '../engine/cast';
import { Pen } from '../engine/toonbase';
import type { CharacterOutfit } from '../shared/types';

interface CharacterPortraitProps {
  outfit: CharacterOutfit;
  seed?: number;
  expression?: string;
  size?: number;
  className?: string;
  view?: 'front' | 'side';
}

export function CharacterPortrait({
  outfit,
  seed = 3,
  expression = 'calm',
  size = 84,
  className = '',
  view = 'front',
}: CharacterPortraitProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const w = 180;
    const h = 280;
    cv.width = w;
    cv.height = h;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.scale(w / 600, h / 1000);
    if (view === 'side') {
      bodySideX(new Pen(g), outfit, {
        mode: 'stand',
        expr: expression,
        seed,
        light: -2.2,
      });
    } else {
      bodyFrontX(new Pen(g), outfit, {
        mode: 'stand',
        expr: expression,
        seed,
        light: -2.2,
      });
    }
  }, [outfit, seed, expression, view]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: Math.round(size * 1.55) }}
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    />
  );
}
