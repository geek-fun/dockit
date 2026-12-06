import { createRouter, createWebHistory } from 'vue-router';

const router = createRouter({
  history: createWebHistory(),
  scrollBehavior: () => ({ left: 0, top: 0 }),
  routes: [
    {
      path: '/',
      name: 'Layout',
      meta: {
        keepAlive: false,
      },
      component: () => import('../layout/index.vue'),
      redirect: '/connect',
      children: [
        {
          name: 'Connect',
          path: '/connect/:filePath?',
          meta: {
            titleKey: 'aside.connect',
            keepAlive: true,
          },
          component: () => import('../views/connect/index.vue'),
        },
        {
          name: 'Manage',
          path: '/manage',
          meta: {
            titleKey: 'aside.manage',
            keepAlive: false,
          },
          component: () => import('../views/manage/index.vue'),
        },
        {
          name: 'History',
          path: '/history',
          meta: {
            titleKey: 'aside.history',
            keepAlive: false,
          },
          component: () => import('../views/history/index.vue'),
        },
        {
          name: 'Setting',
          path: '/setting',
          meta: {
            titleKey: 'aside.setting',
            keepAlive: false,
          },
          component: () => import('../views/setting/index.vue'),
        },
        {
          name: 'File',
          path: '/file',
          meta: {
            titleKey: 'aside.file',
            keepAlive: false,
          },
          component: () => import('../views/file/index.vue'),
        },
        {
          name: 'ImportExport',
          path: '/import-export',
          meta: {
            titleKey: 'aside.importExport',
            keepAlive: true,
          },
          component: () => import('../views/import-export/index.vue'),
        },
        {
          name: 'DataStudio',
          path: '/data-studio',
          meta: {
            titleKey: 'aside.dataStudio',
            keepAlive: false,
          },
          component: () => import('../views/data-studio/index.vue'),
        },
      ],
    },
  ],
});

export { router };
