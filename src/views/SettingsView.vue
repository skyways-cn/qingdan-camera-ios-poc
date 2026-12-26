<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { useProjectStore } from '@/stores/project'
import { getAllProjects, getAllPhotos, getAllDrawingsWithData, getSetting, setSetting } from '@/utils/db'
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem'
import { isNative } from '@/utils/camera'
import { buildBackupKc, parseKcText, summarizeKc, restoreBackupKc, saveAndShareExport } from '@/utils/exporter'
import dayjs from 'dayjs'
import { APP_VERSION, APP_VERSION_CODE } from '@/version'

const store = useProjectStore()
const toast = ref('')
const cfg = ref({})

// 最近一次导出的全部工程备份固定保存在应用私有数据目录，供「从备份恢复」快速读取
const LAST_BACKUP_PATH = 'backups/latest_backup.kc'
const backupBusy = ref(false)
const restoreLoading = ref(false)
const restoring = ref(false)
const showRestore = ref(false)
const restoreKc = ref(null)
const restoreInfo = ref(null)
let offBack = null

function showToast(m) {
  toast.value = m
  setTimeout(() => { toast.value = '' }, 2600)
}

function formatTime(ms) {
  if (!ms) return ''
  const d = dayjs(Number(ms))
  return d.isValid() ? d.format('YYYY-MM-DD HH:mm:ss') : ''
}

function toggleField(key) {
  const fields = cfg.value.fields || (cfg.value.fields = [])
  const i = fields.indexOf(key)
  if (i >= 0) fields.splice(i, 1)
  else fields.push(key)
}

async function save() {
  await store.saveWatermark(cfg.value)
  showToast('设置已保存')
}

/**
 * 导出备份：把全部工程（含层级、清单项、备注和全部照片）打包为一个 .KC 文件。
 * 同时：保存一份到应用私有目录供「从备份恢复」快速读取；并打开系统分享面板可发送/另存。
 */
