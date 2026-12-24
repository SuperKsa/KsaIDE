<script setup>
// 连接远程主机表单弹窗：提交失败保留弹窗并展示服务端可读错误
import { computed, onMounted, reactive, ref } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloButton from '../common/SoloButton.vue';

const props = defineProps({ initial: { type: Object, default: () => ({}) } });
const emit = defineEmits(['close']);
const appStore = useAppStore();

const form = reactive({
  host: props.initial.host || '',
  port: props.initial.port || 22,
  user: props.initial.user || '',
  authType: props.initial.authType === 'key' ? 'key' : 'password',
  password: '',
  privateKeyPath: props.initial.privateKeyPath || '',
  root: props.initial.root || '.',
});
const errorText = ref('');
const connecting = ref(false);
const isPassword = computed(() => form.authType === 'password');
const isKey = computed(() => form.authType === 'key');
const hostInput = ref(null);

const connect = () => {
  errorText.value = '';
  connecting.value = true;
  appStore.connectRemote({
    host: form.host.trim(),
    port: Number(form.port) || 22,
    user: form.user.trim(),
    authType: form.authType,
    password: form.password,
    privateKeyPath: form.privateKeyPath.trim(),
    root: form.root.trim() || '.',
  })
    .then(() => emit('close'))
    .catch((error) => {
      errorText.value = error.message || '连接失败';
      connecting.value = false;
    });
};

onMounted(() => { if (hostInput.value) hostInput.value.focus(); });
</script>

<template>
  <div class="solo-modal-body">
    <div class="remote-form">
      <div class="remote-field">
        <label class="remote-label">主机 *</label>
        <input ref="hostInput" v-model="form.host" class="menu-prompt-input" placeholder="例如 192.168.1.10 或 example.com" />
      </div>
      <div class="remote-field">
        <label class="remote-label">端口</label>
        <input v-model="form.port" class="menu-prompt-input" placeholder="22" />
      </div>
      <div class="remote-field">
        <label class="remote-label">用户名 *</label>
        <input v-model="form.user" class="menu-prompt-input" placeholder="登录用户名" />
      </div>
      <div class="remote-field">
        <label class="remote-label">认证方式</label>
        <select v-model="form.authType" class="menu-prompt-input remote-select">
          <option value="password">密码认证</option>
          <option value="key">私钥认证</option>
        </select>
      </div>
      <div v-show="isPassword" class="remote-field">
        <label class="remote-label">密码</label>
        <input v-model="form.password" type="password" class="menu-prompt-input" placeholder="登录密码" />
      </div>
      <div v-show="isKey" class="remote-field">
        <label class="remote-label">私钥路径</label>
        <input v-model="form.privateKeyPath" class="menu-prompt-input" placeholder="私钥文件绝对路径（如 C:\Users\you\.ssh\id_rsa）" />
      </div>
      <div class="remote-field">
        <label class="remote-label">远程目录</label>
        <input v-model="form.root" class="menu-prompt-input" placeholder="远程工作目录（默认 . 即家目录）" />
        <div class="remote-hint">连接成功后自动解析为绝对路径</div>
      </div>
      <div class="remote-error">{{ errorText }}</div>
    </div>
  </div>
  <div class="solo-modal-footer">
    <SoloButton label="取消" @click="emit('close')" />
    <SoloButton :label="connecting ? '连接中…' : '连接'" kind="primary" :disabled="connecting" @click="connect" />
  </div>
</template>
