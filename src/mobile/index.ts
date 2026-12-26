import { measureTouchLayout } from './viewport';
import './touch.css';

export const prepareTouch = (): void => {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      'content',
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content',
    );
  const root = document.documentElement;
  root.classList.add('touch-app');
  const viewport = window.visualViewport;
  const resize = () => {
    if (viewport && viewport.scale !== 1) return;
    measureTouchLayout();
    root.style.setProperty('--touch-height', (viewport?.height ?? window.innerHeight) + 'px');
    root.style.setProperty('--touch-top', (viewport?.offsetTop ?? 0) + 'px');
  };
  resize();
  viewport?.addEventListener('resize', resize);
  viewport?.addEventListener('scroll', resize);
  window.addEventListener('resize', resize);
};
