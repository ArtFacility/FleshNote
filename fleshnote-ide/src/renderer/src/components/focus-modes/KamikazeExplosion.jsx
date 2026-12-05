import React, { useCallback, useEffect, useRef, useState } from 'react';

const PARTICLE_COLORS = ['#ff4444', '#ff8844', '#ffdd44'];

/**
 * Shared particle explosion hook for Kamikaze Focus Mode and Pentimento Replay.
 * Spawns exploding character particles from screen coordinates (x, y) and runs
 * a rAF physics loop only while particles are alive.
 */
export function useKamikazeExplosion() {
    const [particles, setParticles] = useState([]);
    const particleIdRef = useRef(0);
    const rafRef = useRef(null);
    const lastTimeRef = useRef(0);

    const spawnExplosion = useCallback((x, y, text) => {
        if (!text) return;
        const newParticles = Array.from(String(text)).map((char) => {
            const angle = Math.random() * Math.PI * 2;
            const velocity = 50 + Math.random() * 150;
            return {
                id: particleIdRef.current++,
                char,
                x,
                y,
                vx: Math.cos(angle) * velocity,
                vy: Math.sin(angle) * velocity - 100, // Upward bias
                rotation: Math.random() * 360,
                color: PARTICLE_COLORS[Math.floor(Math.random() * PARTICLE_COLORS.length)],
                life: 1.0,
            };
        });
        setParticles((prev) => [...prev.slice(-100), ...newParticles]);
    }, []);

    const clearParticles = useCallback(() => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        setParticles([]);
    }, []);

    const hasParticles = particles.length > 0;

    useEffect(() => {
        if (!hasParticles) {
            if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
            return;
        }

        lastTimeRef.current = performance.now();
        const updateParticles = (time) => {
            const dt = Math.min(0.05, Math.max(0, (time - lastTimeRef.current) / 1000));
            lastTimeRef.current = time;

            setParticles((currentParticles) => {
                if (currentParticles.length === 0) return currentParticles;
                return currentParticles
                    .map((p) => ({
                        ...p,
                        x: p.x + p.vx * dt,
                        y: p.y + p.vy * dt,
                        vy: p.vy + 400 * dt, // Gravity
                        rotation: p.rotation + 200 * dt,
                        life: p.life - dt * 1.5,
                    }))
                    .filter((p) => p.life > 0);
            });
            rafRef.current = requestAnimationFrame(updateParticles);
        };

        rafRef.current = requestAnimationFrame(updateParticles);
        return () => {
            if (rafRef.current) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
            }
        };
    }, [hasParticles]);

    return { particles, spawnExplosion, clearParticles };
}

export function KamikazeParticleLayer({ particles }) {
    if (!particles || particles.length === 0) return null;
    return (
        <>
            {particles.map((p) => (
                <div
                    key={p.id}
                    style={{
                        position: 'fixed',
                        left: p.x,
                        top: p.y,
                        transform: `translate(-50%, -50%) rotate(${p.rotation}deg) scale(${p.life})`,
                        color: p.color,
                        fontWeight: 'bold',
                        fontSize: '24px',
                        pointerEvents: 'none',
                        zIndex: 9999,
                        opacity: p.life,
                        textShadow: '0 0 8px rgba(255,0,0,0.8)',
                    }}
                >
                    {p.char}
                </div>
            ))}
        </>
    );
}
