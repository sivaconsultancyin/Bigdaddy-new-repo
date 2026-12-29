import React, { useRef, useEffect } from 'react';

interface AviatorCanvasProps {
  status: 'WAITING' | 'RUNNING' | 'CRASHED' | 'SETTLED';
  multiplier: number;
  waitingEndsAt?: number | null;
  getServerNow?: () => number;
}

const LOGICAL_WIDTH = 600;
const LOGICAL_HEIGHT = 315;

interface BlastParticle {
  kind: 'fire' | 'spark' | 'smoke';
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
}

export const AviatorCanvas: React.FC<AviatorCanvasProps> = ({
  status,
  multiplier,
  waitingEndsAt,
  getServerNow,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const statusRef = useRef(status);
  const multiplierRef = useRef(multiplier);
  const waitingEndsAtRef = useRef(waitingEndsAt);
  const getServerNowRef = useRef(getServerNow);
  const isCrashResult = status === 'CRASHED' || status === 'SETTLED';
  statusRef.current = status;
  multiplierRef.current = multiplier;
  waitingEndsAtRef.current = waitingEndsAt;
  getServerNowRef.current = getServerNow;

  const lastStatusRef = useRef<string>(status);
  const renderMultRef = useRef<number>(multiplier);
  const planePosRef = useRef<{ x: number; y: number; angle: number }>({ x: 56, y: 277, angle: -0.06 });
  const crashOriginRef = useRef<{
    x: number;
    y: number;
    angle: number;
    controlX: number;
    controlY: number;
    startX: number;
    startY: number;
  }>({
    x: 56,
    y: 277,
    angle: -0.15,
    controlX: 36,
    controlY: 294,
    startX: 18,
    startY: 299,
  });
  const crashFlyTimeRef = useRef<number>(0);
  const blastParticlesRef = useRef<BlastParticle[]>([]);
  const fireEmitAccRef = useRef<number>(0);
  const hoverClockRef = useRef<number>(0);
  const sunAngleRef = useRef<number>(0);
  const dotScrollRef = useRef<number>(0);
  const planeDomRef = useRef<HTMLDivElement | null>(null);
  const waitBarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(LOGICAL_WIDTH * dpr);
    canvas.height = Math.round(LOGICAL_HEIGHT * dpr);

    let animationFrameId: number;
    let lastNow = performance.now();

    const syncSvgPlaneOverlay = (x: number, y: number, angleRad: number, opacity: number) => {
      const el = planeDomRef.current;
      if (!el) return;
      if (opacity <= 0.01) {
        el.style.opacity = '0';
        return;
      }
      const cw = canvas.clientWidth || LOGICAL_WIDTH;
      const ch = canvas.clientHeight || LOGICAL_HEIGHT;
      const coverScale = Math.max(cw / LOGICAL_WIDTH, ch / LOGICAL_HEIGHT);
      const offsetX = (cw - LOGICAL_WIDTH * coverScale) / 2;
      const offsetY = (ch - LOGICAL_HEIGHT * coverScale) / 2;
      const domX = offsetX + x * coverScale;
      const domY = offsetY + y * coverScale;
      const deg = (angleRad * 180) / Math.PI;
      el.style.opacity = opacity.toFixed(3);
      el.style.transform = `translate3d(${domX.toFixed(2)}px, ${domY.toFixed(2)}px, 0) translate(-50%, -50%) rotate(${deg.toFixed(2)}deg)`;
    };

    const render = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      const currentStatus = statusRef.current;
      const targetMultiplier = multiplierRef.current;
      const currentIsCrashResult = currentStatus === 'CRASHED' || currentStatus === 'SETTLED';

      const axisPadLeft = 18;
      const axisPadBottom = LOGICAL_HEIGHT - 16;
      const startX = axisPadLeft;
      const startY = axisPadBottom;
      const restPlaneX = 56;
      const restPlaneY = startY - 22;
      const maxEndX = LOGICAL_WIDTH - 82;
      const maxEndY = 58;

      if (currentIsCrashResult && lastStatusRef.current !== 'CRASHED' && lastStatusRef.current !== 'SETTLED') {
        const cur = planePosRef.current;
        crashOriginRef.current = {
          x: cur.x,
          y: cur.y,
          angle: cur.angle,
          controlX: startX + (cur.x - startX) * 0.55,
          controlY: startY - (startY - cur.y) * 0.14,
          startX,
          startY,
        };
        crashFlyTimeRef.current = 0;
        fireEmitAccRef.current = 0;

        // Seed dramatic engine blast explosion right at the engine cowling
        const engX = cur.x + Math.cos(cur.angle) * 18;
        const engY = cur.y + Math.sin(cur.angle) * 18;
        const seeded: BlastParticle[] = [];
        const fireColors = ['#ffffff', '#fde047', '#fb923c', '#f97316', '#ef4444', '#dc2626'];
        for (let i = 0; i < 34; i++) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 45 + Math.random() * 190;
          seeded.push({
            kind: i % 3 === 0 ? 'spark' : 'fire',
            x: engX,
            y: engY,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd,
            size: i % 3 === 0 ? 2 + Math.random() * 2.5 : 6 + Math.random() * 12,
            life: 0,
            maxLife: i % 3 === 0 ? 0.45 + Math.random() * 0.35 : 0.32 + Math.random() * 0.3,
            color: fireColors[Math.floor(Math.random() * fireColors.length)],
          });
        }
        for (let i = 0; i < 14; i++) {
          const ang = Math.random() * Math.PI * 2;
          const spd = 25 + Math.random() * 90;
          seeded.push({
            kind: 'smoke',
            x: engX,
            y: engY,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 15,
            size: 9 + Math.random() * 11,
            life: 0,
            maxLife: 0.6 + Math.random() * 0.4,
            color: '#52525b',
          });
        }
        blastParticlesRef.current = seeded;
      } else if (currentStatus === 'WAITING') {
        crashFlyTimeRef.current = 0;
        blastParticlesRef.current = [];
        fireEmitAccRef.current = 0;
        hoverClockRef.current = 0;
        renderMultRef.current = 1.0;
      }
      lastStatusRef.current = currentStatus;

      // Sub-frame smooth multiplier filter inside RAF for jitter-free curve progression
      if (currentStatus === 'RUNNING') {
        const blend = 1 - Math.exp(-dtSec * 22);
        renderMultRef.current += (targetMultiplier - renderMultRef.current) * blend;
      } else if (currentIsCrashResult) {
        renderMultRef.current = targetMultiplier;
      }
      const smoothMultiplier = Math.max(1.0, renderMultRef.current);

      // Update 60fps GPU-composited waiting progress bar (server-clock aligned)
      if (currentStatus === 'WAITING' && waitBarRef.current) {
        const endsAt = waitingEndsAtRef.current;
        const nowMs = getServerNowRef.current ? getServerNowRef.current() : Date.now();
        const remMs = endsAt ? Math.max(0, endsAt - nowMs) : 5000;
        const ratio = Math.max(0.02, Math.min(1, remMs / 5000));
        waitBarRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
      }

      const width = LOGICAL_WIDTH;
      const height = LOGICAL_HEIGHT;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // 1. Black background with smooth rotating dark-red sunburst rays from center
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#050507';
      ctx.fillRect(0, 0, width, height);

      sunAngleRef.current += (currentStatus === 'RUNNING' ? 0.13 : 0.04) * dtSec;
      const cx = width / 2;
      const cy = height / 2;
      const rayRadius = Math.hypot(width, height);
      const rayCount = 24;
      const wedgeStep = (Math.PI * 2) / rayCount;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(sunAngleRef.current);
      for (let i = 0; i < rayCount; i++) {
        if (i % 2 === 0) {
          const a0 = i * wedgeStep;
          const a1 = a0 + wedgeStep * 0.52;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a0) * rayRadius, Math.sin(a0) * rayRadius);
          ctx.lineTo(Math.cos(a1) * rayRadius, Math.sin(a1) * rayRadius);
          ctx.closePath();
          ctx.fillStyle = 'rgba(127, 29, 29, 0.22)';
          ctx.fill();
        }
      }
      ctx.restore();

      const centerGlow = ctx.createRadialGradient(cx, cy, 12, cx, cy, width * 0.62);
      centerGlow.addColorStop(0, 'rgba(153, 27, 27, 0.22)');
      centerGlow.addColorStop(0.55, 'rgba(69, 10, 10, 0.14)');
      centerGlow.addColorStop(1, 'rgba(5, 5, 7, 0.72)');
      ctx.fillStyle = centerGlow;
      ctx.fillRect(0, 0, width, height);

      // 2. Dotted dots along X-axis and Y-axis (dtSec time-based)
      if (currentStatus === 'RUNNING') {
        const scrollRate = Math.min(54 + (smoothMultiplier - 1) * 20, 210);
        dotScrollRef.current += scrollRate * dtSec;
      }

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(axisPadLeft, 12);
      ctx.lineTo(axisPadLeft, axisPadBottom);
      ctx.lineTo(width - 12, axisPadBottom);
      ctx.stroke();

      const yDotSpacing = 28;
      const yOffset = currentStatus === 'RUNNING' ? dotScrollRef.current % yDotSpacing : 0;
      for (let y = axisPadBottom - 16 + yOffset; y >= 18; y -= yDotSpacing) {
        if (y <= axisPadBottom - 6) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.44)';
          ctx.beginPath();
          ctx.arc(axisPadLeft - 7, y, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      const xDotSpacing = 44;
      const xOffset = currentStatus === 'RUNNING' ? dotScrollRef.current % xDotSpacing : 0;
      for (let x = axisPadLeft + 24 - xOffset; x <= width - 16; x += xDotSpacing) {
        if (x >= axisPadLeft + 8) {
          ctx.fillStyle = 'rgba(148, 163, 184, 0.5)';
          ctx.beginPath();
          ctx.arc(x, axisPadBottom + 8, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (currentStatus === 'RUNNING') {
        hoverClockRef.current += dtSec;
        const tHover = hoverClockRef.current;
        const norm = Math.min(Math.max((smoothMultiplier - 1.0) / 5.5, 0), 1.0);
        const easedX = 1 - Math.pow(1 - norm, 1.85);
        const easedY = 1 - Math.pow(1 - norm, 1.55);

        // Ramp in up-and-down oscillation smoothly right from flight start (0.35s liftoff envelope)
        const rawLiftoff = Math.min(Math.max(tHover / 0.35, 0), 1);
        const liftoffBlend = rawLiftoff * rawLiftoff * (3 - 2 * rawLiftoff);
        const bobAmplitudeY = 9 + 5 * norm;
        const bobOffsetY =
          (Math.sin(tHover * 3.1) * bobAmplitudeY + Math.sin(tHover * 1.7) * 2.5) * liftoffBlend;
        const bobOffsetX = Math.cos(tHover * 1.9) * (3 + 2.5 * norm) * liftoffBlend;

        const currentX = restPlaneX + (maxEndX - restPlaneX) * easedX + bobOffsetX;
        const rawY = restPlaneY - (restPlaneY - maxEndY) * easedY + bobOffsetY;
        const currentY = Math.min(startY - 14, Math.max(34, rawY));

        const controlX = startX + (currentX - startX) * 0.55;
        const controlY = startY - (startY - currentY) * 0.14;

        const baseAngle = -0.16 - 0.12 * (1 - norm * 0.55);
        const bobAngle = Math.cos(tHover * 3.1) * 0.085 * liftoffBlend;
        const climbAngle = baseAngle + bobAngle;

        planePosRef.current = { x: currentX, y: currentY, angle: climbAngle };

        // Translucent red gradient area under the curve
        const fillGrad = ctx.createLinearGradient(0, currentY, 0, startY);
        fillGrad.addColorStop(0, 'rgba(225, 29, 72, 0.42)');
        fillGrad.addColorStop(0.65, 'rgba(190, 18, 60, 0.18)');
        fillGrad.addColorStop(1, 'rgba(136, 19, 55, 0.02)');

        ctx.fillStyle = fillGrad;
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(controlX, controlY, currentX, currentY);
        ctx.lineTo(currentX, startY);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.quadraticCurveTo(controlX, controlY, currentX, currentY);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.shadowColor = 'rgba(239, 68, 68, 0.85)';
        ctx.shadowBlur = 10;
        ctx.stroke();
        ctx.shadowBlur = 0;

        syncSvgPlaneOverlay(currentX, currentY, climbAngle, 1);
      } else if (currentIsCrashResult) {
        crashFlyTimeRef.current += dtSec;
        const t = crashFlyTimeRef.current;
        const origin = crashOriginRef.current;

        // Smooth fade-out of the last flight trail on crash
        const trailAlpha = Math.max(0, 1 - t * 2.5);
        if (trailAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = trailAlpha;
          const fillGrad = ctx.createLinearGradient(0, origin.y, 0, origin.startY);
          fillGrad.addColorStop(0, 'rgba(225, 29, 72, 0.35)');
          fillGrad.addColorStop(1, 'rgba(136, 19, 55, 0.0)');
          ctx.fillStyle = fillGrad;
          ctx.beginPath();
          ctx.moveTo(origin.startX, origin.startY);
          ctx.quadraticCurveTo(origin.controlX, origin.controlY, origin.x, origin.y);
          ctx.lineTo(origin.x, origin.startY);
          ctx.closePath();
          ctx.fill();

          ctx.beginPath();
          ctx.moveTo(origin.startX, origin.startY);
          ctx.quadraticCurveTo(origin.controlX, origin.controlY, origin.x, origin.y);
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 3.5;
          ctx.stroke();
          ctx.restore();
        }

        // Blast origin at engine position when explosion triggers
        const blastX = origin.x + Math.cos(origin.angle) * 18;
        const blastY = origin.y + Math.sin(origin.angle) * 18;

        // 1. Expanding explosion shockwaves + radial fireball flash
        if (t < 0.55) {
          const p = t / 0.55;
          const ringRadius = 10 + p * 85;
          const ringAlpha = Math.max(0, 1 - p);
          ctx.save();
          ctx.strokeStyle = `rgba(251, 146, 60, ${(ringAlpha * 0.9).toFixed(3)})`;
          ctx.lineWidth = Math.max(1, 5 * (1 - p));
          ctx.beginPath();
          ctx.arc(blastX, blastY, ringRadius, 0, Math.PI * 2);
          ctx.stroke();

          const innerRingRadius = 6 + p * 54;
          ctx.strokeStyle = `rgba(254, 240, 138, ${(ringAlpha * 0.85).toFixed(3)})`;
          ctx.lineWidth = Math.max(0.8, 3 * (1 - p));
          ctx.beginPath();
          ctx.arc(blastX, blastY, innerRingRadius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (t < 0.42) {
          const fp = t / 0.42;
          const fireballRadius = 16 + fp * 44;
          const fireAlpha = Math.max(0, 1 - fp * fp);
          const fireGrad = ctx.createRadialGradient(blastX, blastY, 2, blastX, blastY, fireballRadius);
          fireGrad.addColorStop(0, `rgba(255, 255, 255, ${fireAlpha.toFixed(3)})`);
          fireGrad.addColorStop(0.28, `rgba(253, 224, 71, ${(fireAlpha * 0.95).toFixed(3)})`);
          fireGrad.addColorStop(0.62, `rgba(249, 115, 22, ${(fireAlpha * 0.78).toFixed(3)})`);
          fireGrad.addColorStop(1, 'rgba(220, 38, 38, 0)');
          ctx.fillStyle = fireGrad;
          ctx.beginPath();
          ctx.arc(blastX, blastY, fireballRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Plane accelerates smoothly rightward off-screen while trailing engine fire
        const flyX = origin.x + t * 380 + t * t * 520;
        const flyY = origin.y - t * 85;
        const flyAngle = Math.max(origin.angle - t * 0.14, -0.24);
        const planeAlpha = flyX > width + 40 ? Math.max(0, 1 - (flyX - (width + 40)) / 80) : 1;
        syncSvgPlaneOverlay(flyX, flyY, flyAngle, planeAlpha);

        // Continuously spawn engine fire & smoke particles from the burning engine
        if (flyX < width + 60) {
          fireEmitAccRef.current += dtSec;
          const movingEngX = flyX + Math.cos(flyAngle) * 16;
          const movingEngY = flyY + Math.sin(flyAngle) * 16;
          const firePalette = ['#fef08a', '#fb923c', '#f97316', '#ef4444'];
          while (fireEmitAccRef.current >= 0.016) {
            fireEmitAccRef.current -= 0.016;
            const backAng = flyAngle + Math.PI + (Math.random() - 0.5) * 0.55;
            const jetSpd = 75 + Math.random() * 110;
            blastParticlesRef.current.push({
              kind: 'fire',
              x: movingEngX + (Math.random() - 0.5) * 4,
              y: movingEngY + (Math.random() - 0.5) * 4,
              vx: Math.cos(backAng) * jetSpd,
              vy: Math.sin(backAng) * jetSpd,
              size: 5 + Math.random() * 7,
              life: 0,
              maxLife: 0.24 + Math.random() * 0.18,
              color: firePalette[Math.floor(Math.random() * firePalette.length)],
            });
            if (Math.random() < 0.55) {
              blastParticlesRef.current.push({
                kind: 'smoke',
                x: movingEngX,
                y: movingEngY,
                vx: Math.cos(backAng) * (35 + Math.random() * 45),
                vy: Math.sin(backAng) * (35 + Math.random() * 45) - 12,
                size: 7 + Math.random() * 8,
                life: 0,
                maxLife: 0.45 + Math.random() * 0.25,
                color: '#71717a',
              });
            }
          }
        }

        // Update and draw all blast fire, spark & smoke particles
        const nextParticles: BlastParticle[] = [];
        for (const p of blastParticlesRef.current) {
          p.life += dtSec;
          if (p.life >= p.maxLife) continue;
          const lifeRatio = p.life / p.maxLife;
          const drag = Math.exp(-dtSec * (p.kind === 'smoke' ? 2.4 : 3.2));
          p.vx *= drag;
          p.vy *= drag;
          if (p.kind === 'spark') p.vy += 120 * dtSec;
          if (p.kind === 'smoke') p.vy -= 26 * dtSec;
          p.x += p.vx * dtSec;
          p.y += p.vy * dtSec;
          nextParticles.push(p);

          const alpha = Math.max(0, 1 - lifeRatio);
          ctx.save();
          if (p.kind === 'fire' || p.kind === 'spark') {
            ctx.globalCompositeOperation = 'lighter';
          }
          ctx.globalAlpha = p.kind === 'smoke' ? alpha * 0.45 : alpha;
          ctx.fillStyle = p.color;
          const radius =
            p.kind === 'smoke'
              ? p.size * (0.7 + lifeRatio * 1.1)
              : p.kind === 'fire'
              ? p.size * (1 - lifeRatio * 0.6)
              : p.size;
          ctx.beginPath();
          ctx.arc(p.x, p.y, Math.max(0.8, radius), 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        blastParticlesRef.current = nextParticles;
      } else {
        // WAITING state: subtle engine idle vibration on bottom-left runway
        const idleY = restPlaneY + Math.sin(now * 0.012) * 0.6;
        planePosRef.current = { x: restPlaneX, y: idleY, angle: -0.06 };
        syncSvgPlaneOverlay(restPlaneX, idleY, -0.06, 1);
      }

      animationFrameId = requestAnimationFrame(render);
    };

    animationFrameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  const getMultiplierGlowClass = () => {
    if (multiplier >= 10.0) {
      return 'drop-shadow-[0_0_24px_rgba(236,72,153,0.95)] drop-shadow-[0_0_48px_rgba(219,39,119,0.7)]';
    }
    if (multiplier >= 2.0) {
      return 'drop-shadow-[0_0_24px_rgba(168,85,247,0.95)] drop-shadow-[0_0_48px_rgba(147,51,234,0.65)]';
    }
    return 'drop-shadow-[0_0_22px_rgba(59,130,246,0.95)] drop-shadow-[0_0_44px_rgba(37,99,235,0.65)]';
  };

  return (
    <div className="relative w-full aspect-[16/8.6] max-h-[214px] min-h-[172px] bg-black rounded-xl overflow-hidden border border-zinc-800/90 shadow-lg flex items-center justify-center transition-colors duration-300">
      <canvas
        ref={canvasRef}
        width={600}
        height={315}
        className="w-full h-full object-cover"
      />

      {/* Inline SVG Red Single-Engine Propeller Plane synced with Canvas */}
      <div
        ref={planeDomRef}
        className="opacity-0 absolute top-0 left-0 pointer-events-none select-none will-change-transform drop-shadow-[0_6px_14px_rgba(225,29,72,0.5)]"
      >
        <svg
          viewBox="0 0 120 68"
          className="w-20 sm:w-24 h-auto overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="aviatorRedBody" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fb7185" />
              <stop offset="45%" stopColor="#e11d48" />
              <stop offset="100%" stopColor="#9f1239" />
            </linearGradient>
            <linearGradient id="aviatorCanopy" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#bae6fd" />
              <stop offset="100%" stopColor="#0284c7" />
            </linearGradient>
            <linearGradient id="aviatorFireOuter" x1="1" y1="0.5" x2="0" y2="0.5">
              <stop offset="0%" stopColor="#fef08a" />
              <stop offset="35%" stopColor="#fb923c" />
              <stop offset="80%" stopColor="#ef4444" />
              <stop offset="100%" stopColor="rgba(220,38,38,0)" />
            </linearGradient>
            <linearGradient id="aviatorFireInner" x1="1" y1="0.5" x2="0" y2="0.5">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="45%" stopColor="#fde047" />
              <stop offset="100%" stopColor="rgba(249,115,22,0)" />
            </linearGradient>
          </defs>

          {/* Fixed Vintage Landing Gear */}
          <g stroke="#94a3b8" strokeWidth="2.2" strokeLinecap="round">
            <line x1="69" y1="42" x2="73" y2="56" />
            <line x1="63" y1="42" x2="71" y2="56" />
            <line x1="20" y1="38" x2="17" y2="45" strokeWidth="1.6" />
          </g>
          <circle cx="73" cy="57.5" r="5.5" fill="#18181b" stroke="#334155" strokeWidth="1.2" />
          <circle cx="73" cy="57.5" r="2.2" fill="#e2e8f0" />
          <circle cx="17" cy="46" r="2.4" fill="#18181b" />

          {/* Far Upper Wing */}
          <path d="M56 26 L44 10 L69 11 L78 26 Z" fill="#9f1239" />

          {/* Tail Rudder & Horizontal Stabilizer */}
          <path d="M26 31 Q19 11 11 12 L9 32 Z" fill="#be123c" />
          <line x1="11" y1="22" x2="22" y2="22" stroke="#fbbf24" strokeWidth="2" strokeLinecap="round" />
          <ellipse cx="16" cy="34" rx="9" ry="3" fill="#881337" />

          {/* Red Fuselage */}
          <path
            d="M11 32 Q42 20 93 23 L95 43 Q42 46 11 37 Z"
            fill="url(#aviatorRedBody)"
            stroke="#881337"
            strokeWidth="0.8"
          />

          {/* Vintage Gold/Cream Racing Stripe */}
          <path d="M16 34.5 Q52 36 91 34" fill="none" stroke="#fde68a" strokeWidth="2.2" strokeLinecap="round" />

          {/* Cockpit Canopy & Pilot */}
          <path d="M57 25 A5 5 0 0 1 67 25 Z" fill="#0f172a" />
          <path d="M50 25 Q62 14 75 24 Z" fill="url(#aviatorCanopy)" opacity="0.9" />
          <path d="M50 25 Q62 14 75 24" fill="none" stroke="#f8fafc" strokeWidth="1.5" />
          <line x1="62" y1="19" x2="62" y2="25" stroke="#f8fafc" strokeWidth="1.4" />

          {/* Wing Strut */}
          <line x1="62" y1="25" x2="65" y2="12" stroke="#cbd5e1" strokeWidth="1.8" />

          {/* Foreground Cambered Wing */}
          <path d="M58 36 L46 53 L68 52 L77 37 Z" fill="#be123c" stroke="#9f1239" strokeWidth="0.8" />
          <line x1="48" y1="51" x2="67" y2="50" stroke="#fda4af" strokeWidth="1.3" strokeLinecap="round" />

          {/* Radial Engine Cowling & Nose Spinner */}
          <rect x="91" y="22.5" width="9" height="20.5" rx="3" fill="#e2e8f0" stroke="#64748b" strokeWidth="1" />
          <line x1="92" y1="23" x2="92" y2="42.5" stroke="#475569" strokeWidth="2" />
          <path d="M100 28 L108 32.5 L100 37 Z" fill="#fbbf24" stroke="#b45309" strokeWidth="0.8" />

          {/* Animated Engine Fire (subtle exhaust flame while flying; roaring cowling fire on blast/crash) */}
          {(status === 'RUNNING' || isCrashResult) && (
            <g transform={isCrashResult ? 'translate(91 33)' : 'translate(89 39)'}>
              <g>
                <animateTransform
                  attributeName="transform"
                  type="scale"
                  values={isCrashResult ? '1 1; 1.45 1.28; 0.9 0.85; 1.35 1.15; 1 1' : '0.85 0.9; 1.15 1.05; 0.95 1; 0.85 0.9'}
                  dur={isCrashResult ? '0.16s' : '0.24s'}
                  repeatCount="indefinite"
                />
                {isCrashResult ? (
                  <>
                    {/* Roaring Engine Fire Plumes */}
                    <path
                      d="M2 -9 C-18 -14 -36 -5 -52 0 C-36 5 -18 14 2 9 Z"
                      fill="url(#aviatorFireOuter)"
                    />
                    <path
                      d="M1 -4.5 C-12 -8 -24 -2 -34 0 C-24 2 -12 8 1 4.5 Z"
                      fill="url(#aviatorFireInner)"
                    />
                    <path
                      d="M0 -11 C-10 -17 -22 -14 -30 -9 C-18 -8 -9 -6 0 -7 Z"
                      fill="url(#aviatorFireOuter)"
                      opacity="0.85"
                    />
                  </>
                ) : (
                  <>
                    {/* Active Flight Exhaust Flame */}
                    <path
                      d="M0 -3 C-10 -5 -19 -2 -26 0 C-19 2 -10 5 0 3 Z"
                      fill="url(#aviatorFireOuter)"
                      opacity="0.82"
                    />
                    <path
                      d="M0 -1.6 C-7 -2.6 -13 -1 -17 0 C-13 1 -7 2.6 0 1.6 Z"
                      fill="url(#aviatorFireInner)"
                      opacity="0.9"
                    />
                  </>
                )}
              </g>
            </g>
          )}

          {/* Rotating Front Propeller (spins constantly) */}
          <g transform="translate(103 32.5) scale(0.32 1)">
            {status === 'RUNNING' && (
              <circle cx="0" cy="0" r="24" fill="rgba(241, 245, 249, 0.24)" />
            )}
            <g>
              <animateTransform
                attributeName="transform"
                type="rotate"
                from="0 0 0"
                to="360 0 0"
                dur={status === 'RUNNING' ? '0.12s' : '0.45s'}
                repeatCount="indefinite"
              />
              <rect x="-3" y="-25" width="6" height="50" rx="3" fill="#f8fafc" />
              <rect x="-3" y="-25" width="6" height="6" rx="2" fill="#facc15" />
              <rect x="-3" y="19" width="6" height="6" rx="2" fill="#facc15" />
              <circle cx="0" cy="0" r="3.8" fill="#fbbf24" stroke="#92400e" strokeWidth="1" />
            </g>
          </g>
        </svg>
      </div>

      {/* Center Display States */}
      <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none select-none px-4">
        {status === 'RUNNING' && (
          <div className="text-center">
            <span
              className={`font-mono tabular-nums text-5xl sm:text-6xl leading-none font-black tracking-tight text-white transition-[filter] duration-300 ease-out ${getMultiplierGlowClass()}`}
            >
              {multiplier.toFixed(2)}x
            </span>
          </div>
        )}

        {isCrashResult && (
          <div className="text-center">
            <div className="text-white font-extrabold text-xs sm:text-sm uppercase tracking-widest mb-1 drop-shadow">
              FLEW AWAY!
            </div>
            <span className="font-mono tabular-nums text-5xl sm:text-6xl leading-none font-black tracking-tight text-red-500 drop-shadow-[0_0_24px_rgba(239,68,68,0.8)]">
              {multiplier.toFixed(2)}x
            </span>
          </div>
        )}

        {status === 'WAITING' && (
          <div className="flex flex-col items-center text-center">
            {/* Spinning Propeller Loader */}
            <svg
              viewBox="0 0 48 48"
              className="w-10 h-10 mb-2 drop-shadow-[0_0_10px_rgba(239,68,68,0.45)]"
              aria-hidden="true"
            >
              <g transform="translate(24 24)">
                <animateTransform
                  attributeName="transform"
                  type="rotate"
                  from="0 0 0"
                  to="360 0 0"
                  dur="0.85s"
                  repeatCount="indefinite"
                  additive="sum"
                />
                <path
                  d="M-3 -20 C-5 -10 -4 -4 0 -4 C4 -4 5 -10 3 -20 Z"
                  fill="#ef4444"
                />
                <path
                  d="M-3 20 C-5 10 -4 4 0 4 C4 4 5 10 3 20 Z"
                  fill="#ef4444"
                />
                <path
                  d="M-20 -3 C-10 -5 -4 -4 -4 0 C-4 4 -10 5 -20 3 Z"
                  fill="#f87171"
                />
                <path
                  d="M20 -3 C10 -5 4 -4 4 0 C4 4 10 5 20 3 Z"
                  fill="#f87171"
                />
                <circle cx="0" cy="0" r="4.5" fill="#ffffff" stroke="#ef4444" strokeWidth="2" />
              </g>
            </svg>

            <div className="text-white font-black text-xs sm:text-sm uppercase tracking-wider mb-2">
              WAITING FOR NEXT ROUND
            </div>

            {/* Thin Red Progress Bar (60fps GPU-composited scaleX) */}
            <div className="w-40 sm:w-48 h-1 bg-zinc-800 rounded-full overflow-hidden">
              <div
                ref={waitBarRef}
                className="w-full h-full bg-red-500 rounded-full origin-left will-change-transform"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
