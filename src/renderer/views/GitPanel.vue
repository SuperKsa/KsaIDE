<script setup>
// 源代码管理视图：分支 + 变更列表 + 选中文件差异 + 提交输入（合并进资源管理器侧栏 TAB）
import { computed, ref } from 'vue';
import { useRightStore } from '@/stores/rightStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';
import SoloIconButton from '@/components/common/SoloIconButton.vue';
import SoloButton from '@/components/common/SoloButton.vue';

const rightStore = useRightStore();
const selectedPath = ref(null);
const inputEl = ref(null);

const git = computed(() => rightStore.git);
const gitFiles = computed(() => (git.value && git.value.files ? git.value.files : []));
const branchText = computed(() => (git.value ? `分支 ${git.value.branch}` : '未连接'));
const diffText = computed(() => {
  if (rightStore.gitDiff) return rightStore.gitDiff.text || `${rightStore.gitDiff.path} 无未提交差异`;
  return '选择变更文件查看差异';
});

const selectFile = (file) => {
  selectedPath.value = file.path;
  rightStore.selectGitFile(file.path);
};
const commit = () => {
  const msg = inputEl.value ? inputEl.value.value.trim() : '';
  if (!msg) return;
  rightStore.commitGit(msg).then(() => {
    if (inputEl.value) inputEl.value.value = '';
  });
};
</script>

<template>
  <div class="source-control-view">
    <div class="git-head">
      <SoloIcon name="git" :size="13" />
      <span class="git-branch">{{ branchText }}</span>
      <span v-if="git" class="git-tip">{{ rightStore.gitTip }}</span>
      <SoloIconButton icon="refresh" title="刷新变更" @click="rightStore.refreshGit()" />
    </div>
    <template v-if="git">
      <div class="git-status">
        <div v-if="!gitFiles.length" class="git-empty">工作区干净，无变更</div>
        <div
          v-for="file in gitFiles"
          :key="file.path"
          class="git-status-row"
          :class="{ 'git-status-row--active': file.path === selectedPath }"
          @click="selectFile(file)"
        >
          <span class="git-code">{{ file.code }}</span>
          <span class="git-path">{{ file.path }}</span>
        </div>
      </div>
      <pre class="git-diff">{{ diffText }}</pre>
      <div class="git-commit">
        <input ref="inputEl" class="git-commit-input" type="text" placeholder="提交说明…" @keydown.enter.prevent="commit" />
        <SoloButton label="提交" kind="primary" @click="commit" />
      </div>
    </template>
    <div v-else class="git-empty git-empty--unavailable">{{ rightStore.gitTip || '当前项目不是 git 仓库' }}</div>
  </div>
</template>
