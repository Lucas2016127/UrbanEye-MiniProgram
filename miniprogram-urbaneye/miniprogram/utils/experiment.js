const {percentile}=require('./diagnostics')
const {getDetector}=require('./detectors')
const storage = require('./storage')
const { APP_VERSION, MODEL_CONFIG, getClassLabel } = require('./constants')
const { getReliableThreatDistance } = require('./tracker')

function classifyAlgorithmMode(rawMode) {
  if (rawMode === 'full_fusion' || rawMode === 'champion') return 'full_fusion'
  if (rawMode === 'standard') return 'standard'
  if (rawMode === 'baseline') return 'baseline'
  return 'legacy'
}

function capture(track, frame, stats) {
  if (!frame || frame.mode !== 'live' || !track || track.coasted || track.capturedAt !== frame.capturedAt) return null
  const head = track.headHazard || null
  const ttc = track.ttc || null
  const path = track.walkingPath || null
  const approach = track.approachAnalysis || null
  const fq = frame.frameQuality || null
  return {
    id: frame.session + '-' + frame.frameId, mode:'live', version:getDetector(frame.modelMode).version, appVersion:APP_VERSION, buildId:'R3',
    algorithmMode:track.algorithmMode || 'full_fusion',
    batchId:(stats && stats.batchId) || 'B1',
    timestamp:new Date(frame.capturedAt).toISOString(), _ts:frame.capturedAt,
    objectName:getClassLabel(track.className), riskLevel:track.threatLevel,
    riskScore:Number.isFinite(track.riskScore) ? track.riskScore : null,
    direction:track.direction, distanceMeters:getReliableThreatDistance(track),
    distanceRaw:track.rawDistance, distanceSource:track.distanceSource,
    ttcSeconds:ttc && Number.isFinite(ttc.seconds) ? ttc.seconds : null,
    ttcSource:ttc ? ttc.source : '',
    walkingEtaSeconds:ttc && Number.isFinite(ttc.walkingEtaSeconds) ? ttc.walkingEtaSeconds : null,
    motionTrend:track.motionTrend || 'unknown',
    walkingPath:path ? path.status : '',
    approachStatus:approach ? approach.status : '',
    pitchDeg:frame.pose.orientationAvailable ? frame.pose.pitchDeg : null,
    sceneZone:track.sceneZone.label, processingMs:stats.ms, fps:stats.fps,
    p95Ms:Number.isFinite(stats.p95Ms) ? stats.p95Ms : null,
    perfTier:stats.perfTier || '',
    frameQuality:fq ? fq.state : 'ok',
    compositeConfidence:Number.isFinite(track.compositeConfidence) ? track.compositeConfidence : null,
    seenCount:track.seenCount || 1,
    confirmed:Boolean(track.confirmed),
    audioDelivered:Boolean(track.audioDelivered),
    hapticDelivered:Boolean(track.hapticDelivered),
    alertDelivered:Boolean(track.audioDelivered || track.hapticDelivered),
    motionLevel:track.motionLevel || 'stable',
    headHazardStatus:head ? head.status : '',
    bottomHeightMeters:head && Number.isFinite(head.bottomHeightMeters) ? head.bottomHeightMeters : null,
    groundTruth:null, errorPct:null, kind:'auto'
  }
}

function computeFirstLatency(audioLatencyMs, hapticLatencyMs) {
  const vals = []
  if (Number.isFinite(audioLatencyMs)) vals.push(Math.max(0, Math.round(audioLatencyMs)))
  if (Number.isFinite(hapticLatencyMs)) vals.push(Math.max(0, Math.round(hapticLatencyMs)))
  return vals.length ? Math.min(...vals) : null
}

