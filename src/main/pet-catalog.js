'use strict';
/**
 * 宠物目录 —— 对应上游 app.asar::out/main/electronMain.js 的 petCatalogController（amr 类，@5922545）。
 *
 * 上游内置宠物表：
 *   const pK = [
 *     { petId: "qoduck",     displayName: "Qoduck",    source: "builtin", supportsLookTracking: true },
 *     { petId: "kleidisDog", displayName: "CreditsGo", source: "builtin", supportsLookTracking: true },
 *   ];
 * 其中 "CreditsGo" 的简体中文名是「克莱迪斯」（见渲染层 i18n: settings.desktopPet.kleidisDog）。
 *
 * 本复刻版把动画表从安装包里抽出来存成 assets/pets/catalog.json（由 tools/build_assets.mjs 生成）。
 */
const fs = require('node:fs');
const path = require('node:path');
const { APP_ORIGIN, PET_ID_KLEIDIS } = require('./constants');

class PetCatalog {
  constructor({ catalogPath, petsDir, getActivePetId, setActivePetId }) {
    this.catalogPath = catalogPath;
    this.petsDir = petsDir;
    this.getActivePetId = getActivePetId;
    this.setActivePetId = setActivePetId;
    this.catalog = this.#load();
  }

  #load() {
    const raw = fs.readFileSync(this.catalogPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.pets) || parsed.pets.length === 0) {
      throw new Error('宠物目录为空，请先运行 npm run build:assets');
    }
    for (const pet of parsed.pets) {
      const dir = path.join(this.petsDir, pet.dir);
      if (!fs.existsSync(dir)) throw new Error(`宠物素材目录缺失: ${dir}`);
    }
    return parsed;
  }

  /** 上游 refreshCatalog：返回 { activePetId, pets: [...摘要], invalidPackageCount } */
  getCatalog() {
    let activePetId = this.getActivePetId();
    if (!this.catalog.pets.some((pet) => pet.petId === activePetId)) {
      activePetId = this.catalog.pets.some((p) => p.petId === PET_ID_KLEIDIS) ? PET_ID_KLEIDIS : this.catalog.pets[0].petId;
      this.setActivePetId(activePetId);
    }
    return {
      activePetId,
      pets: this.catalog.pets.map((pet) => ({
        petId: pet.petId,
        displayName: pet.displayName,
        displayNameEn: pet.displayNameEn,
        tooltip: pet.tooltip,
        source: pet.source,
        supportsLookTracking: pet.supportsLookTracking,
      })),
      invalidPackageCount: 0,
    };
  }

  setActivePet(petId) {
    const pet = this.catalog.pets.find((item) => item.petId === petId);
    if (!pet) throw new Error('DESKTOP_PET_ID_INVALID');
    this.setActivePetId(petId);
    return this.getCatalog();
  }

  /**
   * 上游 getActiveAppearance：渲染器拿到的结构是
   *   { petId, displayName, source, supportsLookTracking, animationSet, lookFrameSet }
   * （见 out/renderer/assets/CeIsdKVD.js 的默认值 W 与 onAppearance 回调 d）
   * 这里额外给出 idleEye 动画与素材 baseUrl。
   */
  getActiveAppearance() {
    return this.getAppearanceFor(this.getCatalog().activePetId);
  }

  /** 按 petId 取外观 —— 每只桌宠可以各是各的品种 */
  getAppearanceFor(petId) {
    const pet =
      this.catalog.pets.find((item) => item.petId === petId) ??
      this.catalog.pets.find((item) => item.petId === this.getCatalog().activePetId) ??
      this.catalog.pets[0];
    // 与渲染器同源，便于 CSP 'self' 生效（上游同样是从自家协议/端口取素材）
    const baseUrl = `${APP_ORIGIN}/assets/pets/${pet.dir}/`;
    return {
      petId: pet.petId,
      displayName: pet.displayName,
      displayNameEn: pet.displayNameEn,
      tooltip: pet.tooltip,
      source: pet.source,
      supportsLookTracking: pet.supportsLookTracking,
      animationSet: pet.animationSet,
      idleEye: pet.idleEye,
      lookFrameSet: pet.lookFrameSet,
      baseUrl,
    };
  }
}

module.exports = { PetCatalog };
