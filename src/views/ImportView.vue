<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useProjectStore } from '@/stores/project'
import { parseExcel, parseXml, parseJxztbs, parsePdfSemanticV2, pdfItemsToRows, buildProject } from '@/utils/importer'
import EditablePlanTree from '@/components/EditablePlanTree.vue'
import { readFileAsArrayBuffer } from '@/utils/camera'
import { getAllProjects } from '@/utils/db'
import { parseKcText, importKcProject, importKcBackup, summarizeKc, isBackupKc, mergeKcProjects, importMergedKc } from '@/utils/exporter'
import { incomingState } from '@/utils/incoming'

const router = useRouter()
const store = useProjectStore()

const fileInput = ref(null)
const parsing = ref(false)
const parsed = ref(null)
const fileName = ref('')
const errorMsg = ref('')
const projectName = ref('')
const nameInput = ref(null)
const projects = ref([])
const toast = ref('')
// .KC 工程文件导入状态
const kc = ref(null)
const importingKc = ref(false)
// 多 .KC 合并导入状态
const mergeItems = ref([]) // [{ key, fileName, kc }]
const mergeName = ref('')
const merging = ref(false)
const mergeFileInput = ref(null)
let mergeSeq = 0
let toastTimer = null
let handledIncomingSeq = 0

function showToast(msg) {
  toast.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.value = '' }, 2400)
}

function fileBaseName(name) {
  const base = String(name || '').replace(/\.[^.]+$/, '').trim()
  return base || '导入工程'
}

async function pickFile() { fileInput.value?.click() }

/** 读取 .KC 工程文件（UTF-8 JSON 文本） */
async function readKcFile(file) {
  const text = await file.text()
  return parseKcText(text)
}

/**
 * 按文件内容嗅探 .KC 工程文件。
 * QQ / 微信 / 文件管理器分享时可能把未知后缀 .kc 改名为 .bin，此时不能只靠后缀判断。
 */
async function sniffKcFile(file) {
  try {
    const head = await file.slice(0, 256).text()
    const cleaned = head.replace(/^\uFEFF/, '').trimStart()
    if (!cleaned.startsWith('{')) return null
    if (!/GCXC_KC|"format"\s*:/.test(cleaned)) return null
    return await readKcFile(file)
  } catch (e) {
    return null
  }
}

/**
 * 解析并展示一个导入文件。
 * auto=true：外部打开（微信/QQ「用清单相机打开」）场景，默认操作 = 直接导入并创建工程。
 */
