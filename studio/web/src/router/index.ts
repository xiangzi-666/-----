import { createRouter, createWebHistory } from 'vue-router';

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
      component: () => import('../views/ProjectsView.vue'),
      meta: { title: '项目中心' },
    },
    {
      path: '/projects/:id/workbench',
      name: 'workbench',
      component: () => import('../views/WorkbenchView.vue'),
      meta: { title: '三步制作台', wide: true },
    },
    {
      path: '/review',
      name: 'review',
      component: () => import('../views/ReviewView.vue'),
      meta: { title: '审片队列', wide: true },
    },
    {
      path: '/assets',
      name: 'assets',
      component: () => import('../views/AssetsView.vue'),
      meta: { title: '统一资产库' },
    },
    {
      path: '/knowledge',
      name: 'knowledge',
      component: () => import('../views/KnowledgeView.vue'),
      meta: { title: '知识进化' },
    },
    {
      path: '/operations',
      name: 'operations',
      component: () => import('../views/OperationsView.vue'),
      meta: { title: '选题与运营' },
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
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
