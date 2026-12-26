<script setup>
import { ref, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getAllPhotos, deletePhoto } from '@/utils/db'
import { isNative, saveImageToGalleryNative } from '@/utils/camera'
import dayjs from 'dayjs'
import { askConfirm } from '@/utils/confirm'

const route = useRoute()
const router = useRouter()
const photo = ref(null)
const toast = ref('')
const saving = ref(false)
let toastTimer = null

function showToast(m) {
  toast.value = m
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2600)
}

function browserDownload(dataUrl, fileName) {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
}

/**
 * 保存图片到系统相册：
 * 旧实现用 <a download> 下载 dataURL，安卓 WebView 中不会写入系统相册（且 data: 下载常被拦截），
 * 所以系统相册里找不到。现改为原生 MediaStore 写入 Pictures/清单相机，并通知媒体库扫描。
 */
async function share() {
  if (!photo.value || saving.value) return
  const fileName = `工程照片_${dayjs(photo.value.createdAt).format('YYYYMMDD_HHmmss')}.jpg`
  if (isNative) {
    saving.value = true
    try {
      const res = await saveImageToGalleryNative(photo.value.dataUrl, fileName)
      showToast(`已保存到相册：${res.name || fileName}（相册 → 清单相机）`)
    } catch (e) {
      const msg = (e && e.message) || '未知错误'
      showToast(`保存失败：${msg}`)
    } finally {
      saving.value = false
    }
    return
  }
  // 浏览器调试环境：直接下载
  try {
    browserDownload(photo.value.dataUrl, fileName)
    showToast('已保存图片')
  } catch (e) {
    showToast('保存失败')
  }
}

async function remove() {
  const ok = await askConfirm({
    title: '删除照片',
    message: '确定删除这张照片？删除后无法恢复。',
    confirmText: '删除',
    cancelText: '取消',
    danger: true
  })
  if (!ok) return
  await deletePhoto(route.params.id)
  router.back()
}

onMounted(async () => {
  const photos = await getAllPhotos()
  photo.value = photos.find(p => p.id === route.params.id) || null
})
</script>

<template>
  <div class="page photo-page" v-if="photo">
    <header class="nav-bar">
      <span class="nav-btn" @click="router.back()">‹</span>
      <span class="title">照片详情</span>
      <span class="nav-btn nav-del" @click="remove">删除</span>
    </header>
    <div class="photo-wrap">
      <img :src="photo.dataUrl" />
    </div>
    <div class="info">
      <div class="info-row"><span class="label">拍摄时间</span><span>{{ dayjs(photo.createdAt).format('YYYY-MM-DD HH:mm:ss') }}</span></div>
      <div class="info-row"><span class="label">水印内容</span><span class="wm">{{ photo.watermarkText }}</span></div>
      <div class="info-row" v-if="photo.note"><span class="label">备注</span><span>{{ photo.note }}</span></div>
    </div>
    <div class="actions">
      <button class="btn btn-primary btn-block" :disabled="saving" @click="share">{{ saving ? '正在保存…' : '保存图片到相册' }}</button>
      <div class="save-hint">保存后可在手机「相册 / 图库」的「清单相机」相册中查看</div>
    </div>
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.photo-page {
  background: linear-gradient(180deg, #0E1D38 0%, #132746 60%, #173159 100%);
  min-height: 100vh;
}
.photo-page .nav-bar { background: var(--nav-gradient); }
.nav-del {
  font-size: 13px !important;
  padding: 0 11px;
  min-width: 0 !important;
  min-height: 30px;
  border-radius: 999px !important;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.2);
}
.photo-wrap {
  display: flex; align-items: center; justify-content: center;
  min-height: 52vh;
  padding: 14px 10px;
}
.photo-wrap img {
  max-width: 100%;
  max-height: 65vh;
  border-radius: 10px;
  box-shadow: 0 12px 34px rgba(0, 0, 0, 0.45);
}
.info {
  background: #fff;
  padding: 14px 16px;
  border-radius: 18px 18px 0 0;
  border-top: 1px solid rgba(255, 255, 255, 0.5);
}
.info-row {
  display: flex; gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid #EDF3FB;
  font-size: 13px;
  color: var(--text);
  line-height: 1.55;
}
.info-row:last-child { border-bottom: none; }
.info-row .label { color: var(--text-light); width: 70px; flex-shrink: 0; font-weight: 500; }
.info-row .wm { white-space: pre-line; line-height: 1.6; }
.actions { padding: 12px 14px 20px; background: #fff; min-height: 100px; }
.save-hint { font-size: 11px; color: var(--text-light); text-align: center; margin-top: 9px; line-height: 1.55; }
</style>
