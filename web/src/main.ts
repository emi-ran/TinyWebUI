import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './app/App.vue';
import './styles/base.css';
import './styles/chat.css';
import './styles/study.css';
import './styles/research.css';
import './styles/redesign.css';
import { watchInstall } from './core/install.ts';

watchInstall();
// The face is asked for before the first paint; a slow line must not hold the app back.
const faces = Promise.all(['a', 'ş'].map((sample) => document.fonts.load('1em "Instrument Sans Variable"', sample)));
void Promise.race([faces, new Promise((done) => setTimeout(done, 1500))])
  .catch(() => {})
  .then(() => createApp(App).use(createPinia()).mount('#app'));
