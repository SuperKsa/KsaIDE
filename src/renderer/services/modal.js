// 统一弹窗服务：页面通过 openModal({ title, width, className, component, props }) 打开，由 ModalHost.vue 渲染
import { ref } from 'vue';

export const modalState = ref(null);
let modalSeq = 0;

export function openModal(spec) {
  modalSeq += 1;
  modalState.value = {
    id: modalSeq,
    width: 420,
    title: '',
    className: '',
    component: null,
    props: {},
    ...spec,
  };
  return modalState.value.id;
}

export function closeModal() {
  modalState.value = null;
}
