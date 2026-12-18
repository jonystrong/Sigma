<script setup lang="ts">
import { onMounted } from 'vue'
import ChatHeader from './components/ChatHeader.vue'
import ChatLog from './components/ChatLog.vue'
import Composer from './components/Composer.vue'
import CredentialsDialog from './components/CredentialsDialog.vue'
import ModelPanel from './components/ModelPanel.vue'
import Sidebar from './components/Sidebar.vue'
import TitleBar from './components/TitleBar.vue'
import ToolSidebar from './components/ToolSidebar.vue'
import { bootstrap, state } from './store'

onMounted(() => {
  void bootstrap()
})
</script>

<template>
  <div class="app">
    <TitleBar />
    <Transition name="drawer" :duration="300">
      <ModelPanel v-if="state.modelPanelVisible" />
    </Transition>
    <div class="main-row">
      <Sidebar v-if="state.sidebarVisible && !state.toolbarFullscreen" />
      <!-- theme-locked:主对话区样式锁定,样式主题文件无法影响此处(style.css 重新钉住调色板) -->
      <div v-show="!state.toolbarFullscreen" class="chat-col theme-locked">
        <ChatHeader />
        <!-- 滚动容器撑满对话列:滚动条贴列右缘,内容限宽下沉到 ChatLog 内部 -->
        <div class="chat-body">
          <ChatLog />
        </div>
        <!-- 输入区保留限宽居中,与聊天内容对齐 -->
        <div class="chat-inner">
          <Composer />
        </div>
      </div>
      <!-- 常驻挂载:折叠时只隐藏,保留标签页与内嵌网页状态;全屏时占满主区域 -->
      <ToolSidebar v-show="state.toolbarVisible" :fullscreen="state.toolbarFullscreen" />
    </div>
    <CredentialsDialog v-if="state.credentialsDialogVisible" />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--bg);
}

.main-row {
  display: flex;
  flex: 1;
  min-height: 0;
}

.chat-col {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

/* 对话区:撑满列宽,滚动条贴对话列右缘,锚点相对它定位 */
.chat-body {
  display: flex;
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

/* 输入区限宽居中:与聊天内容对齐,不参与滚动 */
.chat-inner {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
}
</style>
