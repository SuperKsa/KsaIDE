<script setup>
// 新建 Agent 弹窗：名称 + 角色
import { onMounted, ref } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloButton from '../common/SoloButton.vue';

const emit = defineEmits(['close']);
const appStore = useAppStore();
const nameEl = ref(null);
const roleEl = ref(null);

const create = () => {
  const name = nameEl.value ? nameEl.value.value.trim() : '';
  const role = roleEl.value ? roleEl.value.value.trim() || 'coder' : 'coder';
  if (!name) return;
  emit('close');
  appStore.createAgent(name, role);
};

onMounted(() => { if (nameEl.value) nameEl.value.focus(); });
</script>

<template>
  <div class="solo-modal-body">
    <div class="agent-form">
      <input ref="nameEl" class="msg-edit-input" placeholder="名称（如 frontend-1）" />
      <input ref="roleEl" class="msg-edit-input" value="coder" placeholder="角色（如 coder / reviewer）" />
    </div>
  </div>
  <div class="solo-modal-footer">
    <SoloButton label="取消" @click="emit('close')" />
    <SoloButton label="创建" kind="primary" @click="create" />
  </div>
</template>
