import { createApp } from 'vue';
import { lang } from '@/lang';
import './mobile.css';
import MobileApp from './MobileApp.vue';

export const mountMobile = (os: string): void => {
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      'content',
      'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content',
    );
  createApp(MobileApp, { os }).use(lang).mount('#app');
};
