"use client";

import React, { useEffect, useRef } from "react";

interface Snowflake {
  x: number;
  y: number;
  z: number; // 0 (distant) to 1 (foreground)
  radius: number;
  vy: number;
  vx: number;
  wobblePhase: number;
  wobbleSpeed: number;
  wobbleAmp: number;
  opacity: number;
  baseOpacity: number;
  rotation: number;
  rotationSpeed: number;
  isCrystal: boolean;
  colorDark: string;
  colorLight: string;
}

export const AnimatedBackground: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let isMobile = false;
    let animFrameId: number;

    // Detect dark or light mode
    let isDark =
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark");

    const observer = new MutationObserver(() => {
      isDark = document.documentElement.classList.contains("dark");
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    // Mouse tracking for wind & disturbance
    const mouse = {
      x: -1000,
      y: -1000,
      currX: -1000,
      currY: -1000,
      vx: 0,
      vy: 0,
      active: false,
      radius: 190,
    };

    const handleMouseMove = (e: MouseEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.active = true;
    };

    const handleMouseLeave = () => {
      mouse.active = false;
      mouse.x = -1000;
      mouse.y = -1000;
    };

    // Canvas resize handler
    const resize = () => {
      if (!canvas) return;
      width = window.innerWidth;
      height = window.innerHeight;
      isMobile =
        width < 768 || window.matchMedia("(pointer: coarse)").matches;
      dpr = isMobile ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      if (!isMobile && !mouse.active && mouse.x < 0) {
        mouse.x = width * 0.5;
        mouse.y = height * 0.4;
        mouse.currX = mouse.x;
        mouse.currY = mouse.y;
      }
    };

    resize();
    window.addEventListener("resize", resize, { passive: true });
    if (!isMobile) {
      window.addEventListener("mousemove", handleMouseMove, { passive: true });
      window.addEventListener("mouseleave", handleMouseLeave, { passive: true });
    }

    // Red Snow Palette: Vibrant Crimson, Velvet Rose, Scarlet, Ruby Glow
    const redSnowDark = [
      "rgba(244, 63, 94,",   // Vibrant Rose
      "rgba(225, 29, 72,",   // Radiant Crimson
      "rgba(239, 68, 68,",   // Bright Scarlet
      "rgba(251, 113, 133,",  // Ruby Pink
      "rgba(255, 100, 120,",  // Luminous Coral Red
    ];

    const redSnowLight = [
      "rgba(225, 29, 72,",   // Deep Crimson
      "rgba(244, 63, 94,",   // Rich Rose
      "rgba(239, 68, 68,",   // Scarlet
      "rgba(190, 18, 60,",   // Ruby
    ];

    // Initialize 3D Parallax Red Snowflakes (Subtle, elegant atmosphere with ultra-slow serene fall)
    const flakeCount = isMobile ? 26 : 60;
    const flakes: Snowflake[] = [];

    for (let i = 0; i < flakeCount; i++) {
      const z = Math.random(); // 0 (distant) to 1 (foreground)
      // Varied depth sizing with ultra-slow, serene falling speed
      const radius = z > 0.85 ? 2.0 + 1.2 * Math.random() : 0.8 + 1.2 * z;
      const vy = 0.15 + 0.28 * z; // ultra-slow majestic fall
      const opacity = 0.20 + 0.35 * z;

      flakes.push({
        x: Math.random() * (width || 1200),
        y: Math.random() * (height || 800),
        z,
        radius,
        vy,
        vx: (Math.random() - 0.5) * 0.12,
        wobblePhase: Math.random() * Math.PI * 2,
        wobbleSpeed: 0.006 + 0.010 * Math.random(),
        wobbleAmp: 0.3 + 0.6 * z,
        opacity,
        baseOpacity: opacity,
        rotation: Math.random() * Math.PI * 2,
        rotationSpeed: (Math.random() - 0.5) * 0.010,
        isCrystal: z > 0.88 && Math.random() < 0.1, // rare delicate crystal stars in foreground
        colorDark: redSnowDark[Math.floor(Math.random() * redSnowDark.length)],
        colorLight: redSnowLight[Math.floor(Math.random() * redSnowLight.length)],
      });
    }

    // Helper: Draw 6-pointed hexagonal Snowflake crystal in glowing red
    const drawCrystal = (
      c: CanvasRenderingContext2D,
      x: number,
      y: number,
      r: number,
      angle: number,
      alpha: number
    ) => {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.strokeStyle = isDark
        ? `rgba(244, 63, 94, ${alpha * 0.85})`
        : `rgba(225, 29, 72, ${alpha * 0.85})`;
      c.lineWidth = 0.9;

      if (isDark) {
        c.shadowBlur = 4;
        c.shadowColor = "rgba(244, 63, 94, 0.5)";
      }

      for (let arm = 0; arm < 6; arm++) {
        c.rotate(Math.PI / 3);
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(0, r);
        // Small dendritic crystal branches
        c.moveTo(0, r * 0.5);
        c.lineTo(r * 0.28, r * 0.7);
        c.moveTo(0, r * 0.5);
        c.lineTo(-r * 0.28, r * 0.7);
        c.stroke();
      }
      c.restore();
    };

    // Tab visibility handling
    let isHidden = false;
    const handleVisibility = () => {
      isHidden = document.hidden;
    };
    document.addEventListener("visibilitychange", handleVisibility);

    let lastTime = performance.now();
    let elapsed = 0;

    const render = (time: number) => {
      animFrameId = requestAnimationFrame(render);
      if (isHidden) return;

      const delta = Math.min((time - lastTime) * 0.001, 0.1);
      lastTime = time;
      elapsed += delta;

      // Mouse velocity calculation for gust of wind
      if (!isMobile && mouse.active) {
        mouse.vx = (mouse.x - mouse.currX) * 0.2;
        mouse.vy = (mouse.y - mouse.currY) * 0.2;
        mouse.currX += mouse.vx;
        mouse.currY += mouse.vy;
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Clear frame with transparency so canvas overlays cleanly across the sidebar and content
      ctx.clearRect(0, 0, width, height);

      // Gentle ambient winter drift (calm & relaxing)
      const ambientBreeze = Math.sin(0.2 * elapsed) * 0.15 + 0.06;

      // 3. Update & Render Red Snowflakes
      flakes.forEach((f) => {
        // Natural gentle sway oscillation
        f.wobblePhase += f.wobbleSpeed;
        const sway = Math.sin(f.wobblePhase) * f.wobbleAmp;

        // Apply velocities
        f.x += f.vx + sway + ambientBreeze * f.z;
        f.y += f.vy;
        f.rotation += f.rotationSpeed;

        // Damping on lateral disturbance
        f.vx *= 0.95;

        // Interactive Mouse Wind Disturbance (Soft & gentle)
        if (!isMobile && mouse.active && mouse.currX > 0) {
          const dx = f.x - mouse.currX;
          const dy = f.y - mouse.currY;
          const dist = Math.hypot(dx, dy);

          if (dist < mouse.radius && dist > 0) {
            const factor = 1 - dist / mouse.radius;
            const pushX = (dx / dist) * factor * 1.8 + mouse.vx * factor * 0.2;
            const pushY = (dy / dist) * factor * 1.2 + mouse.vy * factor * 0.2;
            f.vx += pushX;
            f.y += pushY * 0.3;
          }
        }

        // Screen wrap-around
        if (f.y > height + 20) {
          f.y = -20;
          f.x = Math.random() * (width + 60) - 30;
        }
        if (f.x < -25) f.x = width + 25;
        if (f.x > width + 25) f.x = -25;

        // Gentle twinkle
        const twinkle = 0.9 + 0.1 * Math.sin(f.wobblePhase * 2);
        const currentAlpha = f.opacity * twinkle;

        // 4. Draw Red Snowflake
        if (f.isCrystal && f.radius > 2.0) {
          // Delicate Red Crystal Star Snowflake
          drawCrystal(ctx, f.x, f.y, f.radius * 1.3, f.rotation, currentAlpha);
        } else {
          // Soft Glowing Red Snowflake Orb
          if (isDark && f.z > 0.6) {
            ctx.shadowBlur = f.z * 3;
            ctx.shadowColor = "rgba(244, 63, 94, 0.4)";
          } else {
            ctx.shadowBlur = 0;
          }

          const chosenColor = isDark ? f.colorDark : f.colorLight;
          ctx.fillStyle = `${chosenColor} ${currentAlpha})`;

          ctx.beginPath();
          ctx.arc(f.x, f.y, f.radius, 0, 2 * Math.PI);
          ctx.fill();

          // Subtle core point for larger flakes
          if (f.z > 0.8) {
            ctx.fillStyle = isDark
              ? `rgba(255, 235, 240, ${Math.min(currentAlpha * 0.9, 0.6)})`
              : `rgba(255, 255, 255, ${0.5 * currentAlpha})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.radius * 0.35, 0, 2 * Math.PI);
            ctx.fill();
          }
        }
      });

      ctx.shadowBlur = 0;

      // 4. Subtle Cursor Red Frost Glow on hover (Soft ambient touch)
      if (!isMobile && mouse.active && mouse.currX > 0) {
        const mouseFrost = ctx.createRadialGradient(
          mouse.currX,
          mouse.currY,
          0,
          mouse.currX,
          mouse.currY,
          130
        );
        mouseFrost.addColorStop(
          0,
          isDark ? "rgba(244, 63, 94, 0.12)" : "rgba(225, 29, 72, 0.06)"
        );
        mouseFrost.addColorStop(
          0.6,
          isDark ? "rgba(225, 29, 72, 0.03)" : "rgba(244, 63, 94, 0.015)"
        );
        mouseFrost.addColorStop(
          1,
          isDark ? "rgba(0, 0, 0, 0)" : "rgba(248, 250, 252, 0)"
        );
        ctx.fillStyle = mouseFrost;
        ctx.beginPath();
        ctx.arc(mouse.currX, mouse.currY, 130, 0, 2 * Math.PI);
        ctx.fill();
      }

      ctx.restore();
    };

    animFrameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animFrameId);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseleave", handleMouseLeave);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  return (
    <>
      {/* 1. Subtle Crimson & Rose Aurora Atmosphere at top (Underneath everything: z-0) */}
      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-0 overflow-hidden select-none transition-colors duration-300"
      >
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[1200px] h-[520px] bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-red-600/20 via-rose-500/10 to-transparent rounded-full blur-[120px] pointer-events-none -z-10" />
      </div>

      {/* 2. Interactive Red Snowfall Canvas (Ambient Background: z-0) */}
      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none z-0 overflow-hidden select-none opacity-80"
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full block"
          style={{ display: "block", willChange: "transform" }}
        />
      </div>
    </>
  );
};
