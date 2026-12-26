import { reactive } from 'vue'

/**
 * 单项工程页（清单界面）的界面状态缓存：
 * 进入清单项拍照页再返回时，保持用户离开前的单位工程/分部分项折叠状态、
 * 项目特征/备注展开状态以及滚动位置，不再全部收起。
 */
export const singleViewStates = reactive({})

export function getSingleViewState(singleId) {
  const key = singleId || '_default'
  if (!singleViewStates[key]) {
    singleViewStates[key] = {
      expanded: {},
      expandedDesc: {},
      expandedNote: {},
      scrollTop: 0
    }
  }
  return singleViewStates[key]
}

export function clearSingleViewState(singleId) {
  if (singleId && singleViewStates[singleId]) delete singleViewStates[singleId]
}

/**
 * 单位工程页（UnitView）的界面状态缓存：按 unitId 区分。
 * 进入清单项拍照页再返回时，保持分部分项展开状态、项目特征/备注展开状态与滚动位置。
 */
export const unitViewStates = reactive({})

export function getUnitViewState(unitId) {
  const key = unitId || '_default'
  if (!unitViewStates[key]) {
    unitViewStates[key] = {
      expanded: {},
      expandedDesc: {},
      expandedNote: {},
      scrollTop: 0
    }
  }
  return unitViewStates[key]
}

export function clearUnitViewState(unitId) {
  if (unitId && unitViewStates[unitId]) delete unitViewStates[unitId]
}
