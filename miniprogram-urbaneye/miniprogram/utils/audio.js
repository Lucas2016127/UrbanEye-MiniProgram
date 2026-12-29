const { LOCAL_AUDIO_PROMPTS, THRESHOLDS } = require('./constants');
const { getPhraseSource, ensureLanguagePack } = require('./phrases');

const PROMPT_PRIORITIES = {
  emergencyStop: 3,
  approaching: 3,
  headHeightObstacle: 2,
  distanceUncertain: 2,
  obstacleAhead: 1,
  engineSwitching: 1,
  detectionPaused: 1
};

function isCriticalPhraseKey(key) {
  if (!key) return false;
  return key === 'level_stop'
    || key === 'level_slow'
    || key === 'level_notice'
    || key === 'approach'
    || key === 'ttc_soon'
    || key.startsWith('obj_')
    || key.startsWith('prompt:');
}

class AlertAudioManager {
  constructor(onFeedbackFailure = null) {
    this.onFeedbackFailure = onFeedbackFailure;
    this.hapticEpoch = 0;
    this.audioContext = null;
    this.isPlaying = false;
    this.activePriority = 0;
    this.activeIsSystemCue = false;
    this.lastPlayedAt = 0;
    this.lastAlertPlayedAt = 0;
    this.lastEmergencyPlayedAt = 0;
    this.lastEmergencyKey = '';
    this.lastDedupeKey = '';
    this.lastPulseAt = 0;
    this.emergencyVibrateUntil = 0;
    this.lastEmergencyVibrateAt = 0;
    this.queue = [];
    this.queueToken = 0;
    this.clipSeq = 0;
    this.currentClipId = 0;
    this.currentItem = null;
    this.currentSrc = null;
    this.currentRetryCount = 0;
    this.fallbackPrompt = null;
    this.activeCallback = null;
    this.activeResultSent = false;
    this.activeCompletedKeys = [];
    this.activeRequiredCritical = false;
    this.stopAfterCriticalDelivery = false;
    this.pendingAlert = null;
    this.pendingTimer = null;
    this.hapticTimer = null;
    this.playStartWatchdog = null;
    this.clipEndWatchdog = null;
    this.playStartTimeoutMs = 1800;
    this.clipEndTimeoutMs = 8000;
    this.audioOptionConfigured = false;
    this.outputRequest = null;
    this.cameraActive = false;
    this.iosCamera = false;
    this.useWebAudio = false;
    this.interrupted = false;
    this.resetStats();
  }

  resetStats() {
    this.stats = {
      sequencesRequested: 0,
      sequencesDelivered: 0,
      alertRequests: 0,
      alertStarted: 0,
      alertCompleted: 0,
      interruptions: 0,
      cancelledBeforeDelivery: 0,
      webAttempts: 0,
      webEnded: 0,
      clipsAttempted: 0,
      clipsPlayed: 0,
      clipsEnded: 0,
      clipsErrored: 0,
      stallsDetected: 0,
      stallsRecovered: 0
    };
  }

  getStats() {
    const s = this.stats || {};
    const req = s.sequencesRequested || 0;
    const deliv = s.sequencesDelivered || 0;
    return Object.assign({}, s, {
      deliveryRatePct: req > 0 ? Math.round((deliv * 1000) / req) / 10 : null
    });
  }

  clearPlaybackWatchdogs() {
    clearTimeout(this.playStartWatchdog);
    this.playStartWatchdog = null;
    clearTimeout(this.clipEndWatchdog);
    this.clipEndWatchdog = null;
  }

  invalidateOutput() {
    // The camera may take over the route between stream start and frame one.
    // Do not change output mid-clip. Reconfigure before the next sequence.
    this.audioOptionConfigured = false;
    if (this.outputRequest) this.outputRequest.outdated = true;
  }

  cancelOutputRequest() {
    if (this.outputRequest) clearTimeout(this.outputRequest.timer);
    this.outputRequest = null;
  }

