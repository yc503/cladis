'use strict';
/**
 * 设置持久化。
 * 上游对应 Qoder 的 settingsStore 键：
 *   desktopPetEnabled / desktopPetSizePercent / desktopPetActivityWidth / desktopPetActivePet
 * 默认值取自 app.asar：sizePercent 默认 100、activityWidth 默认 280、内置首选宠物 kleidisDog。
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  ACTIVITY_WIDTH_DEFAULT,
  ACTIVITY_WIDTH_MIN,
  ACTIVITY_WIDTH_MAX,
  ACTIVITY_WIDTH_STEP,
  PET_ID_KLEIDIS,
  LOOK_SENSITIVITY_DEFAULT,
  isValidLookSensitivity,
  SIZE_PERCENT_MIN,
  SIZE_PERCENT_MAX,
  SIZE_PERCENT_DEFAULT,
  ROTATION_DEFAULT,
  isValidRotation,
  FLIP_DEFAULT,
  isValidFlip,
  ACCESSORY_DEFAULT,
  isValidAccessory,
  MANUAL_PHASE_DEFAULT,
  isValidManualPhase,
  TOOLBAR_VISIBLE_DEFAULT,
} = require('./constants');

const DEFAULTS = {
  enabled: true,
  /** 新宠物的默认大小；每只宠物自己的大小存在 pets[surfaceId].sizePercent */
  sizePercent: SIZE_PERCENT_DEFAULT,
  activityWidth: ACTIVITY_WIDTH_DEFAULT,
  activePetId: PET_ID_KLEIDIS,
  bounds: null, // { x, y } 仅记录坐标，尺寸始终由 sizePercent 推导
  demoMode: false,
  // 注视灵敏度：off / calm / normal / eager / wide / huge
  lookSensitivity: LOOK_SENSITIVITY_DEFAULT,
  /**
   * 每只宠物各自的配置，键是 surfaceId：
   *   { petId, sizePercent, rotation, flip, accessory, manualPhase }
   * 缺省字段回落到全局默认值（见 readPetConfig）。
   */
  pets: {},
  /** 宠物下方那串浮动按钮（语音 / 气泡开关），默认关掉 */
  toolbarVisible: TOOLBAR_VISIBLE_DEFAULT,
  /** 跟随键鼠活动切换动画（键盘→运行中、点击→回顾、空闲 5 分钟→等待确认） */
  inputAware: true,
  /** 气泡在没活干的时候随机冒一句可爱 / 治愈 / 科普的小话 */
  chatterEnabled: true,
};

/** 上游 aGe：宽度合法性校验（240..480，步进 20） */
function isValidActivityWidth(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= ACTIVITY_WIDTH_MIN &&
    value <= ACTIVITY_WIDTH_MAX &&
    (value - ACTIVITY_WIDTH_MIN) % ACTIVITY_WIDTH_STEP === 0
  );
}

/** 尺寸百分比校验：10 ~ 150 的整数 */
function isValidSizePercent(value) {
  return Number.isInteger(value) && value >= SIZE_PERCENT_MIN && value <= SIZE_PERCENT_MAX;
}

class SettingsStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.values = { ...DEFAULTS };
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.values = { ...DEFAULTS, ...parsed };
    } catch {
      this.values = { ...DEFAULTS };
    }
    if (!isValidActivityWidth(this.values.activityWidth)) this.values.activityWidth = ACTIVITY_WIDTH_DEFAULT;
    if (!isValidSizePercent(this.values.sizePercent)) this.values.sizePercent = SIZE_PERCENT_DEFAULT;
    if (!isValidLookSensitivity(this.values.lookSensitivity)) this.values.lookSensitivity = LOOK_SENSITIVITY_DEFAULT;
    if (!this.values.pets || typeof this.values.pets !== 'object' || Array.isArray(this.values.pets)) this.values.pets = {};
    return this.values;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.values, null, 2) + '\n');
    } catch (error) {
      console.error('[cladis] 设置写入失败:', error.message);
    }
  }

  read(key) {
    return this.values[key];
  }

  write(key, value) {
    this.values[key] = value;
    this.save();
    return value;
  }

  // ------------------------------------------------------------ 每只宠物的配置

  /** 读某只宠物的配置，缺省字段回落到全局默认值 */
  readPetConfig(surfaceId) {
    const stored = (this.values.pets && this.values.pets[surfaceId]) || {};
    return {
      petId: stored.petId ?? this.values.activePetId ?? PET_ID_KLEIDIS,
      sizePercent: isValidSizePercent(stored.sizePercent) ? stored.sizePercent : this.values.sizePercent,
      rotation: isValidRotation(stored.rotation) ? Number(stored.rotation) : ROTATION_DEFAULT,
      flip: isValidFlip(stored.flip) ? stored.flip : FLIP_DEFAULT,
      accessory: isValidAccessory(stored.accessory) ? stored.accessory : ACCESSORY_DEFAULT,
      /** 'auto' = 跟随实际状态；其他值把手动指定的 motion 钉住 */
      manualPhase: isValidManualPhase(stored.manualPhase) ? stored.manualPhase : MANUAL_PHASE_DEFAULT,
    };
  }

  /** 合并写回某只宠物的配置 */
  writePetConfig(surfaceId, patch) {
    const current = this.readPetConfig(surfaceId);
    this.values.pets = { ...(this.values.pets || {}), [surfaceId]: { ...current, ...patch } };
    this.save();
    return this.values.pets[surfaceId];
  }

  removePetConfig(surfaceId) {
    if (!this.values.pets || !(surfaceId in this.values.pets)) return;
    const next = { ...this.values.pets };
    delete next[surfaceId];
    this.values.pets = next;
    this.save();
  }
}

module.exports = { SettingsStore, DEFAULTS, isValidActivityWidth, isValidSizePercent, isValidLookSensitivity };
