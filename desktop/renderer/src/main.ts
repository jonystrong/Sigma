import { createApp } from 'vue'
import App from './App.vue'
import { initCollapsedGroups, initSidebarWidth, initTheme, initThemeStyle, initToolbarWidth } from './store'
import './style.css'

initTheme()
// 样式主题:预设同步注入免闪烁;自定义主题异步补挂
initThemeStyle()
initSidebarWidth()
initToolbarWidth()
initCollapsedGroups()
createApp(App).mount('#app')
