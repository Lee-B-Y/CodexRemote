import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer } from '../src/components/Composer';

describe('offline drafts', () => {
  it('blocks text, delivery-mode and file edits until the local draft has hydrated', () => {
    const markup = renderToStaticMarkup(createElement(Composer, {
      connected: false, running: true, canInterrupt: false,
      models: [], skills: [], onSend: () => false, onInterrupt: () => undefined,
      draftKey: { scope: 'pending-local-hydration', threadId: 'real-thread' },
    }));
    expect(markup.match(/<textarea\b[^>]*>/)?.[0]).toContain('disabled');
    expect(markup.match(/<input\b[^>]*type="file"[^>]*>/)?.[0]).toContain('disabled');
    expect(markup.match(/<button\b[^>]*class="attach-button"[^>]*>/)?.[0]).toContain('disabled');
    const deliveryControls = markup.match(/<button\b[^>]*aria-pressed="[^"]+"[^>]*>/g) ?? [];
    expect(deliveryControls).toHaveLength(2);
    expect(deliveryControls.every(button => button.includes('disabled'))).toBe(true);
  });

  it('allows editing and selecting local files while the host is disconnected', () => {
    const markup = renderToStaticMarkup(createElement(Composer, {
      connected: false, running: false, canInterrupt: false,
      models: [], skills: [], onSend: () => false, onInterrupt: () => undefined,
    }));
    expect(markup.match(/<textarea\b[^>]*>/)?.[0]).not.toContain('disabled');
    expect(markup.match(/<input\b[^>]*type="file"[^>]*>/)?.[0]).not.toContain('disabled');
    expect(markup.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0]).toContain('disabled');
  });
});