  configureAudioOption(ready) {
    if (this.useWebAudio || this.audioOptionConfigured || typeof wx === 'undefined' ||
        typeof wx.setInnerAudioOption !== 'function') return ready();
    if (!this.cameraActive || this.iosCamera) {
      // Match the 4.3.5 native path on iOS. Keep the route that played
      // state_start and start the clip in this turn, without a bridge round trip.
      try {
        wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: false, fail() {} });
        this.audioOptionConfigured = true;
      } catch (_) {}
      return ready();
    }
    const request = this.outputRequest = {};
    const finish = ok => {
      if (this.outputRequest !== request) return;
      this.cancelOutputRequest();
      this.audioOptionConfigured = ok && !request.outdated;
      ready();
    };
    // A missing callback must not hold up the alert queue indefinitely.
    request.timer = setTimeout(() => finish(false), 180);
    try {
      wx.setInnerAudioOption({
        obeyMuteSwitch: false, mixWithOther: false, speakerOn: true,
        success: () => finish(true), fail: () => finish(false)
      });
    } catch (_) { finish(false); }
  }

  beginCameraAudio(onResume, iosCamera = false) {
    this.cameraActive = true;
    this.useWebAudio = false;
    this.iosCamera = iosCamera;
    this.invalidateOutput();
    if (['onAudioInterruptionBegin','offAudioInterruptionBegin',
         'onAudioInterruptionEnd','offAudioInterruptionEnd'].some(k => typeof wx[k] !== 'function')) return;
    const begin = () => {
      if (this.interruptionBegin !== begin) return;
      this.stats.interruptions++;
      this.interruptedAt = Date.now();
      this.interrupted = true;
      this.stopSpeech();
    };
    const end = () => {
      if (this.interruptionEnd !== end || !this.interrupted) return;
      this.interrupted = false;
      // Let the next fresh frame decide what to say, never replay an old alert.
      onResume();
    };
    this.interruptionBegin = begin;
    this.interruptionEnd = end;
    try {
      wx.onAudioInterruptionEnd(end);
      wx.onAudioInterruptionBegin(begin);
    } catch (_) { this.removeInterruptionListeners(); }
  }

  checkCameraInterruption(now) {
    // A missed end event must not turn into a permanent in-app mute.
    // Only a live camera frame may release the local gate. The OS still
    // owns audio focus. No sound is queued or played by this check.
    if (this.interrupted && this.interruptionEnd && now - this.interruptedAt >= 2000) {
      this.interruptionEnd();
    }
  }

  removeInterruptionListeners() {
    const begin = this.interruptionBegin, end = this.interruptionEnd;
    this.interruptionBegin = this.interruptionEnd = null;
    if (begin) try { wx.offAudioInterruptionBegin(begin); } catch (_) {}
    if (end) try { wx.offAudioInterruptionEnd(end); } catch (_) {}
  }

  endCameraAudio() {
    this.removeInterruptionListeners();
    this.useWebAudio = false;
    this.interrupted = false;
    this.cameraActive = false;
    this.iosCamera = false;
    this.stop();
  }

  hasDeliveredCriticalContent() {
    if (!this.activeCompletedKeys.length) return false;
    if (!this.activeRequiredCritical) return true;
    return this.activeCompletedKeys.some(isCriticalPhraseKey);
  }

  finalizeActiveResult(ok) {
    if (this.activeResultSent) return;
    this.activeResultSent = true;
    if (ok) {
      this.stats.sequencesDelivered++;
      if (this.activeObstacle) this.stats.alertCompleted++;
    }
    else if (this.onFeedbackFailure) this.onFeedbackFailure('audio');
    const cb = this.activeCallback;
    this.activeCallback = null;
    if (typeof cb === 'function') cb(Boolean(ok));
  }

  clearPending(cancel = true) {
    const pending = this.pendingAlert;
    this.pendingAlert = null;
    clearTimeout(this.pendingTimer);
    this.pendingTimer = null;
    if (cancel && pending && typeof pending.onResult === 'function') pending.onResult(false);
  }

  cancelUndelivered() {
    if (this.isPlaying && !this.activeResultSent) this.stats.cancelledBeforeDelivery++;
    const cb = this.activeCallback;
    this.activeCallback = null;
    // Preemption is not a device failure. Allow a later frame to retry.
    if (!this.activeResultSent && typeof cb === 'function') cb(false);
  }

  /**
   * Prepares audio pipeline for a newly started controlled trial without accumulating multi-round queue lag:
   * - If prior audio already delivered its critical phrase (only trailing clips left), stop it immediately.
   * - If prior audio is still playing its critical phrase, mark stopAfterCriticalDelivery so trailing clips
   *   are skipped the instant the critical phrase confirms.
   */
  prepareForNewTrial() {
    this.lastDedupeKey = '';
    this.lastAlertPlayedAt = 0;
    this.lastEmergencyKey = '';
    this.lastEmergencyPlayedAt = 0;
    this.clearPending();
    if (this.isPlaying) {
      if (this.activeResultSent || this.activeIsSystemCue) {
        this.stop();
        return { waitingPriorCritical: false };
      }
      this.stopAfterCriticalDelivery = true;
      return { waitingPriorCritical: true };
    }
    return { waitingPriorCritical: false };
  }

  resetDedupeForNewTrial() {
    return this.prepareForNewTrial();
  }

  disposeContext(ctx) {
    this.clearPlaybackWatchdogs();
    if (!ctx) return;
    if (this.audioContext === ctx) this.audioContext = null;
    try { ctx.stop(); } catch (_) {}
    try { if (typeof ctx.destroy === 'function') ctx.destroy(); } catch (_) {}
  }

  /**
   * Creates a fresh InnerAudioContext bound to an immutable (token, clipId) pair.
   * Delayed callbacks from a previously stopped clip can NEVER match a newly started clip
   * (fixes "請停步" being skipped by a 1ms-late onEnded from the previous sound!).
   */
  playClipOnFreshContext(item, token) {
    try {
      this.openClip(item, token);
    } catch (_) {
      // Some devices throw before an audio context can report onError.
      if (token !== this.queueToken || this.currentItem !== item) return;
      this.queue = [];
      this.advanceQueue(token);
    }
  }

  openClip(item, token) {
    this.disposeContext(this.audioContext);
    const clipId = ++this.clipSeq;
    this.currentClipId = clipId;
    this.currentItem = item;
    this.currentSrc = item.src;
    this.stats.clipsAttempted++;

    let web = this.iosCamera && this.useWebAudio;
    let ctx;
    if (web) {
      this.stats.webAttempts++;
      try { ctx = wx.createInnerAudioContext({ useWebAudioImplement: true }); }
      catch (_) { /* Optional backend unavailable on this client. */ }
      if (!ctx) {
        this.stats.clipsErrored++;
        web = this.useWebAudio = false;
      }
    }
    if (!web) ctx = wx.createInnerAudioContext({ useWebAudioImplement: false });
    this.audioContext = ctx;
    if (!web) ctx.obeyMuteSwitch = false;
    let started = false;
    // Camera speech is made up of short bundled words. An 8 s timeout
    // would block several live alerts. Long standalone prompts need longer.
    const finishMs = !this.iosCamera ? this.clipEndTimeoutMs :
      (/^(prompt:|state_)/.test(item.key) ? 4000 : 2400);

    const isStale = () => (
      token !== this.queueToken
      || clipId !== this.currentClipId
      || this.audioContext !== ctx
      || !this.isPlaying
    );

    const handleFailure = (err, isStall = false) => {
      if (isStale()) return;
      this.clearPlaybackWatchdogs();
      if (isStall) this.stats.stallsDetected++;
      else this.stats.clipsErrored++;
      if (!isStall) console.warn('InnerAudioContext error:', err);
      // Release the old context before attempting to switch speaker output.
      this.disposeContext(ctx);
      this.invalidateOutput();
      // Retry failed/stalled clip once on a fresh isolated context
      if (this.currentSrc && this.currentRetryCount < 1) {
        this.currentRetryCount++;
        // Switch backend once for a failed clip. Keep the working one
        // for the rest of this session. Never run both at the same time.
        if (this.iosCamera) this.useWebAudio = !web;
        if (isStall) this.retryAfterStallId = clipId + 1;
        this.configureAudioOption(() => this.playClipOnFreshContext(item, token));
        return;
      }
      this.currentRetryCount = 0;
      this.useWebAudio = false;
      const fallback = this.fallbackPrompt;
      this.fallbackPrompt = null;
      if (fallback && LOCAL_AUDIO_PROMPTS[fallback]) {
        this.queue = [{ key: `prompt:${fallback}`, src: LOCAL_AUDIO_PROMPTS[fallback] }];
        this.advanceQueue(token);
        return;
      }
      // A missing integer must never leave a dangling spoken decimal.
      if (item.key.startsWith('whole_') && this.queue[0] && this.queue[0].key.startsWith('fraction_')) this.queue.shift();
      if (this.queue.length) {
        this.advanceQueue(token);
        return;
      }
      const delivered = this.hasDeliveredCriticalContent();
      this.finalizeActiveResult(delivered);
      this.currentItem = null;
      this.currentSrc = null;
      this.isPlaying = false;
      this.activePriority = 0;
      this.activeIsSystemCue = false;
      this.drainPending();
    };

    if (typeof ctx.onPlay === 'function') {
      ctx.onPlay(() => {
        if (isStale()) return;
        if (!started) {
          started = true;
          this.stats.clipsPlayed++;
          if (this.activeObstacle && !this.obstacleStarted) {
            this.obstacleStarted = true;
            this.stats.alertStarted++;
          }
        }
        clearTimeout(this.playStartWatchdog);
        this.playStartWatchdog = null;
        clearTimeout(this.clipEndWatchdog);
        this.clipEndWatchdog = setTimeout(() => handleFailure(new Error('clip_end_timeout'), true), finishMs);
        if (this.clipEndWatchdog && typeof this.clipEndWatchdog.unref === 'function') this.clipEndWatchdog.unref();
      });
    }

    ctx.onEnded(() => {
      if (isStale()) return;
      this.clearPlaybackWatchdogs();
      if (!started) {
        started = true;
        this.stats.clipsPlayed++;
      }
      this.stats.clipsEnded++;
      if (web) this.stats.webEnded++;
      if (this.retryAfterStallId === clipId) this.stats.stallsRecovered++;
      if (item && item.key) {
        this.activeCompletedKeys.push(item.key);
        // Immediately confirm delivery as soon as a critical warning phrase completes
        // (do not wait 4+ seconds for trailing clips to finish!).
        if (!this.activeResultSent && this.hasDeliveredCriticalContent()) {
          this.finalizeActiveResult(true);
          // If a newer controlled trial is waiting, cut trailing non-critical clips now so backlog never accumulates!
          if (this.stopAfterCriticalDelivery) {
            this.stopAfterCriticalDelivery = false;
            this.queue = [];
          }
        }
      }
      this.currentRetryCount = 0;
      this.advanceQueue(token);
    });

    ctx.onError(err => handleFailure(err, false));

    this.isPlaying = true;
    // Arm before play. Synchronous callbacks may already start another clip.
    const hasStart = typeof ctx.onPlay === 'function' && this.playStartTimeoutMs > 0;
    const timeout = hasStart ? (this.iosCamera ? 1000 : this.playStartTimeoutMs) : finishMs;
    this.playStartWatchdog = setTimeout(() => {
      if (!started) handleFailure(new Error(hasStart ? 'play_start_timeout' : 'clip_end_timeout'), true);
    }, timeout);
    if (this.playStartWatchdog && typeof this.playStartWatchdog.unref === 'function') this.playStartWatchdog.unref();
    try {
      ctx.src = item.src;
      if (!isStale()) ctx.play();
    } catch (err) {
      if (!this.iosCamera || !this.activeObstacle) throw err;
      handleFailure(err);
    }
  }

  getRemainingCooldownMs(dedupeKey, isSystemCue, now) {
    const referenceTime = isSystemCue ? this.lastPlayedAt : this.lastAlertPlayedAt;
    if (!referenceTime) return 0;
    const sameAlert = dedupeKey === this.lastDedupeKey;
    const cooldown = sameAlert
      ? THRESHOLDS.DYNAMIC_ALERT_COOLDOWN_MS
      : THRESHOLDS.LOCAL_PROMPT_COOLDOWN_MS;
    return Math.max(0, cooldown - (now - referenceTime));
  }

  drainPending() {
    if (this.isPlaying || !this.pendingAlert) return;
    const next = this.pendingAlert;
    const now = Date.now();
    const sameAlert = next.dedupeKey === this.lastDedupeKey;
    const remainingMs = this.getRemainingCooldownMs(next.dedupeKey, next.isSystemCue, now);

    if (remainingMs > 0) {
      if (sameAlert) {
        this.clearPending();
        return;
      }
      clearTimeout(this.pendingTimer);
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.drainPending();
      }, remainingMs);
      return;
    }

    this.clearPending(false);
    this.startItems(
      next.items,
      next.priority,
      now,
      next.dedupeKey,
      next.fallbackPrompt,
      next.isSystemCue,
      next.onResult,
      next.requireCritical
    );
  }

  schedulePending(alert, delayMs) {
    if (this.pendingAlert && this.pendingAlert.priority > alert.priority) return false;
    this.clearPending();
    this.pendingAlert = alert;
    if (delayMs > 0) {
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null;
        this.drainPending();
      }, delayMs);
    }
    return true;
  }

  advanceQueue(token) {
    if (token !== this.queueToken) return;
    if (!this.queue.length) {
      const delivered = this.hasDeliveredCriticalContent();
      this.finalizeActiveResult(delivered);
      this.disposeContext(this.audioContext);
      this.isPlaying = false;
      this.activePriority = 0;
      this.activeIsSystemCue = false;
      this.currentItem = null;
      this.currentSrc = null;
      this.fallbackPrompt = null;
      this.drainPending();
      return;
    }
    const nextItem = this.queue.shift();
    this.currentRetryCount = 0;
    this.playClipOnFreshContext(nextItem, token);
  }

  playPrompt(promptName, urgent = false, audioEnabled = true, onResult = null) {
    if (!audioEnabled || this.interrupted) return false;
    const src = LOCAL_AUDIO_PROMPTS[promptName];
    if (!src) return false;

    const now = Date.now();
    const priority = PROMPT_PRIORITIES[promptName] || 1;
    if (this.isPlaying && priority < this.activePriority && !this.activeIsSystemCue) {
      return false;
    }
    if (!urgent && now - this.lastPlayedAt < THRESHOLDS.LOCAL_PROMPT_COOLDOWN_MS) {
      return false;
    }

    return this.startItems(
      [{ key: `prompt:${promptName}`, src }],
      priority,
      now,
      `prompt:${promptName}`,
      null,
      false,
      onResult,
      false
    );
  }

  playSequence(phraseKeys, options = {}) {
    const audioEnabled = options.audioEnabled !== undefined ? options.audioEnabled : true;
    const obstacle = Boolean(this.cameraActive && audioEnabled && options.automaticObstacle);
    if (obstacle) this.stats.alertRequests++;
    if (!audioEnabled || this.interrupted) return false;
    const language = options.language || 'yue-HK';
    if (language !== 'yue-HK') {
      ensureLanguagePack(language);
    }
    const items = (phraseKeys || [])
      .map(k => ({ key: k, src: getPhraseSource(k, language), obstacle }))
      .filter(item => Boolean(item.src));
    if (!items.length) {
      return options.fallbackPrompt
        ? this.playPrompt(options.fallbackPrompt, Boolean(options.urgent), audioEnabled, options.onResult || null)
        : false;
    }

    const now = Date.now();
    const urgent = Boolean(options.urgent);
    const isSystemCue = Boolean(options.isSystemCue);
    const priority = Number.isFinite(options.priority) ? options.priority : (urgent ? 3 : 1);
    const dedupeKey = `${language}:${options.dedupeKey || phraseKeys.join('+')}`;
    const emergencyKey = `${language}:${options.emergencyKey || options.dedupeKey || phraseKeys.join('+')}`;
    const onResult = typeof options.onResult === 'function' ? options.onResult : null;
    const requireCritical = !isSystemCue && items.some(item => isCriticalPhraseKey(item.key));

    if (this.isPlaying && priority < this.activePriority && !this.activeIsSystemCue) {
      return false;
    }

    if (urgent) {
      if (priority >= 3) {
        const sameEmergency = emergencyKey === this.lastEmergencyKey;
        const sinceEmergency = now - this.lastEmergencyPlayedAt;
        if (
          !options.bypassEmergencyCooldown
          && sameEmergency
          && (this.isPlaying || sinceEmergency < THRESHOLDS.EMERGENCY_ALERT_COOLDOWN_MS)
        ) {
          return false;
        }
        this.lastEmergencyPlayedAt = now;
        this.lastEmergencyKey = emergencyKey;
      }
      return this.startItems(items, priority, now, dedupeKey, options.fallbackPrompt || null, isSystemCue, onResult, requireCritical);
    }

    const sameAlert = dedupeKey === this.lastDedupeKey;
    const remainingMs = this.getRemainingCooldownMs(dedupeKey, isSystemCue, now);

    if (this.isPlaying) {
      if (priority > this.activePriority || (this.activeIsSystemCue && !isSystemCue)) {
        if (!sameAlert || remainingMs <= 0) {
          return this.startItems(items, priority, now, dedupeKey, options.fallbackPrompt || null, isSystemCue, onResult, requireCritical);
        }
        return false;
      }
      if (!isSystemCue && !sameAlert) {
        return this.schedulePending({
          items,
          priority,
          dedupeKey,
          fallbackPrompt: options.fallbackPrompt || null,
          isSystemCue,
          onResult,
          requireCritical
        }, 0);
      }
      return false;
    }

    if (remainingMs > 0) {
      if (!isSystemCue && !sameAlert) {
        return this.schedulePending({
          items,
          priority,
          dedupeKey,
          fallbackPrompt: options.fallbackPrompt || null,
          isSystemCue,
          onResult,
          requireCritical
        }, remainingMs);
      }
      return false;
    }

    return this.startItems(items, priority, now, dedupeKey, options.fallbackPrompt || null, isSystemCue, onResult, requireCritical);
  }

  startItems(items, priority, now, dedupeKey, fallbackPrompt, isSystemCue = false, onResult = null, requireCritical = false) {
    this.cancelOutputRequest();
    this.retryAfterStallId = null;
    this.clearPending();
    this.cancelUndelivered();
    this.queueToken++;
    const token = this.queueToken;
    this.currentClipId = 0;
    this.disposeContext(this.audioContext);
    this.stats.sequencesRequested++;
    this.activeObstacle = Boolean(items[0] && items[0].obstacle);
    this.obstacleStarted = false;
    this.queue = items.slice();
    this.activePriority = priority;
    this.activeIsSystemCue = Boolean(isSystemCue);
    this.activeCallback = typeof onResult === 'function' ? onResult : null;
    this.activeResultSent = false;
    this.activeCompletedKeys = [];
    this.activeRequiredCritical = Boolean(requireCritical);
    this.stopAfterCriticalDelivery = false;
    this.lastPlayedAt = now;
    if (!isSystemCue) {
      this.lastAlertPlayedAt = now;
      this.lastDedupeKey = dedupeKey;
    }
    this.fallbackPrompt = fallbackPrompt;
    this.isPlaying = true;
    this.configureAudioOption(() => this.advanceQueue(token));
    return !this.activeResultSent || this.hasDeliveredCriticalContent();
  }

  vibrate(method, type, onResult) {
    const epoch = this.hapticEpoch;
    let result;
    const finish = ok => {
      if (result !== undefined) return;
      result = ok;
      if (!ok && epoch === this.hapticEpoch && this.onFeedbackFailure) this.onFeedbackFailure('haptics');
      if (typeof onResult === 'function') onResult(ok);
    };
    const options = { success: () => finish(true), fail: () => finish(false) };
    if (type) options.type = type;
    try {
      if (typeof wx[method] === 'function') wx[method](options);
      else finish(false);
    } catch (_) { finish(false); }
    return result !== false;
  }

  triggerEmergencyVibration(hapticsEnabled = true, onResult = null) {
    if (!hapticsEnabled) return false;
    const now = Date.now();
    if (now - this.lastEmergencyVibrateAt < THRESHOLDS.EMERGENCY_VIBRATE_COOLDOWN_MS) {
      return false;
    }
    this.lastEmergencyVibrateAt = now;
    clearTimeout(this.hapticTimer);
    this.emergencyVibrateUntil = now + 900;
    return this.vibrate('vibrateLong', null, onResult);
  }

  triggerHeadHazardVibration(hapticsEnabled = true, onResult = null) {
    if (!hapticsEnabled) return false;
    const now = Date.now();
    if (now < this.emergencyVibrateUntil) return false;
    if (now - this.lastPulseAt < 900) return false;
    this.lastPulseAt = now;
    clearTimeout(this.hapticTimer);
    if (!this.vibrate('vibrateShort', 'heavy', onResult)) return false;
    this.hapticTimer = setTimeout(() => {
      this.vibrate('vibrateShort', 'heavy');
    }, 170);
    return true;
  }

  triggerStateFeedback(kind, hapticsEnabled = true) {
    if (!hapticsEnabled) return false;
    const type = kind === 'start' ? 'medium' : 'light';
    return this.vibrate('vibrateShort', type);
  }

  triggerDistancePulse(distance, hapticsEnabled = true, onResult = null) {
    if (!hapticsEnabled || !Number.isFinite(distance)) return false;
    const now = Date.now();
    if (now < this.emergencyVibrateUntil) return false;
    const interval = Math.max(700, Math.min(2200, distance * 600));
    if (now - this.lastPulseAt < interval) return false;
    this.lastPulseAt = now;
    const type = distance < 1.5 ? 'heavy' : distance < 2.5 ? 'medium' : 'light';
    return this.vibrate('vibrateShort', type, onResult);
  }

  stop() {
    this.hapticEpoch++;
    clearTimeout(this.hapticTimer);
    this.hapticTimer = null;
    this.stopSpeech();
  }

  stopSpeech() {
    this.cancelOutputRequest();
    this.invalidateOutput();
    this.lastPlayedAt = this.lastAlertPlayedAt = this.lastEmergencyPlayedAt = 0;
    this.lastDedupeKey = this.lastEmergencyKey = '';
    this.retryAfterStallId = null;
    this.cancelUndelivered();
    this.queueToken++;
    this.currentClipId = 0;
    this.queue = [];
    this.currentItem = null;
    this.currentSrc = null;
    this.currentRetryCount = 0;
    this.fallbackPrompt = null;
    this.activeCallback = null;
    this.activeResultSent = false;
    this.activeCompletedKeys = [];
    this.stopAfterCriticalDelivery = false;
    this.clearPending();
    this.disposeContext(this.audioContext);
    this.isPlaying = false;
    this.activePriority = 0;
    this.activeIsSystemCue = false;
  }

  destroy() {
    this.endCameraAudio();
  }
}

module.exports = {
  AlertAudioManager,
  isCriticalPhraseKey
};
