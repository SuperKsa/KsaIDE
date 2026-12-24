// 打开主卡片文档/产出物：相对路径补全为项目绝对路径，在右侧编辑器读取真实文件
import { useAppStore } from '@/stores/appStore.js';
import { useRightStore } from '@/stores/rightStore.js';

const isAbsolute = (target) => /^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/');

export function resolveProjectFile(appStore, relativePath) {
  if (!relativePath) return '';
  if (isAbsolute(relativePath)) return relativePath;
  const root = String(appStore.projectRoot || '').replace(/[\\/]+$/, '');
  if (!root) return relativePath;
  if (appStore.projectKind === 'remote') return `${root}/${relativePath.replace(/\\/g, '/')}`;
  return `${root}\\${relativePath.replace(/^[\\/]+/, '').replace(/\//g, '\\')}`;
}

export function openMissionDoc(doc) {
  if (!doc || !doc.path) return;
  const appStore = useAppStore();
  const rightStore = useRightStore();
  const absolute = resolveProjectFile(appStore, doc.path);
  const title = doc.name || String(doc.path).split(/[\\/]/).pop();
  rightStore.openFile(absolute, title);
  appStore.setRightMainView('editor');
}
