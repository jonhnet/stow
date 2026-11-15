import { useCallback, useRef } from 'react';
import { Archive, Trash2 } from 'lucide-react';
import { motionEnabled, useAnimations } from './useMotion';
import './motion.css';

export type NoteExit = 'archive' | 'trash';

export function useNoteExitMotion() {
  const layer = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const { play, cancel: cancelAnimations } = useAnimations();
  const cancel = useCallback(() => { generation.current++; cancelAnimations(); }, [cancelAnimations]);
  // Prepare before a mutation removes the DOM. For permanent deletion, play
  // only after the operation completes; failures never show a departure.
  const prepare = useCallback((ids: readonly string[], kind: NoteExit) => {
    const host = layer.current;
    if (!host || !motionEnabled()) return () => {};
    const preparedGeneration = generation.current;
    const viewport = window.visualViewport!;
    const destination = { x: viewport.offsetLeft + (kind === 'archive' ? 32 : viewport.width - 32), y: viewport.offsetTop + viewport.height - 32 };
    // Work scales with mounted cards, even when a large selection is offscreen.
    const sources = new Map<string, HTMLElement>();
    for (const card of document.querySelectorAll<HTMLElement>('.windowed-card[data-note-id]')) sources.set(card.dataset.noteId!, card.querySelector<HTMLElement>('.note-card')!);
    for (const editor of document.querySelectorAll<HTMLElement>('[data-editing-note]')) sources.set(editor.dataset.editingNote!, editor);
    const snapshots = ids.flatMap(id => {
      const source = sources.get(id);
      if (!source) return [];
      const rect = source.getBoundingClientRect();
      if (!rect.width || !rect.height || rect.bottom <= viewport.offsetTop || rect.top >= viewport.offsetTop + viewport.height || rect.right <= viewport.offsetLeft || rect.left >= viewport.offsetLeft + viewport.width) return [];
      const clone = source.cloneNode(true) as HTMLElement;
      // Unmounting/deletion revokes preview blob URLs. Snapshot their already
      // displayed pixels now, without retaining storage leases or fetching data.
      const originals = source.querySelectorAll('img');
      clone.querySelectorAll('img').forEach((image, index) => {
        const original = originals[index];
        image.removeAttribute('srcset');
        image.loading = 'eager';
        if (original.complete && original.naturalWidth > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = original.naturalWidth; canvas.height = original.naturalHeight;
          canvas.getContext('2d')!.drawImage(original, 0, 0);
          image.src = canvas.toDataURL();
        } else image.removeAttribute('src');
      });
      // A purely visual snapshot: no duplicated document IDs, note selectors,
      // accessibility roles, focus targets, or live React event handlers.
      for (const element of [clone, ...clone.querySelectorAll('*')]) {
        for (const attribute of [...element.attributes]) {
          if (/^(id|role|tabindex|autofocus|aria-.+|data-.+)$/.test(attribute.name)) element.removeAttribute(attribute.name);
        }
      }
      clone.querySelectorAll('.popup-menu, .color-picker').forEach(element => element.remove());
      const face = document.createElement('div');
      face.className = `${clone.className} note-exit-face`;
      face.style.cssText = clone.style.cssText;
      face.replaceChildren(...clone.childNodes);
      Object.assign(face.style, { width: `${rect.width}px`, height: `${rect.height}px`, maxWidth: 'none', maxHeight: 'none', margin: '0' });
      const flight = document.createElement('div');
      flight.className = 'note-exit-flight';
      flight.dataset.exitKind = kind;
      flight.inert = true;
      Object.assign(flight.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      flight.append(face);
      return [{ flight, rect, scroll: source.querySelector('.editor-scroll')?.scrollTop ?? 0 }];
    });
    return () => {
      if (!snapshots.length || layer.current !== host || preparedGeneration !== generation.current || !motionEnabled()) return;
      for (const { flight, rect, scroll } of snapshots) {
        host.append(flight);
        const scroller = flight.querySelector('.editor-scroll');
        if (scroller) scroller.scrollTop = scroll;
        const x = destination.x - rect.left - rect.width / 2;
        const y = destination.y - rect.top - rect.height / 2;
        play(flight, [
          { opacity: 1, transform: 'translate(0, 0) scale(1)' },
          { opacity: .8, transform: `translate(${x * .35}px, ${y * .2}px) scale(.7)`, offset: .35 },
          { opacity: 0, transform: `translate(${x}px, ${y}px) scale(.06)` },
        ], { id: 'stow-note-exit', duration: 320, easing: 'cubic-bezier(.4,0,.6,1)' }, () => flight.remove());
      }
      const badge = host.querySelector(`[data-motion-icon="${kind}"]`)!.cloneNode(true) as HTMLElement;
      badge.removeAttribute('hidden'); badge.removeAttribute('data-motion-icon');
      badge.className = 'note-exit-destination';
      Object.assign(badge.style, { left: `${destination.x - 18}px`, top: `${destination.y - 18}px` });
      host.append(badge);
      play(badge, [{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'scale(1)', offset: .3 }, { opacity: 1, offset: .75 }, { opacity: 0 }],
        { id: 'stow-note-destination', duration: 420, easing: 'ease-out' }, () => badge.remove());
    };
  }, [play]);
  return { prepare, cancel, layer: <div ref={layer} className="note-motion-layer" aria-hidden="true" inert>
    <span hidden data-motion-icon="archive"><Archive size={22} /></span>
    <span hidden data-motion-icon="trash"><Trash2 size={22} /></span>
  </div> };
}
