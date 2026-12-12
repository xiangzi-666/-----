import { createRouter, createWebHistory } from 'vue-router';

import ProjectsView from '../views/ProjectsView.vue';
import WorkbenchView from '../views/WorkbenchView.vue';
import ReviewView from '../views/ReviewView.vue';
import AssetsView from '../views/AssetsView.vue';
import KnowledgeView from '../views/KnowledgeView.vue';
import OperationsView from '../views/OperationsView.vue';
import SettingsView from '../views/SettingsView.vue';

const router = createRouter({
  history: createWebHistory('/'),
  routes: [
    {
      path: '/',
      redirect: '/projects',
    },
    {
      path: '/projects',
      name: 'projects',
      component: ProjectsView,
      meta: { title: '项目中心' },
    },
    {
      path: '/projects/:id/workbench',
      name: 'workbench',
      component: WorkbenchView,
      meta: { title: '三步制作台', wide: true },
    },
    {
      path: '/review',
      name: 'review',
      component: ReviewView,
      meta: { title: '审片队列', wide: true },
    },
    {
      path: '/assets',
      name: 'assets',
      component: AssetsView,
      meta: { title: '统一资产库' },
    },
    {
      path: '/knowledge',
      name: 'knowledge',
      component: KnowledgeView,
      meta: { title: '知识进化' },
    },
    {
      path: '/operations',
      name: 'operations',
      component: OperationsView,
      meta: { title: '选题与运营' },
    },
    {
      path: '/settings',
      name: 'settings',
      component: SettingsView,
      meta: { title: '系统设置' },
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/projects',
    },
  ],
});

router.afterEach((to) => {
  const title = typeof to.meta?.title === 'string' ? to.meta.title : '工作台';
  document.title = `${title} · 像素动画创作工作台`;
});

export default router;
