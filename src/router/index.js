import { createRouter, createWebHashHistory } from 'vue-router'

const routes = [
  { path: '/', name: 'home', component: () => import('@/views/HomeView.vue'), meta: { title: '我的工程' } },
  { path: '/import', name: 'import', component: () => import('@/views/ImportView.vue'), meta: { title: '导入清单' } },
  { path: '/drawing-import', name: 'drawingImport', component: () => import('@/views/DrawingImportView.vue'), meta: { title: '导入图纸' } },
  { path: '/project/:id', name: 'project', component: () => import('@/views/ProjectView.vue'), meta: { title: '工程详情' } },
  { path: '/project/:id/drawings', name: 'drawingBrowse', component: () => import('@/views/DrawingBrowseView.vue'), meta: { title: '本工程图纸' } },
  { path: '/project/:id/single/:singleId', name: 'single', component: () => import('@/views/SingleView.vue'), meta: { title: '单项工程' } },
  { path: '/project/:id/single/:singleId/drawings', name: 'drawingBrowseSingle', component: () => import('@/views/DrawingBrowseView.vue'), meta: { title: '本单项工程图纸' } },
  { path: '/project/:id/single/:singleId/unit/:unitId', name: 'unit', component: () => import('@/views/UnitView.vue'), meta: { title: '单位工程' } },
  { path: '/project/:id/single/:singleId/unit/:unitId/drawings', name: 'drawingBrowseUnit', component: () => import('@/views/DrawingBrowseView.vue'), meta: { title: '本单位工程图纸' } },
  { path: '/item/:projectId/:divisionId/:sectionId/:itemId', name: 'item', component: () => import('@/views/ItemView.vue'), meta: { title: '清单项' } },
  { path: '/gallery', name: 'gallery', component: () => import('@/views/GalleryView.vue'), meta: { title: '图库' } },
  { path: '/settings', name: 'settings', component: () => import('@/views/SettingsView.vue'), meta: { title: '设置' } },
  { path: '/photo/:id', name: 'photo', component: () => import('@/views/PhotoView.vue'), meta: { title: '照片详情' } }
]

export default createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    // 返回上一页时恢复原滚动位置（SingleView 还会按缓存再做一次精确恢复）
    if (savedPosition) return savedPosition
    return { top: 0 }
  }
})
