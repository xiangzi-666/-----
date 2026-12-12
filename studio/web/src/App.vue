<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NConfigProvider,
  NMessageProvider,
  NDialogProvider,
  NTag,
  NBadge,
  NButton,
  NSpace,
  NText,
  darkTheme,
  type GlobalThemeOverrides,
} from 'naive-ui';
import { useAppStore } from './stores/app';
import { useProjectsStore } from './stores/projects';

const route = useRoute();
const router = useRouter();
const appStore = useAppStore();
const projectsStore = useProjectsStore();

const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#e2a94e',
    primaryColorHover: '#f0bc66',
    primaryColorPressed: '#c99137',
    primaryColorSuppl: '#e2a94e',
    infoColor: '#79a7c9',
    successColor: '#46b884',
    warningColor: '#e5a93b',
    errorColor: '#e05c5c',
    bodyColor: '#0e1013',
    cardColor: '#14171b',
    modalColor: '#14171b',
    popoverColor: '#191c21',
    tableColor: '#14171b',
    inputColor: '#191c21',
    actionColor: '#191c21',
    hoverColor: '#20252c',
    borderColor: '#272c33',
    dividerColor: '#1f242a',
    textColorBase: '#e9e6df',
    textColor1: '#e9e6df',
    textColor2: '#b6b2aa',
    textColor3: '#8a867f',
    borderRadius: '8px',
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "PingFang SC", sans-serif',
    fontFamilyMono: '"Cascadia Mono", Consolas, "Courier New", monospace',
  },
  Layout: {
    color: '#0e1013',
    headerColor: '#14171b',
    siderColor: '#14171b',
    headerBorderColor: '#1f242a',
    siderBorderColor: '#1f242a',
  },
  Card: {
    color: '#14171b',
    borderColor: '#1f242a',
  },
  Drawer: {
    color: '#14171b',
  },
  Tabs: {
    tabTextColorLine: '#b6b2aa',
    tabTextColorActiveLine: '#e2a94e',
    tabTextColorHoverLine: '#e9e6df',
    barColor: '#e2a94e',
  },
};

const activeNav = computed(() => {
  if (route.name === 'workbench') return 'workbench';
  if (route.name === 'review') return 'review';
  if (route.name === 'assets') return 'assets';
  if (route.name === 'knowledge') return 'knowledge';
  if (route.name === 'operations') return 'operations';
  if (route.name === 'settings') return 'settings';
  return 'projects';
});

const targetWorkbenchProjectId = computed(() => {
  if (typeof route.params.id === 'string' && route.params.id) return route.params.id;
  if (appStore.context.projectId) return appStore.context.projectId;
  return projectsStore.projects[0]?.id ?? null;
});

function goNav(key: 'projects' | 'workbench' | 'review' | 'assets' | 'knowledge' | 'operations' | 'settings') {
  if (key === 'projects') {
    void router.push('/projects');
    return;
  }
  if (key === 'workbench') {
    if (targetWorkbenchProjectId.value) {
      void router.push(`/projects/${encodeURIComponent(targetWorkbenchProjectId.value)}/workbench`);
    } else {
      void router.push('/projects');
    }
    return;
  }
  if (key === 'review') {
    void router.push('/review');
    return;
  }
  if (key === 'assets') {
    void router.push('/assets');
    return;
  }
  if (key === 'knowledge') {
    void router.push('/knowledge');
    return;
  }
  if (key === 'operations') {
    void router.push('/operations');
    return;
  }
  void router.push('/settings');
}

const healthTagType = computed(() => {
  if (appStore.healthState === 'down') return 'error';
  if (appStore.healthState === 'degraded') return 'warning';
  return 'success';
});

const healthLabel = computed(() => {
  if (appStore.backendDown) return '后端不可用';
  if (!appStore.health.length) return '检测服务中…';
  const base = `服务 ${appStore.readyCount}/${appStore.health.length} 就绪`;
  return appStore.notConfiguredCount
    ? `${base} · ${appStore.notConfiguredCount} 未配置`
    : base;
});

onMounted(() => {
  appStore.startPolling();
  if (!projectsStore.projects.length) {
    void projectsStore.load(true);
  }
});

onUnmounted(() => {
  appStore.stopPolling();
});
</script>

