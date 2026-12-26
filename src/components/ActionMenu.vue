<script setup>
/**
 * 顶部导航栏折叠菜单按钮：点击展开菜单项（用于工程页「导入图纸 / 导出 / 编辑」等）。
 * 通过 v-model:open 由页面控制开关，便于硬件返回键优先关闭菜单。
 */
const open = defineModel({ type: Boolean, default: false })
defineProps({
  items: { type: Array, default: () => [] } // [{ key, label, icon }]
})
const emit = defineEmits(['select'])

function choose(item) {
  open.value = false
  emit('select', item.key)
}
</script>

<template>
  <div class="nav-menu">
    <button
      type="button"
      class="nav-menu-trigger"
      :class="{ open }"
      aria-label="菜单"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click.stop="open = !open"
    >
      <span>菜单</span>
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <template v-if="open">
      <div class="nav-menu-mask" @click="open = false"></div>
      <div class="nav-menu-panel" role="menu" @click.stop>
        <button
          v-for="item in items"
          :key="item.key"
          type="button"
          class="nav-menu-item"
          role="menuitem"
          @click="choose(item)"
        >
          <span class="nav-menu-icon">{{ item.icon }}</span>
          <span class="nav-menu-text">{{ item.label }}</span>
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.nav-menu { position: relative; display: flex; align-items: center; flex-shrink: 0; }
.nav-menu-trigger {
  position: relative;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 3px;
  height: 32px;
  padding: 0 10px 0 12px;
  border-radius: 999px;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.22);
  transition: background .15s;
}
.nav-menu-trigger.open { background: rgba(255, 255, 255, 0.3); }
.nav-menu-trigger:active { background: rgba(255, 255, 255, 0.32); }
.nav-menu-trigger svg { transition: transform .18s; flex-shrink: 0; }
.nav-menu-trigger.open svg { transform: rotate(180deg); }

/* 透明遮罩：点击菜单外区域收起；放在导航栏层叠上下文内，不影响面板点击 */
.nav-menu-mask { position: fixed; inset: 0; z-index: 1; background: transparent; }

.nav-menu-panel {
  position: absolute;
  top: calc(100% + 13px);
  right: 0;
  z-index: 2;
  min-width: 162px;
  padding: 6px;
  background: #fff;
  border-radius: 15px;
  border: 1px solid #E1ECFA;
  box-shadow: 0 14px 34px rgba(16, 46, 100, 0.24);
  transform-origin: top right;
  animation: navMenuIn .14s ease-out;
}
.nav-menu-panel::before {
  content: '';
  position: absolute;
  top: -6px;
  right: 15px;
  width: 12px;
  height: 12px;
  background: #fff;
  transform: rotate(45deg);
  border-left: 1px solid #E1ECFA;
  border-top: 1px solid #E1ECFA;
  border-radius: 2px 0 0 0;
}
.nav-menu-item {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 11px 12px;
  border-radius: 10px;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  transition: background .12s, color .12s;
}
.nav-menu-item + .nav-menu-item { margin-top: 2px; }
.nav-menu-item:active { background: #EEF5FF; color: var(--primary); }
.nav-menu-icon { width: 19px; text-align: center; font-size: 15px; line-height: 1; }
.nav-menu-text { flex: 1; }
@keyframes navMenuIn {
  from { opacity: 0; transform: translateY(-5px) scale(.97); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
</style>
