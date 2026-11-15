import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

export const motionEnabled = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animations never own mutations, timers, or input locks. */
export function useAnimations() {
  const running = useRef(new Map<Animation, () => void>());
  const cancel = useCallback(() => { for (const finish of running.current.values()) finish(); }, []);
  const play = useCallback((element: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions, done?: () => void) => {
    if (!motionEnabled()) { done?.(); return; }
    const animation = element.animate(frames, options);
    const finish = () => {
      if (!running.current.delete(animation)) return;
      done?.();
      animation.cancel();
    };
    running.current.set(animation, finish);
    void animation.finished.then(finish, finish);
  }, []);
  useLayoutEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => { if (preference.matches) cancel(); };
    preference.addEventListener('change', changed);
    return () => { preference.removeEventListener('change', changed); cancel(); };
  }, [cancel]);
  return { play, cancel };
}

/** Measure only around an explicit action, never on the typing/render path. */
export function useLayoutMotion(root: RefObject<HTMLElement | null>, selector: string, key: string, enter = false) {
  const frame = useRef<number | undefined>(undefined);
  const { play, cancel: cancelAnimations } = useAnimations();
  const cancel = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    cancelAnimations();
  }, [cancelAnimations]);
  useLayoutEffect(() => cancel, [cancel]);
  const capture = useCallback((excluded: readonly string[] = []) => {
    if (!motionEnabled()) { cancel(); return; }
    const boxes = new Map<string, DOMRect>();
    for (const element of root.current?.querySelectorAll<HTMLElement>(selector) ?? []) {
      const id = element.getAttribute(key)!;
      if (!excluded.includes(id)) boxes.set(id, element.getBoundingClientRect());
    }
    // Capture the current visual position first, including an interrupted move.
    cancel();
    // The action's synchronous store mutation and React's nested grid-width
    // layout commits finish before this frame. No render/typing observer needed.
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      if (!motionEnabled()) return;
      const moves = [...(root.current?.querySelectorAll<HTMLElement>(selector) ?? [])].map(element => ({
        element, from: boxes.get(element.getAttribute(key)!), to: element.getBoundingClientRect(),
      }));
      // Batch reads before starting any transforms. Offscreen rows need no motion.
      for (const { element, from, to } of moves) {
        if (to.bottom < 0 || to.top > window.innerHeight || !to.width || !to.height) continue;
        if (from) {
          const x = from.left - to.left, y = from.top - to.top;
          if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
          play(element, [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'translate(0, 0)' }],
            { id: 'stow-layout', duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' });
        } else if (enter) {
          play(element, [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'scale(1)' }],
            { id: 'stow-arrival', duration: 180, easing: 'ease-out' });
        }
      }
    });
  }, [root, selector, key, enter, cancel, play]);
  return { capture, cancel };
}