<template>
  <NConfigProvider :theme="darkTheme" :theme-overrides="themeOverrides">
    <NMessageProvider>
      <NDialogProvider>
        <div class="app-shell">
          <header class="app-topbar">
            <div class="topbar-brand" @click="goNav('projects')">
              <span class="brand-dot" />
              <span>像素动画创作工作台</span>
            </div>

            <div class="topbar-breadcrumb">
              <template v-if="appStore.context.projectName || appStore.context.projectId">
                <span class="crumb-item">
                  项目：<strong>{{ appStore.context.projectName ?? appStore.context.projectId?.slice(0, 8) }}</strong>
                </span>
                <template v-if="appStore.context.planLabel">
                  <span class="crumb-sep">/</span>
                  <span class="crumb-item">
                    版本 {{ appStore.context.planLabel }}
                    <NTag v-if="appStore.context.planStatus" size="tiny" :bordered="false" style="margin-left: 4px">
                      {{ appStore.context.planStatus }}
                    </NTag>
                  </span>
                </template>
                <template v-if="appStore.context.shotLabel">
                  <span class="crumb-sep">/</span>
                  <span class="crumb-item">镜头 {{ appStore.context.shotLabel }}</span>
                </template>
              </template>
              <NText v-else depth="3" style="font-size: 12px">
                未选择项目 — 在「项目中心」新建或打开作品
              </NText>
            </div>

            <div class="topbar-right">
              <NSpace align="center" :size="10" :wrap="false">
                <NButton
                  v-if="appStore.activeJobCount > 0"
                  size="tiny"
                  type="primary"
                  secondary
                  round
                  @click="goNav(targetWorkbenchProjectId ? 'workbench' : 'review')"
                >
                  <NBadge :value="appStore.activeJobCount" type="warning" :offset="[6, -2]">
                    <span style="padding-right: 4px">后台制作中</span>
                  </NBadge>
                </NButton>

                <NTag
                  size="small"
                  round
                  :type="healthTagType"
                  style="cursor: pointer"
                  @click="goNav('settings')"
                >
                  {{ healthLabel }}
                </NTag>
              </NSpace>
            </div>
          </header>

          <div class="app-body">
            <aside class="app-sider">
              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'projects' }"
                @click="goNav('projects')"
              >
                <b>项目中心</b>
                <span>作品管理与新建</span>
              </button>

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'workbench' }"
                @click="goNav('workbench')"
              >
                <b>三步制作台</b>
                <span>剧本 · 分镜 · 制作</span>
              </button>

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'review' }"
                @click="goNav('review')"
              >
                <b>审片队列</b>
                <span>批注 · 返工 · 导出</span>
              </button>

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'assets' }"
                @click="goNav('assets')"
              >
                <b>统一资产库</b>
                <span>角色 · 场景 · 参考</span>
              </button>

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'knowledge' }"
                @click="goNav('knowledge')"
              >
                <b>知识进化</b>
                <span>拆解 · 规则 · 对照</span>
              </button>

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'operations' }"
                @click="goNav('operations')"
              >
                <b>选题与运营</b>
                <span>选题 · 定时 · 发布</span>
              </button>

              <div style="flex: 1" />

              <button
                type="button"
                class="rail-item"
                :class="{ active: activeNav === 'settings' }"
                @click="goNav('settings')"
              >
                <b>系统设置</b>
                <span>模型 · 角色 · 健康</span>
              </button>
            </aside>

            <main class="app-content">
              <router-view />
            </main>
          </div>
        </div>
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>

<style scoped>
.app-shell {
  height: 100vh;
  width: 100vw;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}

.app-topbar {
  height: 48px;
  padding: 0 16px;
  display: flex;
  align-items: center;
  gap: 16px;
  flex-shrink: 0;
  background: var(--panel);
  border-bottom: 1px solid var(--line-soft);
}

.topbar-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 650;
  font-size: 14px;
  letter-spacing: 0.3px;
  white-space: nowrap;
  cursor: pointer;
}

.brand-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 8px rgba(226, 169, 78, 0.55);
}

.topbar-breadcrumb {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  white-space: nowrap;
}

.crumb-item {
  font-size: 12.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
}

.crumb-sep {
  color: var(--text-3);
}

.topbar-right {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-width: 220px;
}

.app-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.app-sider {
  width: 164px;
  flex-shrink: 0;
  background: var(--panel);
  border-right: 1px solid var(--line-soft);
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
}

.app-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
  height: 100%;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.rail-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  transition: background 0.14s, border-color 0.14s;
}

.rail-item b {
  font-size: 13px;
  font-weight: 600;
}

.rail-item span {
  font-size: 11px;
  color: var(--text-3);
}

.rail-item:hover {
  background: var(--raised);
}

.rail-item.active {
  background: var(--accent-dim);
  border-color: rgba(226, 169, 78, 0.36);
}

.rail-item.active b {
  color: var(--accent);
}

.rail-item.active span {
  color: var(--text-2);
}
</style>
