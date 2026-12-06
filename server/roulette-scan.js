const fs = require('fs');
const path = require('path');

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.wma', '.opus']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);

/**
 * Скан папки рулетки (имена без учёта регистра):
 *   Rulett01.mp3 …            → музыка прокрутки
 *   RulettEnd.wav, RulettEnd01.wav, RulettEnd02.mp3 … → звуки остановки (случайный выбор)
 *   RuletIco1.png, RuletIco2.png… → иконки платформ (по порядку)
 *   прочие изображения       → фоны
 */
function scanRoulette(dir) {
  const manifest = { dir, music: [], stopSounds: [], icons: [], backgrounds: [] };
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return manifest; }

  const fileNumber = name => {
    const m = name.match(/(\d+)/);
    return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
  };

  for (const name of entries) {
    const ext = path.extname(name).toLowerCase();
    const base = path.basename(name, ext).toLowerCase();

    if (AUDIO_EXTS.has(ext)) {
      if (base.startsWith('rulettend')) manifest.stopSounds.push(name);  // проверка ДО 'rulett'!
      else if (base.startsWith('rulett')) manifest.music.push(name);
    } else if (IMAGE_EXTS.has(ext)) {
      if (base.startsWith('ruletico')) manifest.icons.push(name);
      else manifest.backgrounds.push(name);
    }
  }

  manifest.music.sort((a, b) => fileNumber(a) - fileNumber(b) || a.localeCompare(b));
  manifest.stopSounds.sort((a, b) => fileNumber(a) - fileNumber(b) || a.localeCompare(b));
  manifest.icons.sort((a, b) => fileNumber(a) - fileNumber(b) || a.localeCompare(b));
  manifest.backgrounds.sort();
  return manifest;
}

module.exports = { scanRoulette };