async function processFile(file, { auto = false } = {}) {
  if (!file) return
  fileName.value = file.name || '导入文件'
  errorMsg.value = ''
  parsed.value = null
  kc.value = null
  projectName.value = ''
  parsing.value = true
  try {
    const name = (file.name || '').toLowerCase()
    if (name.endsWith('.dwg') || name.endsWith('.dxf')) {
      // 图纸文件：转入归属选择页，由用户选择所属工程 / 单项工程
      // 注意：这里只交接文件，不递增 incomingState.seq —— 本页 watch(seq) 会消费外部打开的文件，
      // 若自增会再次触发 consumeIncoming 形成死循环；DrawingImportView 挂载时会直接读取 file。
      incomingState.file = file
      incomingState.name = file.name
      router.push({ path: '/drawing-import' })
      return
    } else if (name.endsWith('.kc')) {
      // 清单相机专属工程文件（含完整层级、清单项、照片与图纸）
      const data = await readKcFile(file)
      kc.value = data
      projectName.value = (data && data.project && data.project.name) || ''
    } else if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) {
      const buf = await readFileAsArrayBuffer(file)
      parsed.value = parseExcel(buf, file.name)
    } else if (name.endsWith('.xml')) {
      const text = await file.text()
      parsed.value = parseXml(text, file.name)
    } else if (name.endsWith('.jxztbs')) {
      const buf = await readFileAsArrayBuffer(file)
      parsed.value = parseJxztbs(buf, file.name)
    } else if (name.endsWith('.pdf')) {
      const buf = await readFileAsArrayBuffer(file)
      // 使用 legacy 构建：旧版安卓 WebView 缺少 Promise.withResolvers 等新 API，
      // 现代构建会直接抛 “Promise.withResolvers is not a function”；
      // legacy 构建内置了 core-js 兼容垫片，API 与用法完全一致。
      const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs')
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.mjs', import.meta.url).toString()
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise
      // 提取所有页的带坐标文本行
      const allRows = []
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i)
        const content = await page.getTextContent()
        allRows.push(...pdfItemsToRows(content.items))
      }
      // V2 语义解析：L2 表格结构层 + L3 编码语义层 + L4 层级装配，费用项单独分部，附置信度标记
      parsed.value = parsePdfSemanticV2(allRows, file.name)
    } else {
      // 未知后缀（含被聊天软件改名后的 .bin）：按内容识别是否为 .KC 工程文件
      const sniffed = await sniffKcFile(file)
      if (sniffed) {
        kc.value = sniffed
        projectName.value = (sniffed && sniffed.project && sniffed.project.name) || ''
      } else {
        errorMsg.value = name.endsWith('.bin')
          ? '该 .bin 文件不是本软件导出的 .KC 工程文件（也可能是传输中文件已损坏，请在聊天软件中重新下载后选择）'
          : '仅支持 PDF、Excel（.xlsx/.xls/.csv）、XML、江西电子标书（.jxztbs）、.kc 工程文件、DWG / DXF 图纸（.kc 被改名为 .bin 也可选择识别）'
        return
      }
    }
    if (parsed.value && countItems() > 0) {
      projectName.value = parsed.value.projectName || fileBaseName(file.name)
    } else if (!errorMsg.value && !kc.value) {
      errorMsg.value = '未能从文件中识别出清单项，请确认文件格式。建议用造价软件导出 Excel 或 XML。'
    }
    if (auto) {
      if (kc.value) await confirmImportKc(true)
      else if (parsed.value && countItems() > 0) await confirmImport(true)
    }
  } catch (err) {
    console.error(err)
    errorMsg.value = `解析失败：${err.message || err}`
  } finally {
    parsing.value = false
  }
}

async function onFileChange(e) {
  const file = e.target.files?.[0]
  e.target.value = ''
  if (!file) return
  await processFile(file, { auto: false })
}

const kcInfo = computed(() => summarizeKc(kc.value))

async function confirmImportKc(auto = false) {
  if (!kc.value || importingKc.value) return false
  if (kcInfo.value.isBackup) {
    importingKc.value = true
    try {
      const res = await importKcBackup(kc.value)
      await store.loadProjects()
      const extra = res.drawingCount ? ` / ${res.drawingCount} 张图纸` : ''
      showToast(`导入成功：${res.projectCount} 个工程 / ${res.photoCount} 张照片${extra}`)
      if (auto) router.replace({ path: '/', query: { imported: String(res.projectCount) } })
      else router.push('/')
      return true
    } catch (err) {
      showToast('导入失败：' + ((err && err.message) || err))
      return false
    } finally {
      importingKc.value = false
    }
  }
  const domVal = !auto && nameInput.value && nameInput.value.value != null ? nameInput.value.value : ''
  const finalName = (domVal || projectName.value || fileBaseName(fileName.value)).trim()
  projectName.value = finalName
  if (!finalName) { showToast('请输入工程名称'); return false }
  importingKc.value = true
  try {
    const src = { ...kc.value, project: { ...kc.value.project, name: finalName } }
    const res = await importKcProject(src)
    await store.loadProjects()
    const extra = res.drawingCount ? ` / ${res.drawingCount} 张图纸` : ''
    showToast(`导入成功：${res.photoCount} 张照片${extra}`)
    const path = `/project/${res.project.id}`
    if (auto) router.replace({ path, query: { imported: '1' } })
    else router.push(path)
    return true
  } catch (err) {
    showToast('导入失败：' + ((err && err.message) || err))
    return false
  } finally {
    importingKc.value = false
  }
}

/** 逐个追加待合并的 .KC 文件（支持系统多选，也支持分多次选择累加） */
async function onMergeFileChange(e) {
  const files = Array.from(e.target.files || [])
  e.target.value = ''
  if (!files.length) return
  errorMsg.value = ''
  for (const file of files) {
    try {
      const data = await readKcFile(file)
      if (isBackupKc(data)) {
        showToast('“全部工程备份”不支持合并，请选择单个工程导出的 .kc 文件')
        continue
      }
      if (!data || !data.project) {
        showToast(`「${file.name || '未命名'}」不是有效的单个工程 .kc 文件`)
        continue
      }
      const key = 'm' + (++mergeSeq)
      mergeItems.value.push({ key, fileName: file.name || '未命名.kc', kc: data, summary: summarizeKc(data) })
      if (!mergeName.value) mergeName.value = String(data.project.name || data.scope?.projectName || '').trim()
    } catch (err) {
      showToast(`「${file.name || '文件'}」解析失败：${(err && err.message) || err}`)
    }
  }
}

