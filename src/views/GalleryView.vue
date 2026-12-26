<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { getAllPhotos, getAllProjects } from '@/utils/db'
import dayjs from 'dayjs'

const router = useRouter()
const photos = ref([])
const projects = ref([])
const keyword = ref('')
const filterProject = ref('')

const projectMap = computed(() => {
  const m = {}
  projects.value.forEach(p => { m[p.id] = p.name })
  return m
})

const filtered = computed(() => {
  let list = photos.value
  if (filterProject.value) list = list.filter(p => p.projectId === filterProject.value)
  if (keyword.value) {
    const k = keyword.value.toLowerCase()
    list = list.filter(p => (p.watermarkText || '').toLowerCase().includes(k) || (projectMap.value[p.projectId] || '').toLowerCase().includes(k))
  }
  return list
})

onMounted(async () => {
  photos.value = await getAllPhotos()
  projects.value = await getAllProjects()
})
</script>

<template>
  <div class="page">
    <header class="nav-bar">
      <span class="nav-btn"></span>
      <span class="title">图库</span>
      <span class="nav-btn"></span>
    </header>
    <div class="filters">
      <input :value="keyword" class="form-input" placeholder="搜索工程或水印内容" @input="keyword = $event.target.value" />
      <select v-model="filterProject" class="form-input">
        <option value="">全部工程</option>
        <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
    </div>
    <div v-if="filtered.length" class="gallery">
      <div v-for="p in filtered" :key="p.id" class="cell" @click="router.push(`/photo/${p.id}`)">
        <img :src="p.thumbnail" />
        <div class="overlay">{{ projectMap[p.projectId] || '' }}</div>
        <div class="date">{{ dayjs(p.createdAt).format('MM-DD HH:mm') }}</div>
      </div>
    </div>
    <div v-else class="empty-state">
      <div class="icon">🖼️</div>
      <div class="desc">暂无照片<br>在清单项中拍照后，照片会显示在这里</div>
    </div>
  </div>
</template>

<style scoped>
.filters { display: flex; gap: 8px; padding: 12px 14px 12px; }
.filters .form-input {
  background: #fff;
  border-radius: 12px;
  font-size: 13px;
  padding: 10px 12px;
  border-color: #DDE8F8;
  box-shadow: 0 3px 10px rgba(24, 70, 140, 0.05);
}
.filters select.form-input { flex: 0 0 38%; padding-right: 30px; background-position: right 9px center; }
.gallery {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  padding: 0 14px 24px;
}
.cell {
  position: relative;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 12px;
  background: #fff;
  border: 1px solid #DCE8F8;
  box-shadow: 0 3px 10px rgba(24, 70, 140, 0.1);
}
.cell:active { transform: scale(.98); }
.cell img { width: 100%; height: 100%; object-fit: cover; display: block; }
.overlay {
  position: absolute; top: 0; left: 0; right: 0;
  background: linear-gradient(rgba(12, 36, 78, 0.74), transparent);
  color: #fff; font-size: 10px; padding: 5px 6px 14px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.date {
  position: absolute; bottom: 0; left: 0; right: 0;
  background: rgba(18, 48, 98, 0.58);
  color: #fff; font-size: 10px; text-align: center; padding: 3px;
  letter-spacing: .2px;
}
</style>