// Separates detection hit, audio effective alert, haptic effective alert, and deterministic latency metrics.
// alertDelivery: { audioDelivered, hapticDelivered, audioLatencyMs, hapticLatencyMs } bound to THIS trial & target.
function trialRecord(expected, track, frame, stats, alertDelivery = {}) {
  if (frame.mode !== 'live' || !getDetector(frame.modelMode).classes.includes(expected)) return null
  const activeTrack = track && !track.coasted ? track : null
  const record=activeTrack ? capture(activeTrack,frame,stats) : {
    mode:'live', id:frame.session+'-'+frame.frameId, version:getDetector(frame.modelMode).version,
    algorithmMode:(stats && stats.algorithmMode) || 'full_fusion',
    batchId:(stats && stats.batchId) || 'B1',
    timestamp:new Date(frame.capturedAt).toISOString(), _ts:frame.capturedAt,
    objectName:'未偵測到目標', processingMs:stats.ms, fps:stats.fps,
    confirmed:false, audioDelivered:false, hapticDelivered:false, alertDelivered:false,
    pitchDeg:frame.pose.orientationAvailable?frame.pose.pitchDeg:null
  }
  if (!record) return null
  const outcome = !activeTrack ? 'miss' : activeTrack.className===expected ? 'hit' : 'wrong'
  const confirmed = Boolean(activeTrack && activeTrack.confirmed)
  const delivery = (typeof alertDelivery === 'boolean')
    ? { audioDelivered: alertDelivery, hapticDelivered: false, audioLatencyMs: null, hapticLatencyMs: null }
    : (alertDelivery || {})
  const audioDelivered = Boolean(delivery.audioDelivered)
  const hapticDelivered = Boolean(delivery.hapticDelivered)
  const audioLatencyMs = audioDelivered && Number.isFinite(delivery.audioLatencyMs)
    ? Math.max(0, Math.round(delivery.audioLatencyMs)) : null
  const hapticLatencyMs = hapticDelivered && Number.isFinite(delivery.hapticLatencyMs)
    ? Math.max(0, Math.round(delivery.hapticLatencyMs)) : null
  const firstAlertLatencyMs = computeFirstLatency(audioLatencyMs, hapticLatencyMs)
  const alertDelivered = audioDelivered || hapticDelivered
  const audioEffective = outcome === 'hit' && confirmed && audioDelivered
  const hapticEffective = outcome === 'hit' && confirmed && hapticDelivered
  const effectiveAlert = audioEffective || hapticEffective
  return Object.assign(record,{
    kind:'trial', appVersion:APP_VERSION, buildId:'R3', expected:getClassLabel(expected),
    outcome, confirmed, audioDelivered, hapticDelivered, alertDelivered,
    audioEffective, hapticEffective, effectiveAlert,
    audioLatencyMs, hapticLatencyMs, firstAlertLatencyMs,
    alertLatencyMs: firstAlertLatencyMs
  })
}

// Empty-scene controls measure false detections on the sampled frame, not audible false alarms.
const EMPTY_SCENE='__empty_scene__'
function emptySceneRecord(frame,stats,predictions) {
  if (!frame || frame.mode!=='live') return null
  const scan=stats.scan
  const full=scan && scan.state==='ok'?scan.full:predictions
  return {
    mode:'live',kind:'negative',id:frame.session+'-'+frame.frameId+'-negative',
    timestamp:new Date(frame.capturedAt).toISOString(),_ts:frame.capturedAt,
    version:getDetector(frame.modelMode).version,appVersion:APP_VERSION,buildId:'R3',
    algorithmMode:stats.algorithmMode||'full_fusion',batchId:stats.batchId||'B1',
    expected:'空景',objectName:predictions.length?[...new Set(predictions.map(p=>getClassLabel(p.class)))].join('、'):'未檢出',
    outcome:predictions.length?'false_positive':'true_negative',
    fullFalsePositive:full.length>0,combinedFalsePositive:predictions.length>0,
    scanState:scan && scan.state,scanMs:scan && scan.ms,scanAdded:scan && scan.added,
    processingMs:stats.ms,fps:stats.fps,frameQuality:frame.frameQuality.state
  }
}
function invalidTrialRecord(expected, frame, stats, reason) {
  const negative=expected===EMPTY_SCENE
  if (!frame || frame.mode !== 'live' || (!negative && !getDetector(frame.modelMode).classes.includes(expected))) return null
  return {
    mode:'live',
    id:frame.session+'-'+frame.frameId+'-inv',
    appVersion:APP_VERSION,
    buildId:'R3',
    version:getDetector(frame.modelMode).version,
    algorithmMode:(stats && stats.algorithmMode) || 'full_fusion',
    batchId:(stats && stats.batchId) || 'B1',
    timestamp:new Date(frame.capturedAt).toISOString(),
    _ts:frame.capturedAt,
    kind:negative?'negative':'trial',
    expected:negative?'空景':getClassLabel(expected),
    objectName:'無效樣本（' + (reason || '中斷') + '）',
    outcome:'invalid',
    invalidReason:reason || 'interrupted',
    confirmed:false,
    audioDelivered:false,
    hapticDelivered:false,
    alertDelivered:false,
    audioEffective:false,
    hapticEffective:false,
    effectiveAlert:false,
    processingMs:stats && Number.isFinite(stats.ms) ? stats.ms : null,
    fps:stats && Number.isFinite(stats.fps) ? stats.fps : null
  }
}

