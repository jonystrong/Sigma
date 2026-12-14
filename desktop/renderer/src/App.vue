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
      <Sidebar v-if="state.sidebarVisible" />
      <div class="chat-col">
        <ChatHeader />
        <div class="chat-body">
          <div class="chat-inner">
            <ChatLog />
            <Composer />
          </div>
        </div>
      </div>
      <ToolSidebar v-if="state.toolbarVisible" />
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

/* 对话区外层:锚点栏相对它定位,避开 chat-inner 的限宽 */
.chat-body {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 0;
}

/* 对话区限宽居中:宽窗口下行长可控,滚动条贴列边缘 */
.chat-inner {
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
  min-height: 0;
}
</style>
