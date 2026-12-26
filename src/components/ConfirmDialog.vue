<script setup>
import { confirmState, resolveConfirm } from '@/utils/confirm'
</script>

<template>
  <div v-if="confirmState.visible" class="confirm-mask" @click.self="resolveConfirm(false)">
    <div class="confirm-card" role="alertdialog" aria-modal="true">
      <div class="confirm-icon" :class="{ danger: confirmState.danger }">
        <svg v-if="confirmState.danger" viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10.3 3.6 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        <svg v-else viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 8h.01" />
        </svg>
      </div>
      <div class="confirm-title">{{ confirmState.title }}</div>
      <div class="confirm-message">{{ confirmState.message }}</div>
      <div class="confirm-actions">
        <button type="button" class="confirm-btn cancel" @click="resolveConfirm(false)">{{ confirmState.cancelText }}</button>
        <button type="button" class="confirm-btn ok" :class="{ danger: confirmState.danger }" @click="resolveConfirm(true)">{{ confirmState.confirmText }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm-mask {
  position: fixed;
  inset: 0;
  z-index: 500;
  background: rgba(12, 30, 60, 0.58);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(24px + var(--safe-top)) calc(26px + var(--safe-right)) calc(24px + var(--safe-bottom)) calc(26px + var(--safe-left));
  animation: confirm-fade .16s ease-out;
}
.confirm-card {
  width: 100%;
  max-width: 320px;
  background: #fff;
  border-radius: 20px;
  padding: 22px 20px 16px;
  text-align: center;
  border: 1px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 20px 50px rgba(12, 36, 80, 0.32);
  animation: confirm-pop .2s cubic-bezier(.2, .9, .3, 1.15);
}
.confirm-icon {
  width: 54px;
  height: 54px;
  margin: 0 auto 12px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--primary);
  background: linear-gradient(145deg, #EBF3FF 0%, #D8E8FF 100%);
  border: 1px solid #D2E3FB;
}
.confirm-icon.danger {
  color: var(--danger);
  background: linear-gradient(145deg, #FFF0F0 0%, #FFE0E1 100%);
  border-color: #FFD0D2;
}
.confirm-title {
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
  letter-spacing: .2px;
  margin-bottom: 8px;
}
.confirm-message {
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--text-secondary);
  word-break: break-all;
  white-space: pre-wrap;
  text-align: center;
}
.confirm-actions {
  display: flex;
  gap: 10px;
  margin-top: 20px;
}
.confirm-btn {
  flex: 1;
  min-height: 44px;
  border-radius: 12px;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: .5px;
  transition: opacity .15s, transform .12s;
}
.confirm-btn:active { opacity: .85; transform: translateY(1px); }
.confirm-btn.cancel {
  background: #EEF4FC;
  color: #52648A;
}
.confirm-btn.ok {
  color: #fff;
  background: var(--primary-gradient);
  box-shadow: 0 6px 14px rgba(30, 91, 190, 0.26);
}
.confirm-btn.ok.danger {
  background: linear-gradient(135deg, #F4656A 0%, #E5484D 100%);
  box-shadow: 0 6px 14px rgba(229, 72, 77, 0.28);
}
@keyframes confirm-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes confirm-pop {
  from { opacity: 0; transform: scale(.92) translateY(6px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
</style>