function save(app, record) {
  if (!record || record.mode !== 'live') return false
  const rows = app.globalData.experimentRecords.filter(r => r.id !== record.id)
  if (record.appVersion===APP_VERSION && !record.buildId) record.buildId='R3'
  rows.unshift(record)
  if (rows.length > 200) {
    let i=rows.length-1
    while (i>=0 && rows[i].kind!=='auto') i--
    if (i<=0) return false
    rows.splice(i,1)
  }
  if (!storage.saveExperimentRecords(rows)) return false
  app.globalData.experimentRecords=rows
  return true
}

function updateTrialDelivery(app, recordId, patch) {
  if (!app || !app.globalData || !Array.isArray(app.globalData.experimentRecords)) return false
  const idx = app.globalData.experimentRecords.findIndex(r => r && r.id === recordId)
  if (idx < 0) return false
  const cur = app.globalData.experimentRecords[idx]
  if (cur.kind !== 'trial' || cur.outcome === 'invalid') return false
  const audioDelivered = Boolean(cur.audioDelivered || (patch && patch.audioDelivered))
  const hapticDelivered = Boolean(cur.hapticDelivered || (patch && patch.hapticDelivered))
  const alertDelivered = audioDelivered || hapticDelivered
  const audioEffective = cur.outcome === 'hit' && Boolean(cur.confirmed) && audioDelivered
  const hapticEffective = cur.outcome === 'hit' && Boolean(cur.confirmed) && hapticDelivered
  const effectiveAlert = audioEffective || hapticEffective
  const audioLatencyMs = Number.isFinite(cur.audioLatencyMs)
    ? cur.audioLatencyMs
    : (patch && Number.isFinite(patch.audioLatencyMs) ? Math.max(0, Math.round(patch.audioLatencyMs)) : null)
  const hapticLatencyMs = Number.isFinite(cur.hapticLatencyMs)
    ? cur.hapticLatencyMs
    : (patch && Number.isFinite(patch.hapticLatencyMs) ? Math.max(0, Math.round(patch.hapticLatencyMs)) : null)
  const firstAlertLatencyMs = computeFirstLatency(audioLatencyMs, hapticLatencyMs)
  const updated = Object.assign({}, cur, {
    audioDelivered, hapticDelivered, alertDelivered,
    audioEffective, hapticEffective, effectiveAlert,
    audioLatencyMs, hapticLatencyMs, firstAlertLatencyMs,
    alertLatencyMs: firstAlertLatencyMs
  })
  const rows = app.globalData.experimentRecords.slice()
  rows[idx] = updated
  if (!storage.saveExperimentRecords(rows)) return false
  app.globalData.experimentRecords = rows
  return true
}

