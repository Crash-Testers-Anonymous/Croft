import DefaultTheme from 'vitepress/theme';
import type { App } from 'vue';
import ApiExplorer from './ApiExplorer.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }: { app: App }) {
    app.component('ApiExplorer', ApiExplorer);
  },
};
