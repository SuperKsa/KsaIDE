// 岗位配置来源：统一读取 IdeSkill agents（/api/ide-skill），供工作安排、任务看板等界面复用，前端不再写死岗位表
import { ref, watch } from 'vue';
import { getJson } from '@/api/client.js';
import { useAppStore } from '@/stores/appStore.js';

export function useSkillRoles() {
  const appStore = useAppStore();
  const roles = ref([]);

  const loadRoles = async () => {
    if (!appStore.coreLan || roles.value.length) return;
    try {
      const summary = await getJson(appStore.coreLan, '/api/ide-skill');
      const agents = summary && Array.isArray(summary.agents) ? summary.agents : [];
      roles.value = agents
        .filter((agent) => agent && agent.id)
        .map((agent) => ({ code: agent.id, label: agent.roleLabel || agent.id }));
    } catch (error) {
      console.warn('[useSkillRoles] 读取岗位配置失败:', error.message);
    }
  };

  loadRoles();
  watch(() => appStore.coreLan, (lan) => { if (lan) loadRoles(); });
  return { roles, loadRoles };
}
