import { shallowRef } from 'vue';

export const compactTouch = shallowRef(false);
let stableWidth = 0;
let stableHeight = 0;

export const measureTouchLayout = () => {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const inset = (edge: string) => parseFloat(css.getPropertyValue('--safe-' + edge)) || 0;
  const width = (root.clientWidth || window.innerWidth) - inset('left') - inset('right');
  const height = window.innerHeight - inset('top') - inset('bottom');
  const editing = document.activeElement?.matches('input,textarea,[contenteditable="true"]');
  if (!editing || width !== stableWidth || height >= stableHeight) {
    stableWidth = width;
    stableHeight = height;
  }
  const compact = stableWidth <= 790 || stableHeight <= 520;
  compactTouch.value = compact;
  document.documentElement.classList.toggle('touch-compact', compact);
};
