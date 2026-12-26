import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import {
  getAllProjects, getProject, saveProject, deleteProject,
  savePhoto, getPhotosByProject, getPhotosByItem, getAllPhotos,
  deletePhoto, getSetting, setSetting, DEFAULT_WATERMARK, uid
} from '@/utils/db'

export const useProjectStore = defineStore('project', () => {
  const projects = ref([])
  const current = ref(null)
  const loading = ref(false)
  const watermarkConfig = ref({ ...DEFAULT_WATERMARK })
  // 串行化写入：避免上一页自动保存尚未落库时下一页立即读取到旧数据
  let pendingSave = Promise.resolve()

  const totalProjects = computed(() => projects.value.length)

  async function loadProjects() {
    loading.value = true
    try {
      projects.value = await getAllProjects()
    } finally {
      loading.value = false
    }
  }

  async function loadProject(id) {
    try { await pendingSave } catch (e) { /* ignore */ }
    current.value = await getProject(id) || null
    return current.value
  }

  async function addProject(project) {
    await saveProject(project)
    await loadProjects()
    return project
  }

  async function updateProject(project) {
    const task = (async () => {
      await saveProject(project)
      if (current.value && current.value.id === project.id) {
        // 保持同一响应式对象引用，避免正在编辑的页面/子节点引用失效
        current.value.updatedAt = project.updatedAt
      }
      await loadProjects()
    })()
    pendingSave = task.then(() => {}, () => {})
    return task
  }

  async function removeProject(id) {
    await deleteProject(id)
    if (current.value?.id === id) current.value = null
    await loadProjects()
  }

  async function addPhoto(photo) {
    await savePhoto(photo)
  }

  async function getProjectPhotos(projectId) {
    return getPhotosByProject(projectId)
  }

  async function getItemPhotos(itemId) {
    return getPhotosByItem(itemId)
  }

  async function removePhoto(id) {
    await deletePhoto(id)
  }

  async function loadSettings() {
    const saved = await getSetting('watermark', null)
    if (saved) watermarkConfig.value = { ...DEFAULT_WATERMARK, ...saved }
  }

  async function saveWatermark(config) {
    watermarkConfig.value = { ...DEFAULT_WATERMARK, ...config }
    await setSetting('watermark', watermarkConfig.value)
  }

  /** 统计工程照片数量 */
  async function projectPhotoCount(projectId) {
    const photos = await getPhotosByProject(projectId)
    return photos.length
  }

  return {
    projects, current, loading, watermarkConfig, totalProjects,
    loadProjects, loadProject, addProject, updateProject, removeProject,
    addPhoto, getProjectPhotos, getItemPhotos, removePhoto,
    loadSettings, saveWatermark, projectPhotoCount
  }
})