function summary(rows) {
  const valid=rows.filter(r=>r.mode==='live' && r.kind==='label' &&
    Number.isFinite(r.distanceMeters) && r.groundTruth>0)
  const total=valid.reduce((sum,r)=>sum+Math.abs(r.distanceMeters-r.groundTruth),0)
  const allTrials=rows.filter(r=>r.mode==='live' && r.kind==='trial')
  const trials=allTrials.filter(r=>r.outcome!=='invalid')
  const invalidTrials=allTrials.length-trials.length
  const hits=trials.filter(r=>r.outcome==='hit').length
  const missed=trials.filter(r=>r.outcome==='miss').length
  const effectiveAlerts=trials.filter(r=>r.effectiveAlert===true).length
  const audioAlerts=trials.filter(r=>r.audioEffective===true || (r.audioEffective===undefined && r.effectiveAlert===true)).length
  const hapticAlerts=trials.filter(r=>r.hapticEffective===true).length
  return {
    trials:trials.length,
    invalidTrials,
    hits,
    missed,
    wrong:trials.length-hits-missed,
    effectiveAlerts,
    audioAlerts,
    hapticAlerts,
    count:valid.length,
    mae:valid.length ? (total/valid.length).toFixed(2)+' 米' : '未有配對'
  }
}

function filterRecords(records, filter = {}) {
  const scope = filter.scope || 'all_new'
  const batchId = filter.batchId || 'all'
  return (Array.isArray(records) ? records : []).filter(r => {
    if (!r || r.mode !== 'live') return false
    const cls = classifyAlgorithmMode(r.algorithmMode)
    if (scope === 'all_new' && cls === 'legacy') return false
    if (scope !== 'all' && scope !== 'all_new' && cls !== scope) return false
    if (batchId !== 'all') {
      const rowBatch = r.batchId || 'legacy'
      if (rowBatch !== batchId) return false
    }
    return true
  })
}

