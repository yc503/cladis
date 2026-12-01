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
} = require('./constants');

const DEFAULTS = {
  enabled: true,
  sizePercent: 100,
  activityWidth: ACTIVITY_WIDTH_DEFAULT,
  activePetId: PET_ID_KLEIDIS,
  bounds: null, // { x, y } 仅记录坐标，尺寸始终由 sizePercent 推导
  demoMode: false,
  // 注视灵敏度：off / calm / normal / eager（默认 calm，避免一直摇头晃脑）
  lookSensitivity: LOOK_SENSITIVITY_DEFAULT,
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

/** 上游 ubt：尺寸百分比校验（步进为偶数化后的 sprite，限 50..200） */
function isValidSizePercent(value) {
  return Number.isInteger(value) && value >= 50 && value <= 200;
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
    if (!isValidSizePercent(this.values.sizePercent)) this.values.sizePercent = 100;
    if (!isValidLookSensitivity(this.values.lookSensitivity)) this.values.lookSensitivity = LOOK_SENSITIVITY_DEFAULT;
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
}

module.exports = { SettingsStore, DEFAULTS, isValidActivityWidth, isValidSizePercent, isValidLookSensitivity };
