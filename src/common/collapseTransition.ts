const clearCollapseStyles = (el: Element) => {
  const htmlEl = el as HTMLElement;
  htmlEl.style.height = '';
  htmlEl.style.opacity = '';
  htmlEl.style.overflow = '';
};

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const collapseTransitionHooks = {
  onBeforeEnter: (el: Element) => {
    if (prefersReducedMotion()) return;
    const htmlEl = el as HTMLElement;
    htmlEl.style.height = '0px';
    htmlEl.style.opacity = '0';
    htmlEl.style.overflow = 'hidden';
  },
  onEnter: (el: Element) => {
    if (prefersReducedMotion()) return;
    const htmlEl = el as HTMLElement;
    void htmlEl.offsetHeight;
    htmlEl.style.height = `${htmlEl.scrollHeight}px`;
    htmlEl.style.opacity = '1';
  },
  onAfterEnter: clearCollapseStyles,
  onEnterCancelled: clearCollapseStyles,
  onBeforeLeave: (el: Element) => {
    if (prefersReducedMotion()) return;
    const htmlEl = el as HTMLElement;
    htmlEl.style.height = `${htmlEl.scrollHeight}px`;
    htmlEl.style.opacity = '1';
    htmlEl.style.overflow = 'hidden';
  },
  onLeave: (el: Element) => {
    if (prefersReducedMotion()) return;
    const htmlEl = el as HTMLElement;
    void htmlEl.offsetHeight;
    htmlEl.style.height = '0px';
    htmlEl.style.opacity = '0';
  },
  onAfterLeave: clearCollapseStyles,
  onLeaveCancelled: clearCollapseStyles,
};
