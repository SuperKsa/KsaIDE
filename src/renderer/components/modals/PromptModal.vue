<script setup>
// 单输入弹窗：重命名 / 新建文件 / 新建文件夹 / 编辑消息 / 收敛子会议等
import { onMounted, ref } from 'vue';
import SoloButton from '../common/SoloButton.vue';

const props = defineProps({
  initial: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  multiline: { type: Boolean, default: false },
  rows: { type: Number, default: 3 },
  inputClass: { type: String, default: 'menu-prompt-input' },
  confirmLabel: { type: String, default: '确定' },
  confirmKind: { type: String, default: 'primary' },
  onSubmit: { type: Function, default: null },
});
const emit = defineEmits(['close']);
const inputEl = ref(null);

const submit = () => {
  // 直接读 DOM 值：兼容外部程序化赋值（自动化探针 / 粘贴回填）
  const value = inputEl.value ? inputEl.value.value.trim() : '';
  if (!value) return;
  emit('close');
  if (props.onSubmit) props.onSubmit(value);
};

onMounted(() => {
  if (!inputEl.value) return;
  inputEl.value.focus();
  inputEl.value.select();
});
</script>

<template>
  <div class="solo-modal-body">
    <textarea
      v-if="props.multiline"
      ref="inputEl"
      :class="inputClass"
      :rows="rows"
      :placeholder="placeholder"
      :value="initial"
    ></textarea>
    <input
      v-else
      ref="inputEl"
      :class="inputClass"
      type="text"
      :placeholder="placeholder"
      :value="initial"
    />
  </div>
  <div class="solo-modal-footer">
    <SoloButton label="取消" @click="emit('close')" />
    <SoloButton :label="confirmLabel" :kind="confirmKind" @click="submit" />
  </div>
</template>
