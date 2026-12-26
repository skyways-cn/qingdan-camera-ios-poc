<script setup>
defineProps({
  info: { type: Object, required: true },
})
const emit = defineEmits(['close'])
</script>

<template>
  <div class="upgrade-mask" @click.self="emit('close')">
    <div class="upgrade-card" role="alertdialog" aria-modal="true">
      <div class="upgrade-icon">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3v13" />
          <path d="m7 11 5 5 5-5" />
          <path d="M4 20h16" />
        </svg>
      </div>
      <div class="upgrade-title">应用已更新</div>
      <div class="upgrade-desc">本次已成功覆盖安装新版本，版本变化如下：</div>

      <div class="version-flow">
        <div class="ver-box old">
          <div class="ver-label">旧版本</div>
          <div class="ver-value">v{{ info.fromVersion }}</div>
          <div class="ver-code">版本号 {{ info.fromCode }}</div>
        </div>
        <div class="ver-arrow">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
        </div>
        <div class="ver-box new">
          <div class="ver-label">新版本</div>
          <div class="ver-value">v{{ info.toVersion }}</div>
          <div class="ver-code">版本号 {{ info.toCode }}</div>
        </div>
      </div>

      <button type="button" class="upgrade-btn" @click="emit('close')">知道了</button>
    </div>
  </div>
</template>

<style scoped>
.upgrade-mask {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(12, 30, 60, 0.62);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(24px + var(--safe-top)) calc(26px + var(--safe-right)) calc(24px + var(--safe-bottom)) calc(26px + var(--safe-left));
  animation: up-fade .16s ease-out;
}
.upgrade-card {
  width: 100%;
  max-width: 340px;
  background: #fff;
  border-radius: 20px;
  padding: 24px 20px 18px;
  text-align: center;
  border: 1px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 20px 50px rgba(12, 36, 80, 0.32);
  animation: up-pop .2s cubic-bezier(.2, .9, .3, 1.15);
}
.upgrade-icon {
  width: 58px;
  height: 58px;
  margin: 0 auto 12px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--primary);
  background: linear-gradient(145deg, #EBF3FF 0%, #D8E8FF 100%);
  border: 1px solid #D2E3FB;
}
.upgrade-title {
  font-size: 18px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: .2px;
  margin-bottom: 8px;
}
.upgrade-desc {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
  margin-bottom: 16px;
}
.version-flow {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-bottom: 18px;
}
.ver-box {
  flex: 1;
  min-width: 0;
  border-radius: 12px;
  padding: 12px 6px;
  border: 1px solid #E1ECFA;
}
.ver-box.old { background: #F4F7FB; }
.ver-box.new {
  background: #EBF3FF;
  border-color: #C9DDFA;
}
.ver-label {
  font-size: 11px;
  color: var(--text-light);
  margin-bottom: 4px;
}
.ver-value {
  font-size: 19px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.2;
}
.ver-box.new .ver-value { color: var(--primary); }
.ver-code {
  font-size: 10.5px;
  color: var(--text-light);
  margin-top: 4px;
}
.ver-arrow {
  flex: 0 0 auto;
  color: var(--primary);
  display: flex;
  align-items: center;
  justify-content: center;
}
.upgrade-btn {
  width: 100%;
  min-height: 44px;
  border-radius: 12px;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: .5px;
  color: #fff;
  background: var(--primary-gradient);
  box-shadow: 0 6px 14px rgba(30, 91, 190, 0.26);
  transition: opacity .15s, transform .12s;
}
.upgrade-btn:active { opacity: .85; transform: translateY(1px); }
@keyframes up-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes up-pop {
  from { opacity: 0; transform: scale(.92) translateY(6px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
</style>
