function escapeCsvValue(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function buildCsvContent(records) {
  const headers = [
    'Mode','Model','AlgorithmMode','BatchId','SampleId','Kind','ProcessingMs','P95Ms','FPS','PerfTier','Expected','Outcome','Confirmed','AudioDelivered','HapticDelivered','EffectiveAlert','AudioLatencyMs','HapticLatencyMs','FirstAlertLatencyMs','InvalidReason',
    'Timestamp',
    'Object',
    'RiskLevel',
    'RiskScore',
    'Direction',
    'WalkingPath',
    'DistanceMeters',
    'DistanceRaw',
    'DistanceSource',
    'TtcSeconds',
    'TtcSource',
    'WalkingEtaSeconds',
    'MotionTrend',
    'ApproachStatus',
    'GroundTruth',
    'ErrorPct',
    'PitchDeg',
    'SceneZone',
    'HeadHazardStatus',
    'BottomHeightM',
    'CompositeConfidence',
    'SeenCount',
    'MotionLevel',
    'FrameQuality','AppVersion','FullFalsePositive','CombinedFalsePositive','HeadScanState','HeadScanMs','HeadScanAddedBoxes','FullFrameFoundExpected','CombinedFoundExpected','Background','WindowMs','WindowFrames','BoxFrames','ConfirmedFrames','MaxGapMs','ScanFrames','ScanEnabled','AudioEnabled','ManualAudio','WindowProtocol','LowPower','SpeechLanguage','SessionAudioFault','BuildId'
  ];
  const lines = [headers.join(',')];
  (records || []).forEach(r => {
    const algo = (r.algorithmMode === 'champion') ? 'full_fusion' : (r.algorithmMode || 'legacy');
    const row = [
      r.mode,r.version,algo,r.batchId||'legacy',r.id,r.kind,r.processingMs,Number.isFinite(r.p95Ms)?r.p95Ms:null,Number.isFinite(r.fps)?r.fps.toFixed(2):null,r.perfTier||'',r.expected,r.outcome,
      r.confirmed === undefined ? '' : String(Boolean(r.confirmed)),
      r.audioDelivered === undefined ? '' : String(Boolean(r.audioDelivered)),
      r.hapticDelivered === undefined ? '' : String(Boolean(r.hapticDelivered)),
      r.effectiveAlert === undefined ? '' : String(Boolean(r.effectiveAlert)),
      Number.isFinite(r.audioLatencyMs) ? r.audioLatencyMs : '',
      Number.isFinite(r.hapticLatencyMs) ? r.hapticLatencyMs : '',
      Number.isFinite(r.firstAlertLatencyMs) ? r.firstAlertLatencyMs : (Number.isFinite(r.alertLatencyMs) ? r.alertLatencyMs : ''),
      r.invalidReason || '',
      r.timestamp,
      r.objectName,
      r.riskLevel,
      Number.isFinite(r.riskScore) ? r.riskScore : '',
      r.direction,
      r.walkingPath || '',
      r.distanceMeters !== null && r.distanceMeters !== undefined ? r.distanceMeters.toFixed(2) : '',
      r.distanceRaw !== null && r.distanceRaw !== undefined ? r.distanceRaw.toFixed(2) : '',
      r.distanceSource || '',
      Number.isFinite(r.ttcSeconds) ? r.ttcSeconds.toFixed(1) : '',
      r.ttcSource || '',
      Number.isFinite(r.walkingEtaSeconds) ? r.walkingEtaSeconds.toFixed(1) : '',
      r.motionTrend || '',
      r.approachStatus || '',
      r.groundTruth !== null && r.groundTruth !== undefined ? r.groundTruth.toFixed(2) : '',
      r.errorPct !== null && r.errorPct !== undefined ? `${r.errorPct.toFixed(1)}%` : '',
      r.pitchDeg !== null && r.pitchDeg !== undefined ? r.pitchDeg.toFixed(1) : '',
      r.sceneZone || '',
      r.headHazardStatus || '',
      Number.isFinite(r.bottomHeightMeters) ? r.bottomHeightMeters.toFixed(2) : '',
      Number.isFinite(r.compositeConfidence) ? r.compositeConfidence.toFixed(2) : '',
      r.seenCount || '',
      r.motionLevel || '',
      r.frameQuality || '', r.appVersion, r.fullFalsePositive, r.combinedFalsePositive, r.scanState, r.scanMs, r.scanAdded, r.fullFound, r.combinedFound,
      r.background,r.windowMs,r.windowFrames,r.boxFrames,r.confirmedFrames,r.maxGapMs,r.scanFrames,r.scanEnabled,r.audioEnabled,r.manualAudio,r.windowProtocol,r.lowPower,r.speechLanguage,r.audioFault,r.buildId
    ];
    lines.push(row.map(escapeCsvValue).join(','));
  });
  return `\uFEFF${lines.join('\n')}`;
}

function exportCsvToFile(records) {
  return new Promise((resolve, reject) => {
    const csv = buildCsvContent(records);
    const filename = `urbaneye_experiment_${Date.now()}.csv`;
    const filePath = `${wx.env.USER_DATA_PATH}/${filename}`;
    const fs = wx.getFileSystemManager();
    fs.writeFile({
      filePath,
      data: csv,
      encoding: 'utf8',
      success() {
        resolve({ filePath, filename, csv });
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '寫入 CSV 檔案失敗'));
      }
    });
  });
}

module.exports = {
  buildCsvContent,
  exportCsvToFile
};