function analytics(records, filter = {}) {
  const allLive = Array.isArray(records) ? records.filter(r => r && r.mode === 'live') : []
  const legacyCount = allLive.filter(r => classifyAlgorithmMode(r.algorithmMode) === 'legacy').length
  const batchSet = new Set()
  allLive.forEach(r => { if (r.batchId) batchSet.add(r.batchId) })
  const availableBatches = ['all'].concat([...batchSet])

  const list = filterRecords(allLive, filter)
  const withScan=list.filter(r=>r.kind==='trial' && r.outcome!=='invalid' && r.scanState)
  const paired=withScan.filter(r=>r.scanState==='ok' && typeof r.fullFound==='boolean' && typeof r.combinedFound==='boolean')
  const negatives=list.filter(r=>r.kind==='negative' && r.outcome!=='invalid')
  const negativePairs=negatives.filter(r=>r.scanState==='ok')
  const emptySummary={
    total:negatives.length, falsePositives:negatives.filter(r=>r.combinedFalsePositive).length,
    pairs:negativePairs.length,full:negativePairs.filter(r=>r.fullFalsePositive).length,
    combined:negativePairs.filter(r=>r.combinedFalsePositive).length
  }
  const scanSummary={
    pairs:paired.length, skipped:withScan.length-paired.length,
    full:paired.filter(r=>r.fullFound).length,
    combined:paired.filter(r=>r.combinedFound).length,
    additional:paired.filter(r=>!r.fullFound && r.combinedFound).length,
    avgMs:paired.length?Math.round(paired.reduce((sum,r)=>sum+r.scanMs,0)/paired.length):null
  }
  const base = summary(list)
  const hitRatePct = base.trials > 0 ? Math.round((base.hits / base.trials) * 1000) / 10 : null
  const alertRatePct = base.trials > 0 ? Math.round((base.effectiveAlerts / base.trials) * 1000) / 10 : null
  const audioAlertRatePct = base.trials > 0 ? Math.round((base.audioAlerts / base.trials) * 1000) / 10 : null
  const hapticAlertRatePct = base.trials > 0 ? Math.round((base.hapticAlerts / base.trials) * 1000) / 10 : null

  const labelPairs = list.filter(r => r.mode === 'live' && r.kind === 'label' && Number.isFinite(r.groundTruth) && r.groundTruth > 0 && Number.isFinite(r.distanceMeters))
  const allErrPcts = labelPairs.map(r => (
    Number.isFinite(r.errorPct) ? r.errorPct : ((r.distanceMeters - r.groundTruth) / r.groundTruth) * 100
  ))
  const meanAbsPct = allErrPcts.length
    ? Math.round((allErrPcts.reduce((a, b) => a + Math.abs(b), 0) / allErrPcts.length) * 10) / 10
    : null
  const errorSeries = labelPairs.slice(0, 12).reverse().map((r, idx) => ({
    idx: idx + 1,
    label: r.objectName || ('#' + (idx + 1)),
    gt: r.groundTruth,
    est: r.distanceMeters,
    absErr: Math.abs(r.distanceMeters - r.groundTruth),
    errPct: Number.isFinite(r.errorPct) ? r.errorPct : ((r.distanceMeters - r.groundTruth) / r.groundTruth) * 100
  }))

  const timed = list.filter(r => Number.isFinite(r.processingMs) && r.processingMs > 0)
  const latencies = timed.map(r => r.processingMs)
  const avgMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null
  const p95Ms = percentile(latencies, 0.95)
  const fpsVals = timed.map(r => r.fps).filter(Number.isFinite)
  const avgFps = fpsVals.length ? Math.round((fpsVals.reduce((a, b) => a + b, 0) / fpsVals.length) * 10) / 10 : null
  const latencySeries = timed.slice(0, 20).reverse().map(r => r.processingMs)

  const batchFiltered = filterRecords(allLive, { scope: 'all', batchId: filter.batchId || 'all' })
  const modeMeta = [
    { key: 'full_fusion', name: '完整融合' },
    { key: 'standard', name: '標準多幀' },
    { key: 'baseline', name: '基線單幀' }
  ]
  if (batchFiltered.some(r => classifyAlgorithmMode(r.algorithmMode) === 'legacy')) {
    modeMeta.push({ key: 'legacy', name: '舊版資料' })
  }

  const byAlgorithm = modeMeta.map(({ key, name }) => {
    const subset = batchFiltered.filter(r => classifyAlgorithmMode(r.algorithmMode) === key)
    const s = summary(subset)
    const subLat = subset.map(r => r.processingMs).filter(v => Number.isFinite(v) && v > 0)
    const subAvgMs = subLat.length ? Math.round(subLat.reduce((a, b) => a + b, 0) / subLat.length) : null
    return {
      mode: key,
      name,
      total: subset.length,
      trials: s.trials,
      sampleLabel: `${s.trials}/${subset.length}`,
      hitRateText: s.trials > 0 ? Math.round((s.hits / s.trials) * 100) + '%' : '—',
      alertRateText: s.trials > 0 ? Math.round((s.effectiveAlerts / s.trials) * 100) + '%' : '—',
      audioAlertRateText: s.trials > 0 ? Math.round((s.audioAlerts / s.trials) * 100) + '%' : '—',
      hapticAlertRateText: s.trials > 0 ? Math.round((s.hapticAlerts / s.trials) * 100) + '%' : '—',
      maeText: s.count > 0 ? s.mae : '—',
      avgMsText: subAvgMs !== null ? subAvgMs + ' ms' : '—'
    }
  })

  return Object.assign({}, base, {
    windowCount:list.filter(r=>r.kind==='empty_window' && r.outcome!=='invalid').length,
    invalidWindows:list.filter(r=>r.kind==='empty_window' && r.outcome==='invalid').length,
    totalRecords: list.length,
    scanSummary,
    emptySummary,
    allLiveCount: allLive.length,
    legacyCount,
    availableBatches,
    hitRatePct,
    hitRateText: hitRatePct !== null ? hitRatePct.toFixed(1) + '%' : '尚無取樣',
    alertRatePct,
    alertRateText: alertRatePct !== null ? alertRatePct.toFixed(1) + '%' : '尚無取樣',
    audioAlertRatePct,
    audioAlertRateText: audioAlertRatePct !== null ? audioAlertRatePct.toFixed(1) + '%' : '尚無取樣',
    hapticAlertRatePct,
    hapticAlertRateText: hapticAlertRatePct !== null ? hapticAlertRatePct.toFixed(1) + '%' : '尚無取樣',
    meanAbsPct,
    meanAbsPctText: meanAbsPct !== null ? meanAbsPct.toFixed(1) + '%' : '—',
    avgMs,
    p95Ms,
    avgFps,
    latencyText: avgMs !== null ? `均 ${avgMs}ms / P95 ${p95Ms}ms` : '尚無延遲紀錄',
    errorSeries,
    latencySeries,
    byAlgorithm
  })
}

