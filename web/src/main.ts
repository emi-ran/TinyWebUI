import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './app/App.vue';
import './styles/base.css';
import './styles/chat.css';
import './styles/study.css';
import './styles/research.css';
import { watchInstall } from './core/install.ts';

watchInstall();
createApp(App).use(createPinia()).mount('#app');
