const { DYNAMIC_AUDIO_PHRASES, MODEL_CONFIG } = require('./constants');

const AIRBORNE_SET = new Set(MODEL_CONFIG.airborneClasses);
let pack5Loaded = false;
let pack5Loading = null;

function isMultilangPackReady(language) {
  if (!language || language === 'yue-HK') return true;
  return pack5Loaded;
}

function ensureLanguagePack(language) {
  if (!language || language === 'yue-HK') return Promise.resolve(true);
  if (pack5Loaded) return Promise.resolve(true);
  if (pack5Loading) return pack5Loading;
  if (typeof require !== 'undefined' && typeof require.async === 'function') {
    pack5Loading = require.async('../pack5/manifest.js')
      .then(() => {
        pack5Loaded = true;
        pack5Loading = null;
        return true;
      })
      .catch(() => {
        pack5Loading = null;
        return false;
      });
    return pack5Loading;
  }
  // In synchronous Node test environments, pack5 files exist directly on disk.
  pack5Loaded = true;
  return Promise.resolve(true);
}

function getPhraseSource(key, language = 'yue-HK') {
  if (/^(whole_[0-4]|fraction_[1-9]|five)$/.test(key)) {
    return language === 'yue-HK' ? '/assets/audio/distance/' + key + '.mp3' : null;
  }
  if (!DYNAMIC_AUDIO_PHRASES[key]) return null;
  if ((language === 'zh-CN' || language === 'en-US') && (pack5Loaded || typeof require.async !== 'function')) {
    return `/pack5/${language}/${key}.mp3`;
  }
  return DYNAMIC_AUDIO_PHRASES[key];
}

function getDirectionPhraseKey(direction) {
  if (direction === 'left') return 'dir_left';
  if (direction === 'right') return 'dir_right';
  return 'dir_center';
}

function getObjectPhraseKey(className) {
  const key = 'obj_' + String(className).replace(/ /g, '_');
  return DYNAMIC_AUDIO_PHRASES[key] ? key : null;
}

function getDistancePhraseKey(distance) {
  if (!Number.isFinite(distance) || distance <= 0) return 'dist_unknown';
  if (distance < 1.5) return 'dist_1';
  if (distance < 2.5) return 'dist_2';
  if (distance < 3.5) return 'dist_3';
  if (distance <= 4.8) return 'dist_4';
  return null;
}

// Keep alert deduplication in coarse bands, even when speaking the displayed decimal.
function distanceWords(distance, language = 'yue-HK') {
  const key = getDistancePhraseKey(distance);
  if (language !== 'yue-HK' || key === 'dist_unknown') return key ? [key] : [];
  const tenths = Math.round(Number(distance.toFixed(1)) * 10);
  if (tenths < 1) return ['dist_unknown'];
  if (tenths > 50) return [];
  if (tenths === 50) return ['five'];
  if (!(tenths % 10)) return ['dist_' + tenths / 10];
  return ['whole_' + Math.floor(tenths / 10), 'fraction_' + tenths % 10];
}

function isTrackHeadRisk(track) {
  if (track && track.headHazard) {
    return Boolean(track.headHazard.isHeadHazard);
  }
  return Boolean(
    (track && track.sceneZone && track.sceneZone.name === 'headChest')
    || (track && AIRBORNE_SET.has(track.className))
  );
}

function isTrackOverheadClear(track) {
  return Boolean(track && track.headHazard && track.headHazard.status === 'overhead_clear');
}

function buildCantoneseAlertPlan(track, reliableDistance, language = 'yue-HK') {
  if (!track) return null;
  const dirKey = getDirectionPhraseKey(track.direction);
  const objKey = track.classUncertain ? null : getObjectPhraseKey(track.className);
  const distKey = getDistancePhraseKey(reliableDistance);
  const words = distanceWords(reliableDistance, language);
  const headRisk = isTrackHeadRisk(track);
  const overheadClear = isTrackOverheadClear(track);
  const keys = [];
  let priority = 1;
  let urgent = false;
  let fallbackPrompt = 'obstacleAhead';

  if (track.threatLevel === 'emergency') {
    priority = 3;
    urgent = true;
    keys.push('level_stop', dirKey);
    if (headRisk) keys.push('zone_head');
    if (objKey) keys.push(objKey);
    if (track.threatReason === 'ttc') {
      keys.push('ttc_soon');
      fallbackPrompt = 'approaching';
    } else if (track.threatReason === 'approach') {
      keys.push('approach');
      fallbackPrompt = 'approaching';
    } else {
      if (words[0] !== 'dist_unknown') keys.push(...words);
      fallbackPrompt = 'emergencyStop';
    }
  } else if (track.threatLevel === 'warning') {
    priority = 2;
    keys.push(dirKey);
    if (headRisk) keys.push('zone_head');
    if (objKey) keys.push(objKey);
    keys.push(...words);
    keys.push('level_slow');
    fallbackPrompt = headRisk
      ? 'headHeightObstacle'
      : Number.isFinite(reliableDistance) ? 'obstacleAhead' : 'distanceUncertain';
  } else {
    priority = 1;
    keys.push(dirKey);
    if (overheadClear) keys.push('zone_overhead');
    else if (headRisk) keys.push('zone_head');
    if (objKey) keys.push(objKey);
    keys.push('level_notice');
    fallbackPrompt = headRisk
      ? 'headHeightObstacle'
      : Number.isFinite(reliableDistance) ? 'obstacleAhead' : 'distanceUncertain';
  }

  const validKeys = keys.filter(k => Boolean(getPhraseSource(k, language)));
  const dedupeKey = `${track.threatLevel}:${track.direction}:${track.className}:${headRisk ? 'H' : overheadClear ? 'O' : 'G'}:${distKey || 'far'}`;
  // Stable emergency key ignores boundary jitter on direction/distance so "請停步" is never cut off mid-sentence.
  const emergencyKey = track.threatLevel === 'emergency'
    ? `emergency:${track.className}:${track.threatReason || 'distance'}`
    : dedupeKey;

  return {
    keys: validKeys,
    priority,
    urgent,
    fallbackPrompt,
    dedupeKey,
    emergencyKey,
    headRisk
  };
}

module.exports = {
  isMultilangPackReady,
  ensureLanguagePack,
  getPhraseSource,
  getDirectionPhraseKey,
  getObjectPhraseKey,
  getDistancePhraseKey,
  distanceWords,
  isTrackHeadRisk,
  isTrackOverheadClear,
  buildCantoneseAlertPlan,
  buildDynamicAlertPlan: buildCantoneseAlertPlan
};