function buildSampleRecords() {
  const mkTrial = (id, algorithmMode, expected, outcome, audioEffective, hapticEffective, processingMs, fps) => ({
    id, mode: 'live', kind: 'trial', appVersion: APP_VERSION, version: MODEL_CONFIG.releaseVersion,
    algorithmMode, batchId: 'SAMPLE', expected, objectName: outcome === 'miss' ? '未偵測到目標' : expected,
    outcome, confirmed: outcome === 'hit',
    audioDelivered: audioEffective, hapticDelivered: hapticEffective, alertDelivered: audioEffective || hapticEffective,
    audioEffective, hapticEffective, effectiveAlert: audioEffective || hapticEffective,
    processingMs, fps
  })
  const mkLabel = (id, algorithmMode, objectName, groundTruth, distanceMeters, processingMs, fps) => ({
    id, mode: 'live', kind: 'label', appVersion: APP_VERSION, version: MODEL_CONFIG.releaseVersion,
    algorithmMode, batchId: 'SAMPLE', objectName, groundTruth, distanceMeters,
    errorPct: ((distanceMeters - groundTruth) / groundTruth) * 100,
    processingMs, fps
  })
  return [
    // full_fusion: 6 trials (5 hit, 1 miss) + 3 labels
    mkTrial('s-t1', 'full_fusion', '電單車', 'hit', true, true, 64, 11.8),
    mkTrial('s-t2', 'full_fusion', '施工路障', 'hit', true, true, 66, 11.4),
    mkTrial('s-t3', 'full_fusion', '凸出招牌', 'hit', true, true, 62, 12.0),
    mkTrial('s-t4', 'full_fusion', '行人護欄', 'hit', true, false, 68, 11.0),
    mkTrial('s-t5', 'full_fusion', '懸空樹枝', 'hit', true, true, 72, 10.6),
    mkTrial('s-t6', 'full_fusion', '棚架', 'miss', false, false, 92, 9.2),
    mkLabel('s-l1', 'full_fusion', '電單車', 2.0, 2.15, 65, 11.5),
    mkLabel('s-l2', 'full_fusion', '施工路障', 1.5, 1.42, 61, 12.1),
    mkLabel('s-l3', 'full_fusion', '凸出招牌', 2.5, 2.74, 63, 11.9),
    // standard: 3 trials (3 hit) + 2 labels
    mkTrial('s-t7', 'standard', '電單車', 'hit', true, true, 60, 12.2),
    mkTrial('s-t8', 'standard', '施工路障', 'hit', true, true, 62, 11.9),
    mkTrial('s-t9', 'standard', '凸出招牌', 'hit', false, true, 65, 11.3),
    mkLabel('s-l4', 'standard', '行人護欄', 3.0, 2.81, 61, 12.0),
    mkLabel('s-l5', 'standard', '電線桿', 1.8, 2.02, 59, 12.4),
    // baseline: 3 trials (2 hit, 1 wrong) + 1 label
    mkTrial('s-t10', 'baseline', '電單車', 'hit', true, true, 58, 12.8),
    mkTrial('s-t11', 'baseline', '施工路障', 'hit', true, false, 59, 12.5),
    mkTrial('s-t12', 'baseline', '凸出招牌', 'wrong', false, false, 61, 12.1),
    mkLabel('s-l6', 'baseline', '棚架', 2.2, 2.00, 60, 12.2)
  ]
}

function buildSampleAnalytics() {
  const computed = analytics(buildSampleRecords(), { scope: 'all_new', batchId: 'all' })
  return Object.assign({}, computed, {
    hitRateText: `${computed.hitRateText}（範例）`,
    alertRateText: `${computed.alertRateText}（範例）`,
    audioAlertRateText: `${computed.audioAlertRateText}（範例）`,
    hapticAlertRateText: `${computed.hapticAlertRateText}（範例）`
  })
}

module.exports={capture,save,updateTrialDelivery,summary,trialRecord,invalidTrialRecord,analytics,filterRecords,classifyAlgorithmMode,EMPTY_SCENE,emptySceneRecord,buildSampleRecords,buildSampleAnalytics}