function removeMergeItem(key) {
  mergeItems.value = mergeItems.value.filter(x => x.key !== key)
  if (!mergeItems.value.length) mergeName.value = ''
}

function clearMergeItems() {
  mergeItems.value = []
  mergeName.value = ''
}

/** 合并预览统计（纯数据计算，不写库） */
const mergePreview = computed(() => {
  if (mergeItems.value.length < 2) return null
  try {
    return mergeKcProjects(mergeItems.value.map(x => x.kc), { projectName: mergeName.value })
  } catch (e) {
    return { error: (e && e.message) || String(e) }
  }
})

async function confirmMerge() {
  if (mergeItems.value.length < 2 || merging.value) return
  const finalName = (mergeName.value || '').trim()
  if (!finalName) { showToast('请输入合并后的工程名称'); return }
  merging.value = true
  try {
    const res = await importMergedKc(mergeItems.value.map(x => x.kc), { projectName: finalName })
    await store.loadProjects()
    const extra = res.drawingCount ? ` / ${res.drawingCount} 张图纸` : ''
    showToast(`合并成功：${res.singleCount} 单项 / ${res.unitCount} 单位 / ${res.itemCount} 项 / ${res.photoCount} 张照片${extra}`)
    clearMergeItems()
    router.push(`/project/${res.project.id}`)
  } catch (err) {
    showToast('合并失败：' + ((err && err.message) || err))
  } finally {
    merging.value = false
  }
}

function unitItems(u) {
  if (u.sections && u.sections.length) {
    return u.sections.reduce((n, sec) => n + (sec.items || []).length, 0)
  }
  return (u.items || []).length
}
function countItems() {
  if (!parsed.value) return 0
  return (parsed.value.singleProjects || []).reduce(
    (s, sp) => s + (sp.units || []).reduce((n, u) => n + unitItems(u), 0), 0)
}
function countUnits() {
  if (!parsed.value) return 0
  return (parsed.value.singleProjects || []).reduce((s, sp) => s + (sp.units || []).length, 0)
}
function unitFirstItems(u) {
  if (u.sections && u.sections.length) {
    return u.sections.flatMap(sec => sec.items || []).slice(0, 3)
  }
  return (u.items || []).slice(0, 3)
}
// 编辑树修改 plan 后触发：parsed 是 ref，嵌套对象属响应式，模板中的 countItems/countUnits 会自动重算；
// 这里用版本号自增确保视图刷新（兼容个别 WebView 的深层响应滞后）。
const planVersion = ref(0)
function onPlanChanged() { planVersion.value++ }

async function confirmImport(auto = false) {
  if (!parsed.value) return false
  // 以输入框 DOM 实际值为准，避免安卓中文输入法合成态下 v-model 不同步
  const domVal = !auto && nameInput.value && nameInput.value.value != null ? nameInput.value.value : ''
  const finalName = (domVal || projectName.value || fileBaseName(fileName.value)).trim()
  projectName.value = finalName
  if (!finalName) { showToast('请输入工程名称'); return false }
  try {
    const p = buildProject(parsed.value, { projectName: finalName })
    await store.addProject(p)
    showToast('导入成功')
    const path = `/project/${p.id}`
    if (auto) router.replace({ path, query: { imported: '1' } })
    else router.push(path)
    return true
  } catch (err) {
    showToast('导入失败：' + ((err && err.message) || err))
    return false
  }
}

/** 处理来自微信/QQ 等外部打开的文件（由 App.vue 路由到本页） */
function consumeIncoming() {
  const seq = incomingState.seq
  if (!seq || seq === handledIncomingSeq) return
  handledIncomingSeq = seq
  const f = incomingState.file
  incomingState.file = null
  if (f) processFile(f, { auto: true })
}

watch(() => incomingState.seq, () => consumeIncoming())

