import React, { useEffect, useRef } from 'react';

type Palette = {
  orbs: [string, string, string];
  particle: string;
  link: string;
};

const PALETTES: Record<string, Palette> = {
  nebula: {
    orbs: ['rgba(52, 245, 197, 0.16)', 'rgba(56, 189, 248, 0.14)', 'rgba(167, 139, 250, 0.14)'],
    particle: 'rgba(186, 250, 236, 0.55)',
    link: 'rgba(56, 189, 248, 0.11)',
  },
  sakura: {
    orbs: ['rgba(251, 113, 133, 0.18)', 'rgba(251, 191, 36, 0.13)', 'rgba(192, 132, 252, 0.15)'],
    particle: 'rgba(254, 215, 226, 0.55)',
    link: 'rgba(251, 113, 133, 0.12)',
  },
  cyber: {
    orbs: ['rgba(34, 211, 238, 0.18)', 'rgba(244, 63, 94, 0.15)', 'rgba(168, 85, 247, 0.17)'],
    particle: 'rgba(165, 243, 252, 0.62)',
    link: 'rgba(192, 132, 252, 0.14)',
  },
  porcelain: {
    orbs: ['rgba(15, 118, 110, 0.10)', 'rgba(217, 119, 6, 0.09)', 'rgba(99, 102, 241, 0.07)'],
    particle: 'rgba(15, 118, 110, 0.25)',
    link: 'rgba(15, 118, 110, 0.06)',
  },
};

export function AmbientCanvas({
  theme,
  tod,
  enabled = true,
}: {
  theme: string;
  tod: string;
  enabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resolvedKey =
      theme === 'auto'
        ? tod === 'night'
          ? 'nebula'
          : tod === 'dusk'
            ? 'sakura'
            : 'porcelain'
        : PALETTES[theme]
          ? theme
          : 'nebula';
    const palette = PALETTES[resolvedKey];

    let width = 0;
    let height = 0;
    let rafId = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const particleCount = 42;
    const particles = Array.from({ length: particleCount }, (_, i) => ({
      x: ((i * 97) % 100) / 100 * width,
      y: ((i * 53 + 17) % 100) / 100 * height,
      vx: (((i % 7) - 3) * 0.07) || 0.08,
      vy: (((i % 5) - 2) * 0.06) || -0.05,
      r: 1.1 + (i % 4) * 0.65,
      phase: i * 0.65,
    }));

    const orbs = [
      { bx: 0.16, by: 0.18, r: 340, sx: 0.00022, sy: 0.00017, color: palette.orbs[0] },
      { bx: 0.82, by: 0.24, r: 310, sx: -0.00018, sy: 0.00023, color: palette.orbs[1] },
      { bx: 0.52, by: 0.84, r: 360, sx: 0.00015, sy: -0.00019, color: palette.orbs[2] },
    ];

    const render = (now: number) => {
      if (!document.hidden) {
        ctx.clearRect(0, 0, width, height);

        for (const orb of orbs) {
          const cx = width * orb.bx + Math.sin(now * orb.sx) * 72;
          const cy = height * orb.by + Math.cos(now * orb.sy) * 56;
          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, orb.r);
          grad.addColorStop(0, orb.color);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, orb.r, 0, Math.PI * 2);
          ctx.fill();
        }

        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.x += p.vx;
          p.y += p.vy;
          if (p.x < -10) p.x = width + 10;
          if (p.x > width + 10) p.x = -10;
          if (p.y < -10) p.y = height + 10;
          if (p.y > height + 10) p.y = -10;

          const twinkle = 0.45 + 0.55 * Math.sin(now * 0.0018 + p.phase);
          ctx.globalAlpha = twinkle;
          ctx.fillStyle = palette.particle;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();

          for (let j = i + 1; j < particles.length; j++) {
            const q = particles[j];
            const dx = p.x - q.x;
            const dy = p.y - q.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < 15000) {
              ctx.globalAlpha = (1 - distSq / 15000) * 0.7;
              ctx.strokeStyle = palette.link;
              ctx.lineWidth = 0.8;
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(q.x, q.y);
              ctx.stroke();
            }
          }
        }
        ctx.globalAlpha = 1;
      }
      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.removeEventListener('resize', resize);
      window.cancelAnimationFrame(rafId);
    };
  }, [theme, tod, enabled]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} className="ambient-canvas" aria-hidden="true" />;
}
