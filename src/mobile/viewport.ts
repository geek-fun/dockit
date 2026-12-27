import { shallowRef } from 'vue';

export const compactTouch = shallowRef(false);
export const touchLayout = shallowRef({ width: 0, height: 0 });

export const measureTouchLayout = () => {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const inset = (edge: string) => parseFloat(css.getPropertyValue('--safe-' + edge)) || 0;
  const width = (root.clientWidth || window.innerWidth) - inset('left') - inset('right');
  const height = window.innerHeight - inset('top') - inset('bottom');
  const editing = document.activeElement?.matches('input,textarea,[contenteditable="true"]');
  const previous = touchLayout.value;
  if (
    width !== previous.width ||
    (height !== previous.height && (!editing || height > previous.height))
  ) {
    touchLayout.value = { width, height };
  }
  const compact = touchLayout.value.width <= 790 || touchLayout.value.height <= 520;
  compactTouch.value = compact;
  document.documentElement.classList.toggle('touch-compact', compact);
};