onMounted(async () => {
  try { projects.value = await getAllProjects() } catch (e) { /* ignore */ }
  consumeIncoming()
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn" @click="router.back()">‹</span>
      <span class="title">导入清单</span>
      <span class="nav-btn"></span>
    </header>

    <div class="content">
      <div class="upload-area" @click="pickFile">
        <div class="upload-icon">📄</div>
        <div class="upload-title">点击选择清单文件 / 工程文件</div>
        <div class="upload-tags">
          <span>PDF</span><span>Excel</span><span>XML</span><span>.jxztbs</span><span>.kc</span><span>DWG</span>
        </div>
        <div class="upload-desc">支持 PDF / Excel（.xlsx/.xls/.csv）/ XML / 江西电子标书（.jxztbs）/ .kc 工程文件 / DWG·DXF 图纸<br>自动识别单项工程、单位工程、分项工程与清单项；.kc 可导入别人导出的工程（含照片与图纸）<br>微信 / QQ 中选择本应用打开支持的文件会直接自动导入；.kc 被改名成 .bin 也可选择识别</div>
        <div class="upload-desc" style="margin-top:6px;color:#999;">文件选择器中所有文件均可选，若找不到文件请确认文件已下载到手机存储</div>
      </div>
      <!-- 不按后缀/MIME 过滤：安卓系统的 MimeTypeMap 不认识 .jxztbs 等后缀，写成 accept=".pdf,...,.jxztbs" 会导致该文件在选择器里变灰无法选中。统一放开，由 onFileChange 按后缀校验 -->
      <input ref="fileInput" type="file" accept="*/*" class="hidden-file-input" @change="onFileChange" />

      <!-- 多个同项目 .KC 文件合并为一个工程 -->
      <div class="merge-card">
        <div class="merge-head">
          <div class="merge-title">🔗 合并多个同项目 .KC 文件</div>
          <div class="merge-desc">把同一工程分范围导出的多个 .kc 合并为一个工程，清单项、照片与图纸按内容自动去重；可一次多选或分多次添加。</div>
        </div>
        <div class="merge-actions">
          <button class="btn btn-primary" @click="mergeFileInput?.click()">＋ 添加 .KC 文件</button>
          <button v-if="mergeItems.length" class="btn btn-ghost" @click="clearMergeItems">清空</button>
        </div>
        <input ref="mergeFileInput" type="file" accept="*/*" multiple class="hidden-file-input" @change="onMergeFileChange" />

        <div v-if="mergeItems.length" class="merge-list">
          <div v-for="m in mergeItems" :key="m.key" class="merge-item">
            <div class="merge-item-main">
              <div class="merge-item-name">{{ m.fileName }}</div>
              <div class="merge-item-sub">工程：{{ m.kc.project?.name || '—' }} · {{ m.summary.singleCount }} 单项 / {{ m.summary.unitCount }} 单位 / {{ m.summary.itemCount }} 项 / {{ m.summary.photoCount }} 照片 / {{ m.summary.drawingCount }} 图纸</div>
            </div>
            <button class="node-btn" @click="removeMergeItem(m.key)">✕</button>
          </div>
        </div>

        <template v-if="mergePreview && !mergePreview.error">
          <div v-if="!mergePreview.stats.sameProject" class="merge-warn">⚠ 这些文件的工程名称不一致，请确认它们确属同一项目后再合并。</div>
          <div class="summary kc-summary">
            <div><strong>{{ mergePreview.stats.singleCount }}</strong><span>单项工程</span></div>
            <div><strong>{{ mergePreview.stats.unitCount }}</strong><span>单位工程</span></div>
            <div><strong>{{ mergePreview.stats.itemCount }}</strong><span>清单项</span></div>
            <div><strong>{{ mergePreview.stats.photoCount }}</strong><span>照片</span></div>
            <div v-if="mergePreview.stats.drawingCount"><strong>{{ mergePreview.stats.drawingCount }}</strong><span>图纸</span></div>
          </div>
          <div class="merge-dedup">自动去重：{{ mergePreview.stats.duplicateItems }} 项重复清单 / {{ mergePreview.stats.duplicatePhotos }} 张重复照片 / {{ mergePreview.stats.duplicateDrawings }} 张重复图纸</div>
          <div class="form-group" style="margin-top:12px;">
            <label class="form-label">合并后的工程名称</label>
            <input v-model="mergeName" class="form-input" />
          </div>
          <button class="btn btn-primary btn-block" :disabled="merging" @click="confirmMerge">
            {{ merging ? '正在合并工程与照片…' : `确认合并 ${mergeItems.length} 个 .KC 为工程` }}
          </button>
        </template>
        <div v-else-if="mergeItems.length === 1" class="merge-dedup">已添加 1 个文件，请再添加至少 1 个 .KC 文件以启用合并。</div>
        <div v-else-if="mergePreview && mergePreview.error" class="merge-warn">{{ mergePreview.error }}</div>
      </div>

      <div v-if="parsing" class="status-card">正在解析文件，请稍候…</div>
      <div v-if="errorMsg" class="status-card error">{{ errorMsg }}</div>

      <!-- .KC 工程文件 / 全部工程备份导入预览 -->
      <div v-if="kc" class="result">
        <div class="result-header">
          <span class="tag tag-green">{{ kcInfo.isBackup ? 'KC 全部工程备份' : 'KC 工程文件' }}</span>
          <span class="file-name">{{ fileName }}</span>
        </div>
        <template v-if="kcInfo.isBackup">
          <div class="summary kc-summary">
            <div><strong>{{ kcInfo.projectCount }}</strong><span>工程</span></div>
            <div><strong>{{ kcInfo.singleCount }}</strong><span>单项工程</span></div>
            <div><strong>{{ kcInfo.itemCount }}</strong><span>清单项</span></div>
            <div><strong>{{ kcInfo.photoCount }}</strong><span>照片</span></div>
            <div v-if="kcInfo.drawingCount"><strong>{{ kcInfo.drawingCount }}</strong><span>图纸</span></div>
          </div>
          <div class="kc-scope">备份范围：{{ kc.scope?.label || '全部工程' }}；将作为新工程追加导入，不会覆盖现有工程。</div>
        </template>
        <template v-else>
          <div class="summary kc-summary">
            <div><strong>{{ kcInfo.singleCount }}</strong><span>单项工程</span></div>
            <div><strong>{{ kcInfo.unitCount }}</strong><span>单位工程</span></div>
            <div><strong>{{ kcInfo.itemCount }}</strong><span>清单项</span></div>
            <div><strong>{{ kcInfo.photoCount }}</strong><span>照片</span></div>
            <div v-if="kcInfo.drawingCount"><strong>{{ kcInfo.drawingCount }}</strong><span>图纸</span></div>
          </div>
          <div v-if="kc.scope && kc.scope.label" class="kc-scope">导出范围：{{ kc.scope.label }}<template v-if="kcInfo.drawingCount">（含 {{ kcInfo.drawingCount }} 张图纸）</template></div>
          <div class="form-group" style="margin-top:12px;">
            <label class="form-label">导入后的工程名称</label>
            <input ref="nameInput" :value="projectName" class="form-input" @input="projectName = $event.target.value" />
          </div>
        </template>
        <button class="btn btn-primary btn-block" :disabled="importingKc" @click="confirmImportKc">
          {{ importingKc ? '正在导入工程与照片…' : (kcInfo.isBackup ? '确认导入全部备份工程' : '确认导入 .KC 工程') }}
        </button>
      </div>

      <div v-if="parsed && countItems() > 0" class="result">
        <div class="result-header">
          <span class="tag tag-green">识别成功</span>
          <span class="file-name">{{ fileName }}</span>
        </div>
        <div class="summary">
          <div><strong>{{ parsed.singleProjects.length }}</strong><span>单项工程</span></div>
          <div><strong>{{ countUnits() }}</strong><span>单位工程</span></div>
          <div><strong>{{ countItems() }}</strong><span>清单项</span></div>
        </div>

        <div class="edit-hint">只列出「待核对」的低置信度清单项，其余识别正常的项已自动通过、不再显示。点名称可直接改名，✎ 改名、⇄ 改分部、✕ 删除；修改后确认导入生效。</div>
        <EditablePlanTree :plan="parsed" pending-only @change="onPlanChanged" />

        <div class="form-group" style="margin-top:16px;">
          <label class="form-label">工程名称</label>
          <input ref="nameInput" :value="projectName" class="form-input" @input="projectName = $event.target.value" />
        </div>
        <button class="btn btn-primary btn-block" @click="confirmImport">确认导入并创建工程</button>
      </div>

      <div class="tips">
        <div class="tips-title">导入说明（按表格语义识别）</div>
        <p>1. <b>单项工程</b>：读取封面后"汇总表"的「名称」栏；无汇总表则按 1 个单项工程处理。</p>
        <p>2. <b>单位工程</b>：以"分部分项工程和单价措施项目清单与计价表"为判断依据，按「项目编码/项目名称/项目特征描述/计量单位/工程量/综合单价」识别；被其他表格隔断后再出现即视为新单位工程。</p>
        <p>3. 支持 PDF、Excel、XML、江西电子标书（.jxztbs），导入后可编辑、增删。</p>
        <p>4. 支持清单相机导出的 <b>.KC</b> 工程文件（含照片与图纸）：选择后可直接还原工程全部层级并导入为新的工程。</p>
        <p>5. <b>合并同项目 .KC</b>：同一工程分单项 / 单位工程导出的多个 .kc，可通过上方「合并多个同项目 .KC 文件」合成一个工程；清单项、照片与图纸按内容自动去重，并保留措施父子分部与图纸引用关系。</p>
        <p>6. 在微信 / QQ 中收到支持的文件，选择「用清单相机打开」会自动进入导入并创建工程；DWG / DXF 图纸会进入归属选择页，选择所属工程（或单项工程）后归档。</p>
      </div>
    </div>

    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
</template>

<style scoped>
.content { padding: 14px; }
.upload-area {
  position: relative;
  background:
    radial-gradient(120% 100% at 100% 0%, rgba(255, 166, 74, 0.12) 0%, rgba(255, 166, 74, 0) 55%),
    linear-gradient(150deg, #FFFFFF 0%, #EEF5FF 100%);
  border: 1.5px dashed #9DBFF2;
  border-radius: 18px;
  padding: 28px 18px 24px;
  text-align: center;
  color: var(--primary);
  margin-bottom: 12px;
  box-shadow: 0 6px 18px rgba(24, 70, 140, 0.07);
  transition: background .15s, transform .12s;
}
.upload-area:active { transform: scale(.992); background: #EDF5FF; }
.upload-icon {
  width: 58px; height: 58px; margin: 0 auto 4px;
  border-radius: 17px;
  background: var(--primary-gradient);
  color: #fff;
  display: flex; align-items: center; justify-content: center;
  font-size: 28px;
  box-shadow: 0 8px 18px rgba(31, 91, 181, 0.28);
  border: 2px solid rgba(255, 255, 255, 0.85);
}
.upload-title { font-size: 16px; font-weight: 700; color: var(--text); margin: 12px 0 10px; letter-spacing: .2px; }
.upload-tags {
  display: flex; flex-wrap: wrap; justify-content: center; gap: 6px;
  margin-bottom: 12px;
}
.upload-tags span {
  font-size: 11px; font-weight: 600;
  color: var(--primary);
  background: rgba(255, 255, 255, 0.85);
  border: 1px solid #CFE0FA;
  border-radius: 999px;
  padding: 2px 10px;
  line-height: 1.6;
}
.upload-desc { font-size: 12px; color: var(--text-secondary); line-height: 1.75; }
.status-card {
  background: #fff;
  border-radius: 13px;
  padding: 15px 16px;
  margin-bottom: 12px;
  font-size: 13.5px;
  color: var(--text-secondary);
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
}
.status-card.error { color: var(--danger); background: #FFF5F5; border-color: #FFD6D8; }
.result {
  background: #fff;
  border-radius: 16px;
  padding: 14px;
  margin-bottom: 12px;
  border: 1px solid #E1EBF9;
  box-shadow: var(--shadow-card);
}
.result-header { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.file-name { font-size: 12px; color: var(--text-light); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.summary { display: flex; gap: 8px; padding: 0; border-bottom: none; margin-bottom: 12px; }
.summary > div {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  background: linear-gradient(180deg, #F5F9FF 0%, #EAF2FF 100%);
  border: 1px solid #DDE9FB;
  border-radius: 12px;
  padding: 10px 4px;
}
.summary strong { font-size: 21px; font-weight: 700; color: var(--primary); line-height: 1.2; }
.summary span { font-size: 11px; color: #6E84AA; margin-top: 3px; white-space: nowrap; }
.kc-scope {
  font-size: 12px; color: var(--text-secondary);
  background: #F4F9FF;
  border: 1px solid #E3EEFB;
  border-radius: 10px;
  padding: 9px 11px;
  line-height: 1.6;
  word-break: break-all;
}
.edit-hint {
  font-size: 12px; color: #4B648C; line-height: 1.6;
  background: #F4F9FF; border: 1px solid #D8E7FB;
  border-radius: 10px; padding: 8px 11px; margin-bottom: 8px;
}
.preview-list {
  max-height: 300px;
  overflow: auto;
  background: #F7FAFF;
  border: 1px solid #E6F0FC;
  border-radius: 12px;
  padding: 4px 10px 8px;
}
.preview-single { margin-bottom: 6px; }
.preview-single-title {
  display: flex; align-items: center; gap: 6px;
  font-size: 13px; font-weight: 700; color: var(--primary-dark);
  padding: 8px 0 6px;
}
.preview-single-title::before {
  content: ''; width: 4px; height: 13px; border-radius: 2px; background: var(--primary-gradient);
}
.preview-div { padding: 8px 0; border-bottom: 1px solid #E7F0FB; }
.preview-div:last-child { border-bottom: none; }
.preview-div-title { font-size: 13.5px; font-weight: 600; color: var(--text); margin-bottom: 6px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.preview-item { display: flex; gap: 8px; font-size: 12px; padding: 3px 0; color: var(--text-secondary); }
.preview-item .code { color: var(--primary-bright); flex-shrink: 0; font-weight: 600; }
.preview-item .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.preview-more { font-size: 12px; color: var(--text-light); padding-top: 4px; }
.tips {
  background: linear-gradient(160deg, #F4F9FF 0%, #EAF3FF 100%);
  border: 1px solid #D8E7FB;
  border-radius: 15px;
  padding: 14px 15px;
  font-size: 12px;
  color: #4B648C;
  line-height: 1.85;
}
.tips-title {
  display: flex; align-items: center; gap: 7px;
  font-weight: 700; font-size: 13.5px; color: var(--primary-dark); margin-bottom: 6px;
}
.tips-title::before {
  content: ''; width: 4px; height: 14px; border-radius: 2px; background: var(--primary-gradient);
}
/* 离屏隐藏的文件 input（display:none 在部分 WebView 不触发文件选择器） */
.hidden-file-input { position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0; overflow: hidden; }
/* 多 .KC 合并卡片 */
.merge-card {
  background: #fff;
  border-radius: 16px;
  padding: 14px;
  margin-bottom: 12px;
  border: 1px solid #D8E7FB;
  box-shadow: var(--shadow-card);
}
.merge-title { font-size: 14px; font-weight: 700; color: var(--primary-dark); margin-bottom: 4px; }
.merge-desc { font-size: 12px; color: var(--text-secondary); line-height: 1.6; }
.merge-actions { display: flex; gap: 8px; margin-top: 10px; }
.merge-actions .btn { flex: 1; }
.merge-list { margin-top: 10px; border-top: 1px solid #E7F0FB; padding-top: 6px; }
.merge-item { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px solid #EFF4FB; }
.merge-item:last-child { border-bottom: none; }
.merge-item-main { flex: 1; min-width: 0; }
.merge-item-name { font-size: 12.5px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.merge-item-sub { font-size: 11px; color: #6E84AA; margin-top: 2px; line-height: 1.5; word-break: break-all; }
.merge-item .node-btn { color: #8FA4C4; font-size: 15px; padding: 4px 6px; border-radius: 7px; line-height: 1; flex-shrink: 0; }
.merge-item .node-btn:active { background: #E6F0FF; color: var(--primary); }
.merge-warn { font-size: 12px; color: #B26A00; background: #FFF7E8; border: 1px solid #FFE0A8; border-radius: 10px; padding: 8px 10px; line-height: 1.6; margin-top: 10px; }
.merge-dedup { font-size: 11.5px; color: #4B648C; background: #F4F9FF; border: 1px solid #E3EEFB; border-radius: 8px; padding: 6px 10px; line-height: 1.5; margin-top: 8px; }
</style>
