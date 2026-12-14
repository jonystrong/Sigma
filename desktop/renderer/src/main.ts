import { createApp } from 'vue'
import App from './App.vue'
import { initCollapsedGroups, initSidebarWidth, initTheme, initToolbarWidth } from './store'
import './style.css'

initTheme()
initSidebarWidth()
initToolbarWidth()
initCollapsedGroups()
createApp(App).mount('#app')
