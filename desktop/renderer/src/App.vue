<script setup lang="ts">
import { onMounted } from 'vue'
import ChatLog from './components/ChatLog.vue'
import Composer from './components/Composer.vue'
import CredentialsDialog from './components/CredentialsDialog.vue'
import ModelPanel from './components/ModelPanel.vue'
import PermissionDialog from './components/PermissionDialog.vue'
import Sidebar from './components/Sidebar.vue'
import TitleBar from './components/TitleBar.vue'
import { bootstrap, state } from './store'

onMounted(() => {
  void bootstrap()
})
</script>

<template>
  <div class="app">
    <TitleBar />
    <ModelPanel v-if="state.modelPanelVisible" />
    <div class="main-row">
      <Sidebar v-if="state.sidebarVisible" />
      <div class="chat-col">
        <div class="chat-inner">
          <ChatLog />
          <Composer />
        </div>
      </div>
    </div>
    <PermissionDialog />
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