async function exportData() {
  if (backupBusy.value) return
  backupBusy.value = true
  try {
    const projects = await getAllProjects()
    if (!projects.length) { showToast('暂无工程数据可备份'); return }
    const photos = await getAllPhotos()
    const drawings = await getAllDrawingsWithData()
    const { fileName, text, projectCount, photoCount, drawingCount = 0, exportedAt } = buildBackupKc(projects, photos, drawings)
    const info = { fileName, savedAt: exportedAt, projectCount, photoCount, drawingCount, path: LAST_BACKUP_PATH }

    if (isNative) {
      await Filesystem.writeFile({
        path: LAST_BACKUP_PATH,
        data: text,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true
      })
      await setSetting('lastBackupInfo', info)
      let shared = true
      try {
        await saveAndShareExport({
          fileName,
          text,
          mimeType: 'application/octet-stream',
          title: '分享全部工程备份(.KC)'
        })
      } catch (e) {
        shared = false
      }
      const extra = drawingCount ? ` / ${drawingCount} 张图纸` : ''
      showToast(shared
        ? `备份已导出（${projectCount} 个工程 / ${photoCount} 张照片${extra}），可在分享面板发送或保存`
        : `备份已保存（${projectCount} 个工程 / ${photoCount} 张照片${extra}），但分享面板未能打开`)
    } else {
      // 浏览器调试环境：保存文本到设置存储并触发下载
      await setSetting('lastBackupInfo', { ...info, text })
      const blob = new Blob([text], { type: 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = fileName
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 8000)
      showToast(`备份已导出：${fileName}`)
    }
  } catch (e) {
    showToast('导出备份失败：' + ((e && e.message) || e))
  } finally {
    backupBusy.value = false
  }
}

/** 读取并识别最近一次「导出备份文件」生成的 .KC 文件 */
async function openRestore() {
  if (restoreLoading.value || restoring.value) return
  restoreLoading.value = true
  try {
    const info = await getSetting('lastBackupInfo', null)
    if (!info) {
      showToast('还没有导出过备份文件，请先点击「导出备份文件」')
      return
    }
    let text = ''
    if (isNative) {
      const res = await Filesystem.readFile({
        path: info.path || LAST_BACKUP_PATH,
        directory: Directory.Data,
        encoding: Encoding.UTF8
      })
      text = typeof res.data === 'string' ? res.data : (res.data ? await res.data.text() : '')
    } else {
      text = info.text || ''
    }
    if (!text) throw new Error('最近一次备份文件不存在或已被清理')
    const kc = parseKcText(text)
    const summary = summarizeKc(kc)
    if (!summary.isBackup) throw new Error('最近一次导出的不是全部工程备份文件')
    restoreKc.value = kc
    restoreInfo.value = {
      fileName: info.fileName || '全部工程备份.kc',
      savedAt: info.savedAt || Date.parse(kc.exportedAt) || 0,
      ...summary
    }
    showRestore.value = true
  } catch (e) {
    showToast('识别最近备份失败：' + ((e && e.message) || e))
  } finally {
    restoreLoading.value = false
  }
}

function closeRestore() {
  if (restoring.value) return
  showRestore.value = false
  restoreKc.value = null
  restoreInfo.value = null
}

async function confirmRestore() {
  if (!restoreKc.value || restoring.value) return
  restoring.value = true
  try {
    const res = await restoreBackupKc(restoreKc.value)
    await store.loadProjects()
    showRestore.value = false
    restoreKc.value = null
    restoreInfo.value = null
    showToast(`已恢复 ${res.projectCount} 个工程、${res.photoCount} 张照片${res.drawingCount ? `、${res.drawingCount} 张图纸` : ''}`)
  } catch (e) {
    showToast('恢复失败：' + ((e && e.message) || e))
  } finally {
    restoring.value = false
  }
}

onMounted(async () => {
  if (window.__gcRegisterBackInterceptor) {
    offBack = window.__gcRegisterBackInterceptor(() => {
      if (showRestore.value) { closeRestore(); return true }
      return false
    })
  }
  await store.loadSettings()
  cfg.value = JSON.parse(JSON.stringify(store.watermarkConfig))
})

onUnmounted(() => {
  if (offBack) { try { offBack() } catch (e) { /* ignore */ } offBack = null }
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn"></span>
      <span class="title">应用设置</span>
      <span class="nav-btn"></span>
    </header>

    <div class="section">
      <div class="section-title">水印设置</div>
      <div class="card">
        <div class="form-group">
          <label class="form-label">水印字段</label>
          <div class="checkbox-grid">
            <label v-for="f in [
              {key:'projectName',label:'工程名称'},
              {key:'divisionName',label:'单位工程'},
              {key:'sectionName',label:'分部分项'},
              {key:'itemName',label:'清单项'},
              {key:'time',label:'拍摄时间'}
            ]" :key="f.key" class="checkbox-item">
              <input type="checkbox" :checked="cfg.fields?.includes(f.key)" @change="toggleField(f.key)" /> {{ f.label }}
            </label>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label">位置信息</label>
          <label class="checkbox-item">
            <input type="checkbox" :checked="cfg.showGps" @change="cfg.showGps = $event.target.checked" />
            水印显示拍摄位置（地址 / 经纬度）
          </label>
          <p class="hint" style="margin-top:6px;">开启后拍照时自动获取当前位置并写入水印，首次使用需授权位置权限。</p>
        </div>
        <div class="form-group">
          <label class="form-label">自定义文字</label>
          <input :value="cfg.customText" class="form-input" placeholder="例如：施工单位 / 备注信息" @input="cfg.customText = $event.target.value" />
        </div>
        <div class="form-group">
          <label class="form-label">水印位置</label>
          <select v-model="cfg.position" class="form-input">
            <option value="bottom">左下</option>
            <option value="bottom-right">右下</option>
            <option value="top">左上</option>
            <option value="top-right">右上</option>
            <option value="center">居中</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">字体大小：{{ cfg.fontSize }}</label>
          <input type="range" v-model.number="cfg.fontSize" min="18" max="48" style="width:100%" />
        </div>
        <button class="btn btn-primary btn-block" @click="save">保存水印设置</button>
      </div>
    </div>

    <div class="section">
      <div class="section-title">数据管理</div>
      <div class="card">
        <button class="btn btn-primary btn-block data-btn" :disabled="backupBusy" @click="exportData">
          {{ backupBusy ? '正在打包全部工程…' : '📤 导出备份文件' }}
        </button>
        <button class="btn btn-outline btn-block data-btn" :disabled="restoreLoading || restoring" @click="openRestore">
          {{ restoreLoading ? '正在识别最近备份…' : '📥 从备份恢复' }}
        </button>
        <p class="hint">「导出备份文件」把全部工程（含清单项、备注、照片和图纸）打包为一个 .KC 文件，并打开分享面板可发送到 QQ / 微信或另存；「从备份恢复」直接识别并读取最近一次导出的备份文件，确认后恢复全部工程、照片与图纸。</p>
      </div>
    </div>

    <div class="section">
      <div class="card about">
        <div class="brand-logo">📷</div>
        <div class="app-name">清单相机</div>
        <div class="version">版本 {{ APP_VERSION }}<span class="version-code">（build {{ APP_VERSION_CODE }}）</span></div>
        <div class="desc">工程清单导入 · 现场拍照 · 水印留存</div>
      </div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>

    <div v-if="showRestore" class="modal-mask" @click.self="closeRestore">
      <div class="modal restore-modal">
        <div class="modal-title">从最近备份恢复</div>
        <div class="restore-file">{{ restoreInfo?.fileName }}</div>
        <div class="restore-stats">
          <div><strong>{{ restoreInfo?.projectCount || 0 }}</strong><span>工程</span></div>
          <div><strong>{{ restoreInfo?.singleCount || 0 }}</strong><span>单项工程</span></div>
          <div><strong>{{ restoreInfo?.itemCount || 0 }}</strong><span>清单项</span></div>
          <div><strong>{{ restoreInfo?.photoCount || 0 }}</strong><span>照片</span></div>
          <div v-if="restoreInfo?.drawingCount"><strong>{{ restoreInfo?.drawingCount }}</strong><span>图纸</span></div>
        </div>
        <div v-if="restoreInfo?.savedAt" class="restore-time">备份时间：{{ formatTime(restoreInfo.savedAt) }}</div>
        <div class="restore-warn">恢复后将用该备份覆盖当前全部工程与照片（水印设置不受影响），且无法撤销，请确认后再继续。</div>
        <div class="modal-actions">
          <button class="btn btn-ghost" :disabled="restoring" @click="closeRestore">取消</button>
          <button class="btn btn-primary" :disabled="restoring" @click="confirmRestore">{{ restoring ? '正在恢复…' : '确认恢复' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.section { padding: 14px 14px 0; }
.section-title {
  display: flex; align-items: center; gap: 7px;
  font-size: 13px; color: var(--text-secondary); font-weight: 700;
  letter-spacing: .3px; margin: 4px 2px 9px;
}
.section-title::before {
  content: ''; width: 4px; height: 14px; border-radius: 3px;
  background: var(--primary-gradient); flex-shrink: 0;
}
.checkbox-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.checkbox-item {
  display: flex; align-items: center; gap: 7px;
  font-size: 13px; color: var(--text);
  padding: 9px 10px;
  background: #F5F9FF;
  border: 1px solid #E1EBF9;
  border-radius: 10px;
  line-height: 1.4;
}
.checkbox-item input { width: 16px; height: 16px; flex-shrink: 0; margin: 0; }
.hint { font-size: 11px; color: var(--text-light); margin-top: 10px; line-height: 1.7; }
.data-btn { margin-bottom: 10px; padding: 13px 16px; border-radius: 12px; }
.data-btn:last-of-type { margin-bottom: 0; }
.about {
  position: relative;
  text-align: center;
  padding: 24px 18px 22px;
  background:
    radial-gradient(90% 120% at 100% 0%, rgba(255, 166, 74, 0.14) 0%, rgba(255, 166, 74, 0) 55%),
    linear-gradient(135deg, #F7FAFF 0%, #E7F1FF 100%);
  border: 1px solid #D6E5FB;
  overflow: hidden;
}
.brand-logo {
  width: 54px; height: 54px; margin: 0 auto 10px;
  border-radius: 16px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 26px;
  box-shadow: 0 8px 18px rgba(31, 91, 181, 0.28);
  border: 2px solid rgba(255, 255, 255, 0.85);
}
.app-name { font-size: 18px; font-weight: 700; letter-spacing: 1px; color: var(--primary-dark); }
.version-code { font-size: 10px; font-weight: 500; opacity: .75; margin-left: 3px; }
.version {
  display: inline-block;
  font-size: 11px; color: var(--primary);
  background: rgba(255, 255, 255, 0.8);
  border: 1px solid #D6E5FB;
  border-radius: 999px;
  padding: 2px 11px;
  margin: 8px 0 10px;
}
.desc { font-size: 12px; color: var(--text-secondary); letter-spacing: .5px; }
.btn:disabled { opacity: .6; }
.restore-file {
  font-size: 12px; color: var(--text-secondary);
  background: #F4F9FF; border: 1px solid #E3EEFB;
  border-radius: 10px; padding: 9px 11px; line-height: 1.55; word-break: break-all;
}
.restore-stats { display: flex; gap: 7px; margin: 12px 0; }
.restore-stats div {
  flex: 1; min-width: 0;
  background: linear-gradient(180deg, #F5F9FF 0%, #E9F2FF 100%);
  border: 1px solid #DDE9FB;
  border-radius: 11px;
  padding: 9px 2px;
  display: flex; flex-direction: column; align-items: center; gap: 2px;
}
.restore-stats strong { font-size: 18px; font-weight: 700; color: var(--primary); line-height: 1.2; }
.restore-stats span { font-size: 10px; color: #6E84AA; line-height: 1.3; white-space: nowrap; }
.restore-time { font-size: 12px; color: var(--text-light); margin-bottom: 8px; }
.restore-warn {
  font-size: 12px; color: #A45A00;
  background: #FFF6E8;
  border: 1px solid #FFE1B8;
  border-radius: 11px;
  padding: 9px 11px;
  line-height: 1.65;
}
</style>
