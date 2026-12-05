import React, { useEffect, useState, useRef } from 'react';
import '../../styles/editor.css';
import { useKamikazeExplosion, KamikazeParticleLayer } from './KamikazeExplosion';

export default function KamikazeMode({ editor }) {
    const [idleTime, setIdleTime] = useState(0);
    const idleTimerRef = useRef(null);
    const lastInteractionRef = useRef(Date.now());
    const { particles, spawnExplosion, clearParticles } = useKamikazeExplosion();

    // 60 seconds total: 55s quiet, 5s countdown, then boom
    const IDLE_LIMIT = 60;
    const COUNTDOWN_START = 55;

    const resetIdle = () => {
        lastInteractionRef.current = Date.now();
        setIdleTime(0);
    };

    const deleteLastWord = () => {
        if (!editor || editor.isEmpty) return;

        const state = editor.state;
        const doc = state.doc;
        const blocks = [];
        doc.descendants((node, pos) => {
            if (node.isTextblock) {
                blocks.push({ node, pos });
                return false;
            }
            return true;
        });
        if (blocks.length === 0) return;

        // Clean up a trailing empty top-level paragraph before eating into the previous block.
        const lastBlock = blocks[blocks.length - 1];
        if (lastBlock.node.content.size === 0 && blocks.length > 1) {
            const $pos = doc.resolve(lastBlock.pos);
            if ($pos.depth === 0 && doc.childCount > 1) {
                editor.chain().command(({ tr }) => {
                    tr.setMeta('fleshnoteKamikaze', true);
                    tr.delete(lastBlock.pos, lastBlock.pos + lastBlock.node.nodeSize);
                    return true;
                }).run();
                return;
            }
        }

        // Find the last textblock that actually contains content.
        let targetBlock = null;
        for (let i = blocks.length - 1; i >= 0; i--) {
            if (blocks[i].node.content.size > 0) {
                targetBlock = blocks[i];
                break;
            }
        }
        if (!targetBlock) return;

        // Map visible characters in this textblock to exact ProseMirror positions.
        let chars = '';
        const posMap = [];
        const basePos = targetBlock.pos + 1;
        targetBlock.node.forEach((child, offset) => {
            const pmStart = basePos + offset;
            if (child.isText) {
                for (let k = 0; k < child.text.length; k++) {
                    posMap.push(pmStart + k);
                    chars += child.text[k];
                }
            } else if (child.isLeaf) {
                posMap.push(pmStart);
                chars += child.type.name === 'hardBreak' ? ' ' : '\uFFFC';
            }
        });
        posMap.push(basePos + targetBlock.node.content.size);
        if (!chars) return;

        const match = chars.match(/([^\s]+)\s*$/);
        let from;
        let to;
        let wordToDelete;
        if (!match) {
            from = posMap[Math.max(0, chars.length - 1)];
            to = posMap[chars.length];
            wordToDelete = chars.slice(-1);
        } else {
            wordToDelete = match[1];
            from = posMap[match.index];
            to = posMap[chars.length];
        }
        if (!(to > from)) return;

        // Resolve screen coordinates before deleting the range.
        let coords = { left: window.innerWidth / 2, top: window.innerHeight / 2 };
        try {
            coords = editor.view.coordsAtPos(to);
        } catch (e) { /* ignore */ }

        editor.chain().command(({ tr }) => {
            tr.setMeta('fleshnoteKamikaze', true);
            tr.delete(from, to);
            return true;
        }).run();

        spawnExplosion(coords.left, coords.top, wordToDelete);
    };

    useEffect(() => {
        if (!editor) return;

        const handleInteraction = (e) => {
            // Reset on valid typing keys
            if (e.type === 'keydown' && (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Enter')) {
                resetIdle();
            } else if (e.type === 'mousedown') {
                resetIdle();
            }
        };

        const editorDom = document.querySelector('.editor-area');
        if (editorDom) {
            editorDom.addEventListener('keydown', handleInteraction);
            editorDom.addEventListener('mousedown', handleInteraction);
        }

        idleTimerRef.current = setInterval(() => {
            const now = Date.now();
            const elapsedSeconds = Math.floor((now - lastInteractionRef.current) / 1000);
            setIdleTime(elapsedSeconds);

            if (elapsedSeconds >= IDLE_LIMIT) {
                // Time's up, delete a word
                deleteLastWord();
                // We don't reset idle time, we let it keep punishing every second until they type.
                lastInteractionRef.current = now - (IDLE_LIMIT * 1000) + 1000; // Fake it so it triggers again next second
            }
        }, 1000);

        return () => {
            if (editorDom) {
                editorDom.removeEventListener('keydown', handleInteraction);
                editorDom.removeEventListener('mousedown', handleInteraction);
            }
            clearInterval(idleTimerRef.current);
            clearParticles();
        };
    }, [editor, clearParticles]);

    const isCountingDown = idleTime >= COUNTDOWN_START && idleTime < IDLE_LIMIT;
    const timeLeft = IDLE_LIMIT - idleTime;

    return (
        <div style={styles.container}>
            {/* Visual Warning overlay */}
            {idleTime >= COUNTDOWN_START && (
                <div style={{
                    ...styles.vignette,
                    opacity: isCountingDown ? (1 - (timeLeft / 10)) * 0.8 : 0.9,
                    animation: isCountingDown ? 'kamikazePulse 1s ease-in-out infinite' : 'none',
                    backgroundColor: isCountingDown ? 'rgba(255, 0, 0, 0.1)' : 'rgba(255, 0, 0, 0.3)'
                }} />
            )}

            {/* Huge Countdown Text */}
            {isCountingDown && (
                <div style={styles.countdown}>
                    {timeLeft}
                </div>
            )}

            {/* Explosive Particles */}
            <KamikazeParticleLayer particles={particles} />

            <style>{`
                @keyframes kamikazePulse {
                    0%, 100% { opacity: 0.3; }
                    50% { opacity: 0.6; }
                }
                @keyframes kamikazeShake {
                    0%, 100% { transform: translate(-50%, -50%); }
                    25% { transform: translate(calc(-50% - 4px), calc(-50% + 4px)); }
                    50% { transform: translate(calc(-50% + 4px), calc(-50% - 4px)); }
                    75% { transform: translate(calc(-50% - 4px), calc(-50% - 4px)); }
                }
            `}</style>
        </div>
    );
}

const styles = {
    container: {
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 50,
        overflow: 'hidden'
    },
    vignette: {
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        transition: 'opacity 1s linear, background-color 1s linear',
        boxShadow: 'inset 0 0 150px rgba(255, 0, 0, 0.8)',
        zIndex: 1
    },
    countdown: {
        position: 'absolute',
        left: '50%',
        top: '50%',
        transform: 'translate(-50%, -50%)',
        fontSize: '25vw',
        fontWeight: '900',
        color: 'rgba(255, 68, 68, 0.15)',
        fontFamily: 'monospace',
        zIndex: 2,
        animation: 'kamikazeShake 0.1s infinite',
        WebkitTextStroke: '2px rgba(255, 0, 0, 0.4)'
    }
};
