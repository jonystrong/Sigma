import { createApp } from 'vue'
import App from './App.vue'
import { initCollapsedGroups, initSidebarWidth, initTheme } from './store'
import './style.css'

initTheme()
initSidebarWidth()
initCollapsedGroups()
createApp(App).mount('#app')
