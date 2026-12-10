import { CONTROL_ACTIONS } from '../network/multiplayer.js';

/**
 * Core Application States
 */
export const APP_STATES = {
  MENU: 'MENU',
  CALIBRATING: 'CALIBRATING',
  READY_WAIT: 'READY_WAIT',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  MATCH_OVER: 'MATCH_OVER',
};

/**
 * PsychologicalLoader
 * Uses rapid easeOut acceleration to reach ~86-88% in the first 250ms,
 * cycling through high-tech dynamic status messages to make loading feel blazing fast,
 * and snaps to 100% with a gold accent pulse the instant vision sensors are active.
 */
export class PsychologicalLoader {
  constructor(overlay, barFill, percentText, statusText) {
    this.overlay = overlay;
    this.barFill = barFill;
    this.percentText = percentText;
    this.statusText = statusText;
    this.currentPercent = 0;
    this.animId = null;
    this.startTime = 0;
    this.isDone = false;
  }

  start() {
    this.isDone = false;
    this.startTime = performance.now();
    this.currentPercent = 0;
    if (this.overlay) {
      this.overlay.classList.remove('hidden', 'complete');
    }
    this.render();
    if (this.animId) cancelAnimationFrame(this.animId);
    this.tick();
  }

  tick() {
    if (this.isDone) return;
    const elapsed = performance.now() - this.startTime;

    // Fast psychological acceleration curve:
    // 0 - 250ms: rapid rush to 86%
    // 250ms - 1500ms: steady crawl from 86% to 94%
    // 1500ms+: micro-eases towards 98%
    let p = 0;
    if (elapsed < 250) {
      const t = elapsed / 250;
      p = 86 * (1 - Math.pow(1 - t, 3));
    } else if (elapsed < 1500) {
      const t = (elapsed - 250) / 1250;
      p = 86 + 8 * (1 - Math.pow(1 - t, 2));
    } else {
      const t = Math.min(1, (elapsed - 1500) / 3000);
      p = 94 + 4 * (1 - Math.pow(1 - t, 2));
    }

    this.currentPercent = Math.min(98, Math.max(this.currentPercent, p));
    this.render();

    if (this.statusText) {
      if (this.currentPercent < 35) {
        this.statusText.textContent = 'Booting neural vision engine...';
      } else if (this.currentPercent < 68) {
        this.statusText.textContent = 'Allocating WebAssembly SIMD runtime...';
      } else if (this.currentPercent < 86) {
        this.statusText.textContent = 'Connecting optical sensor feed...';
      } else if (this.currentPercent < 94) {
        this.statusText.textContent = 'Calibrating spatial tracking coordinates...';
      } else {
        this.statusText.textContent = 'Locking 21-point spatial topology...';
      }
    }

    if (typeof requestAnimationFrame !== 'undefined') {
      this.animId = requestAnimationFrame(() => this.tick());
    } else {
      this.animId = setTimeout(() => this.tick(), 16);
    }
  }

  finish(callback = null) {
    if (this.isDone) return;
    this.isDone = true;
    if (this.animId) {
      if (typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.animId);
      } else {
        clearTimeout(this.animId);
      }
    }

    this.currentPercent = 100;
    this.render();
    if (this.statusText) {
      this.statusText.textContent = 'Vision Engine Active · Ready!';
    }
    if (this.overlay) {
      this.overlay.classList.add('complete');
    }

    setTimeout(() => {
      if (this.overlay) {
        this.overlay.classList.add('hidden');
      }
      if (callback) callback();
    }, 280);
  }

  hide() {
    this.isDone = true;
    if (this.animId) {
      if (typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this.animId);
      } else {
        clearTimeout(this.animId);
      }
      this.animId = null;
    }
    if (this.overlay) {
      this.overlay.classList.add('hidden');
    }
  }

  render() {
    const val = Math.round(this.currentPercent);
    if (this.barFill) {
      this.barFill.style.width = `${val}%`;
    }
    if (this.percentText) {
      this.percentText.textContent = `${val}%`;
    }
  }
}

/**
 * StateController orchestrates game lifecycle, UI states,
 * hand tracking calibration gate, in-game HUD, and pause/resume flow.
 */
export class StateController {
  constructor(app) {
    this.app = app;

    // Initial state
    this.state = APP_STATES.MENU;
    this.discipline = 'hockey'; // 'hockey' (Air Hockey) or 'tennis' (Table Tennis)
    this.matchMode = 'solo';    // 'solo' or 'online'
    this.difficulty = 'medium'; // 'easy' (Apprentice), 'medium' (Professional), 'hard' (Apex)

    // Hand tracking calibration gate
    this.calibrationStableDuration = 0;
    this.calibrationTargetDuration = 0.40; // 0.40s continuous deliberate hold of sign or steady hand
    this.isCalibrating = false;
    this.calibrationCallback = null;
    this.lastFrameTime = performance.now();
    this.reticlePos = { x: 240, y: 135 };

    // In-game FPS tracking
    this.fpsCounter = 60;
    this.frameCount = 0;
    this.lastFpsUpdate = performance.now();

    // Arena loading & click-to-start gate state
    this.isArenaLoading = false;
    this.localClickReady = false;
    this.remoteClickReady = false;
    this._arenaLoadAnimId = null;
    this._arenaLoadTimer = null;

    // Cache DOM elements
    this.initDOMElements();

    // Bind event handlers
    this.bindEvents();

    // Apply initial UI representation
    this.syncUI();
  }

  initDOMElements() {
    // Sections
    this.heroSection = document.getElementById('hero-section');
    this.menuSection = document.getElementById('configuration-menu') || document.getElementById('menu-section');
    this.inGameHud = document.getElementById('in-game-hud');

    // Hero elements
    this.heroSensorDot = document.getElementById('hero-sensor-dot');
    this.heroCtaBtn = document.getElementById('hero-cta-btn');

    // Discipline selection cards
    this.cardHockey = document.getElementById('card-discipline-hockey');
    this.cardTennis = document.getElementById('card-discipline-tennis');

    // Match setup toggles & panels
    this.btnModeSolo = document.getElementById('btn-mode-solo');
    this.btnModeOnline = document.getElementById('btn-mode-online');
    this.soloPanel = document.getElementById('solo-setup-panel');
    this.onlinePanel = document.getElementById('online-setup-panel');
    this.diffButtons = document.querySelectorAll('.diff-btn');

    // Online multiplayer controls
    this.btnCreateMatch = document.getElementById('btn-create-match');
    this.inputMatchCode = document.getElementById('input-match-code');
    this.btnJoinMatch = document.getElementById('btn-join-match');
    this.onlineStatusHint = document.getElementById('online-status-hint');

    // Party lobby elements
    this.onlineSplitRow = document.getElementById('online-split-row');
    this.partyLobbyCard = document.getElementById('party-lobby-card');
    this.partyRoomCodeVal = document.getElementById('party-room-code-val');
    this.btnPartyCopyCode = document.getElementById('btn-party-copy-code');
    this.partyStatusPill = document.getElementById('party-status-pill');
    this.partyStatusPillText = document.getElementById('party-status-pill-text');
    this.btnPartyLeave = document.getElementById('btn-party-leave');
    this.partySlotP1 = document.getElementById('party-slot-p1');
    this.partyP1Name = document.getElementById('party-p1-name');
    this.partyP1Role = document.getElementById('party-p1-role');
    this.partyP1Status = document.getElementById('party-p1-status');
    this.partyP1StatusText = document.getElementById('party-p1-status-text');
    this.partySlotP2 = document.getElementById('party-slot-p2');
    this.partyP2Avatar = document.getElementById('party-p2-avatar');
    this.partyP2Name = document.getElementById('party-p2-name');
    this.partyP2Role = document.getElementById('party-p2-role');
    this.partyP2Status = document.getElementById('party-p2-status');
    this.partyP2StatusText = document.getElementById('party-p2-status-text');
    this.partyInfoBanner = document.getElementById('party-info-banner');
    this.btnStartMatchText = document.getElementById('btn-start-match-text');

    // Main action
    this.btnStartMatch = document.getElementById('btn-start-match');

    // In-game HUD
    this.btnGamePause = document.getElementById('btn-game-pause');
    this.hudP1Label = document.getElementById('hud-p1-label');
    this.hudP2Label = document.getElementById('hud-p2-label');
    this.hudScoreDisplay = document.getElementById('hud-score-display');
    this.hudP1Serve = document.getElementById('hud-p1-serve');
    this.hudP2Serve = document.getElementById('hud-p2-serve');
    this.hudTrackingDot = document.getElementById('hud-tracking-dot');
    this.hudTrackingLabel = document.getElementById('hud-tracking-label');
    this.hudFpsCounter = document.getElementById('hud-fps-counter');
    this.servePrompt = document.getElementById('serve-prompt');
    this.actionToast = document.getElementById('action-toast');

    // Calibration modal & camera buttons
    this.calibModal = document.getElementById('calibration-modal');
    this.modalCalibClose = document.getElementById('modal-calib-close');
    this.calibCanvas = document.getElementById('calib-reticle-canvas');
    this.calibStatusText = document.getElementById('calib-status-text');
    this.calibPercent = document.getElementById('calib-progress-percent');
    this.calibStabilityFill = document.getElementById('calib-stability-fill');
    this.btnManualSkip = document.getElementById('btn-manual-calib-skip');
    this.calibDistanceBadge = document.getElementById('calib-distance-badge');
    this.calibDistanceText = document.getElementById('calib-distance-text');
    this.btnStartCamera = document.getElementById('btn-start-camera');
    this.btnCalibToggleCamera = document.getElementById('btn-calib-toggle-camera');
    this.calibCamBtnText = document.getElementById('calib-cam-btn-text');
    this.calibCameraOverlay = document.getElementById('calib-camera-overlay');
    this.calibCameraPrompt = document.getElementById('calib-camera-prompt');

    // Multi-step calibration elements
    this.calibModalSubheading = document.getElementById('calib-modal-subheading');
    this.calibTab1 = document.getElementById('calib-tab-1');
    this.calibTab2 = document.getElementById('calib-tab-2');
    this.calibTab3 = document.getElementById('calib-tab-3');
    this.calibStep1Container = document.getElementById('calib-step-1-container');
    this.calibStep2Container = document.getElementById('calib-step-2-container');
    this.calibStep3Container = document.getElementById('calib-step-3-container');
    this.calibMpSyncBar = document.getElementById('calib-mp-sync-bar');
    this.calibMpLocalChip = document.getElementById('calib-mp-local-chip');
    this.calibMpLocalText = document.getElementById('calib-mp-local-text');
    this.calibMpRemoteChip = document.getElementById('calib-mp-remote-chip');
    this.calibMpRemoteText = document.getElementById('calib-mp-remote-text');
    this.gazeFeedbackText = document.getElementById('gaze-feedback-text');
    this.calibReachCanvas = document.getElementById('calib-reach-canvas');
    this.reachBadgeCenter = document.getElementById('reach-badge-center');
    this.reachBadgeLeft = document.getElementById('reach-badge-left');
    this.reachBadgeRight = document.getElementById('reach-badge-right');
    this.reachBadgeForward = document.getElementById('reach-badge-forward');
    this.reachBadgeBackward = document.getElementById('reach-badge-backward');
    this.valReachCenter = document.getElementById('val-reach-center');
    this.valReachLeft = document.getElementById('val-reach-left');
    this.valReachRight = document.getElementById('val-reach-right');
    this.valReachForward = document.getElementById('val-reach-forward');
    this.valReachBackward = document.getElementById('val-reach-backward');
    this.anchorPhaseBadge = document.getElementById('anchor-phase-badge');
    this.anchorPhaseInstruction = document.getElementById('anchor-phase-instruction');
    this.btnSkipDepth = document.getElementById('btn-skip-depth');
    this.btnCalibBack = document.getElementById('btn-calib-back');
    this.btnCalibNext = document.getElementById('btn-calib-next');

    // Multi-step calibration state
    this.currentCalibStep = 1;
    this.localStepDone = { 1: false, 2: false, 3: false };
    this.remoteStepDone = { 1: false, 2: false, 3: false };
    this.gazeHoldTimer = 0;
    this.gazeTargetDuration = 0.45;
    this.reachExtents = { left: 0, right: 0, forward: 0, backward: 0 };
    this.capturedExtents = { center: false, left: false, right: false, forward: false, backward: false };
    this.anchorPhase = 'center'; // 'center' -> 'right' -> 'left' -> 'depth' -> 'done'
    this.anchorHoldTimer = 0;
    this.anchorHoldTarget = 0.35;

    // Psychological loader overlay elements
    this.calibLoadingOverlay = document.getElementById('calib-loading-overlay');
    this.calibLoadingStatus = document.getElementById('calib-loading-status');
    this.calibLoadingBarFill = document.getElementById('calib-loading-bar-fill');
    this.calibLoadingPercent = document.getElementById('calib-loading-percent');
    this.psychLoader = new PsychologicalLoader(
      this.calibLoadingOverlay,
      this.calibLoadingBarFill,
      this.calibLoadingPercent,
      this.calibLoadingStatus
    );

    // Menu camera button & hero pill
    this.btnMenuCamToggle = document.getElementById('btn-menu-cam-toggle');
    this.menuCamText = document.getElementById('menu-cam-text');
    this.heroSensorPill = document.querySelector('.sensor-pill');

    // Pause modal
    this.pauseModal = document.getElementById('pause-modal');
    this.btnPauseResume = document.getElementById('btn-pause-resume');
    this.btnPauseRecalibrate = document.getElementById('btn-pause-recalibrate');
    this.btnPauseQuit = document.getElementById('btn-pause-quit');

    // Match over modal
    this.matchoverModal = document.getElementById('matchover-modal');
    this.matchoverHeadline = document.getElementById('matchover-headline');
    this.matchoverFinalScore = document.getElementById('matchover-final-score');
    this.btnMatchRestart = document.getElementById('btn-match-restart');
    this.btnMatchQuit = document.getElementById('btn-match-quit');

    // Arena loading & click-to-start overlay
    this.matchReadyOverlay = document.getElementById('match-ready-overlay');
    this.matchReadyBadge = document.getElementById('match-ready-badge');
    this.matchReadyTitle = document.getElementById('match-ready-title');
    this.matchReadySubtitle = document.getElementById('match-ready-subtitle');
    this.matchReadyProgressWrap = document.getElementById('match-ready-progress-wrap');
    this.matchReadyBarFill = document.getElementById('match-ready-bar-fill');
    this.matchReadyPercent = document.getElementById('match-ready-percent');
    this.matchReadyMpBar = document.getElementById('match-ready-mp-bar');
    this.matchReadyLocalChip = document.getElementById('match-ready-local-chip');
    this.matchReadyLocalText = document.getElementById('match-ready-local-text');
    this.matchReadyRemoteChip = document.getElementById('match-ready-remote-chip');
    this.matchReadyRemoteText = document.getElementById('match-ready-remote-text');
    this.matchReadyTapPrompt = document.getElementById('match-ready-tap-prompt');
    this.matchReadyTapText = document.getElementById('match-ready-tap-text');
  }

  bindEvents() {
    // Hero smooth scroll to menu
    if (this.heroCtaBtn && this.menuSection) {
      this.heroCtaBtn.addEventListener('click', () => {
        this.menuSection.scrollIntoView({ behavior: 'smooth' });
      });
    }

    // Discipline cards selection
    if (this.cardHockey) {
      this.cardHockey.addEventListener('click', () => {
        this.setDiscipline('hockey');
      });
    }
    if (this.cardTennis) {
      this.cardTennis.addEventListener('click', () => {
        this.setDiscipline('tennis');
      });
    }

    // Mode toggles
    if (this.btnModeSolo) {
      this.btnModeSolo.addEventListener('click', () => {
        this.setMatchMode('solo');
      });
    }
    if (this.btnModeOnline) {
      this.btnModeOnline.addEventListener('click', () => {
        this.setMatchMode('online');
      });
    }

    // Difficulty buttons
    this.diffButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = btn.getAttribute('data-diff');
        this.setDifficulty(diff);
      });
    });

    // Online match actions
    if (this.btnCreateMatch) {
      this.btnCreateMatch.addEventListener('click', () => {
        const code = this.app.createRoom();
        if (this.onlineStatusHint) {
          this.onlineStatusHint.textContent = `Room ${code} created. Waiting for opponent...`;
        }
      });
    }

    if (this.btnPartyCopyCode) {
      this.btnPartyCopyCode.addEventListener('click', () => {
        const code = this.partyRoomCodeVal ? this.partyRoomCodeVal.textContent : '';
        if (code && code !== '-----') {
          navigator.clipboard.writeText(code).then(() => {
            this.btnPartyCopyCode.textContent = 'Copied';
            setTimeout(() => {
              if (this.btnPartyCopyCode) this.btnPartyCopyCode.textContent = 'Copy';
            }, 1800);
          });
        }
      });
    }

    if (this.btnPartyLeave) {
      this.btnPartyLeave.addEventListener('click', () => {
        if (this.app?.multiplayer) {
          this.app.multiplayer.disconnect();
        }
        this.onPartyLeft();
      });
    }

    if (this.btnJoinMatch && this.inputMatchCode) {
      this.btnJoinMatch.addEventListener('click', () => {
        const code = this.inputMatchCode.value.trim().toUpperCase();
        if (code.length >= 4) {
          this.app.joinAsClient(code);
          if (this.onlineStatusHint) {
            this.onlineStatusHint.textContent = `Connecting to room ${code}...`;
          }
        } else {
          this.showToast('Please enter a valid 5-letter code');
        }
      });
    }

    // Camera activation buttons
    if (this.btnStartCamera) {
      this.btnStartCamera.addEventListener('click', (e) => {
        e.preventDefault();
        this.requestStartCamera();
      });
    }
    if (this.btnCalibToggleCamera) {
      this.btnCalibToggleCamera.addEventListener('click', (e) => {
        e.preventDefault();
        this.requestStartCamera();
      });
    }
    if (this.btnMenuCamToggle) {
      this.btnMenuCamToggle.addEventListener('click', (e) => {
        e.preventDefault();
        this.requestStartCamera();
      });
    }
    if (this.heroSensorPill) {
      this.heroSensorPill.style.cursor = 'pointer';
      this.heroSensorPill.title = 'Click to activate or check camera sensor';
      this.heroSensorPill.addEventListener('click', () => {
        this.requestStartCamera();
      });
    }

    // Start match action triggers Hand Calibration Gate (or launches online match)
    if (this.btnStartMatch) {
      this.btnStartMatch.addEventListener('click', () => {
        if (this.matchMode === 'online') {
          const mp = this.app?.multiplayer;
          if (!mp || !mp.roomId) {
            this.showToast('Please create or join a room first');
            return;
          }
          if (mp.role === 'client') {
            this.showToast('Waiting for room leader to start match...');
            return;
          }
          if (mp.role === 'host') {
            if (!mp.isPartyReady) {
              this.showToast('Waiting for Player 2 to join...');
              return;
            }
            this.app.startOnlineMatchAsHost();
            return;
          }
        }

        // Solo match vs Bot
        this.triggerCalibrationGate(() => {
          this.startMatch();
        });
      });
    }

    // Pause button in HUD
    if (this.btnGamePause) {
      this.btnGamePause.addEventListener('click', () => {
        this.togglePause();
      });
    }

    // Pause modal actions
    if (this.btnPauseResume) {
      this.btnPauseResume.addEventListener('click', () => {
        this.resumeMatch();
      });
    }
    if (this.btnPauseRecalibrate) {
      this.btnPauseRecalibrate.addEventListener('click', () => {
        this.pauseModal.classList.remove('open');
        this.triggerCalibrationGate(() => {
          this.resumeMatch();
          this.showToast('Recalibrated');
        });
      });
    }
    if (this.btnPauseQuit) {
      this.btnPauseQuit.addEventListener('click', () => {
        this.quitToMenu();
      });
    }

    // Match Over modal actions
    if (this.btnMatchRestart) {
      this.btnMatchRestart.addEventListener('click', () => {
        if (this.matchMode === 'online' && this.app?.multiplayer?.role === 'client') {
          this.showToast('Waiting for Host to start rematch...');
          return;
        }
        if (this.matchMode === 'online' && this.app?.restartOnlineRematch) {
          this.app.restartOnlineRematch();
        }
        this.resetMatchReadyState();
        this.matchoverModal.classList.remove('open');
        this.startMatch();
      });
    }
    if (this.btnMatchQuit) {
      this.btnMatchQuit.addEventListener('click', () => {
        this.matchoverModal.classList.remove('open');
        this.quitToMenu();
      });
    }

    // Arena Loading & Click-to-Start overlay interaction
    if (this.matchReadyOverlay) {
      this.matchReadyOverlay.addEventListener('click', () => {
        if (this.state === APP_STATES.READY_WAIT) {
          this.confirmReadyClick();
        }
      });
    }

    // Calibration modal close / skip / wizard navigation
    if (this.modalCalibClose) {
      this.modalCalibClose.addEventListener('click', () => {
        this.closeCalibrationGate(false);
      });
    }
    if (this.btnManualSkip) {
      this.btnManualSkip.addEventListener('click', () => {
        this.closeCalibrationGate(true); // force proceed with mouse controls
      });
    }
    if (this.btnCalibBack) {
      this.btnCalibBack.addEventListener('click', () => {
        if (this.currentCalibStep > 1) {
          this.setCalibrationStep(this.currentCalibStep - 1);
        }
      });
    }
    if (this.btnCalibNext) {
      this.btnCalibNext.addEventListener('click', () => {
        this.advanceCalibrationStep(this.currentCalibStep + 1);
      });
    }
    if (this.btnSkipDepth) {
      this.btnSkipDepth.addEventListener('click', () => {
        if (this.currentCalibStep === 3 && this.capturedExtents.left && this.capturedExtents.right) {
          this.anchorPhase = 'done';
          this.advanceCalibrationStep(4);
        }
      });
    }

    // Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;

      if (e.code === 'Escape') {
        e.preventDefault();
        if (this.state === APP_STATES.PLAYING) {
          this.pauseMatch();
        } else if (this.state === APP_STATES.PAUSED) {
          this.resumeMatch();
        } else if (this.state === APP_STATES.READY_WAIT) {
          this.quitToMenu();
        } else if (this.state === APP_STATES.CALIBRATING) {
          this.closeCalibrationGate(false);
        }
        return;
      }

      if (this.state === APP_STATES.READY_WAIT && (e.code === 'Space' || e.code === 'Enter')) {
        e.preventDefault();
        this.confirmReadyClick();
        return;
      }

      // Key 'R': Instant quick-recalibration without resetting the match score
      if (e.code === 'KeyR') {
        e.preventDefault();
        if (this.state === APP_STATES.PLAYING) {
          this.app.triggerFullCalibration(false);
          this.showToast('Recalibrated');
        }
      }

      // Space: Serve
      if (e.code === 'Space') {
        e.preventDefault();
        if (this.state === APP_STATES.PLAYING) {
          if (this.discipline === 'hockey') {
            this.app.hockeyGame.serve();
          } else {
            this.app.game.serve();
          }
        }
      }
    });
  }

  setDiscipline(discipline) {
    if (discipline !== 'hockey' && discipline !== 'tennis') return;
    this.discipline = discipline;

    // Visual card outline states
    if (this.cardHockey) {
      this.cardHockey.classList.toggle('active', discipline === 'hockey');
      this.cardHockey.classList.toggle('standby', discipline !== 'hockey');
    }
    if (this.cardTennis) {
      this.cardTennis.classList.toggle('active', discipline === 'tennis');
      this.cardTennis.classList.toggle('standby', discipline !== 'tennis');
    }

    // Switch 3D table showcase in background scene
    if (this.app) {
      this.app.setGameMode(discipline);
    }
  }

  setMatchMode(mode) {
    if (mode !== 'solo' && mode !== 'online') return;
    this.matchMode = mode;

    if (this.btnModeSolo) {
      this.btnModeSolo.classList.toggle('active', mode === 'solo');
      this.btnModeSolo.setAttribute('aria-selected', mode === 'solo' ? 'true' : 'false');
    }
    if (this.btnModeOnline) {
      this.btnModeOnline.classList.toggle('active', mode === 'online');
      this.btnModeOnline.setAttribute('aria-selected', mode === 'online' ? 'true' : 'false');
    }

    if (this.soloPanel) this.soloPanel.style.display = mode === 'solo' ? 'block' : 'none';
    if (this.onlinePanel) this.onlinePanel.style.display = mode === 'online' ? 'block' : 'none';

    // Update in-game opponent label
    if (this.hudP2Label) {
      const isClient = this.app?.multiplayer?.role === 'client';
      this.hudP2Label.textContent = mode === 'online' ? (isClient ? 'You (Client)' : 'Player 2') : 'Bot';
    }

    this.updateStartMatchButtonState();
  }

  updateStartMatchButtonState() {
    if (!this.btnStartMatch) return;
    const mp = this.app?.multiplayer;
    const btnText = this.btnStartMatchText || this.btnStartMatch.querySelector('span') || this.btnStartMatch;

    // Remove special classes
    this.btnStartMatch.classList.remove('party-ready', 'client-waiting', 'disabled');

    if (this.matchMode === 'solo') {
      this.btnStartMatch.disabled = false;
      btnText.textContent = 'Start Match';
      return;
    }

    // Online Mode
    if (!mp || !mp.roomId) {
      this.btnStartMatch.disabled = true;
      this.btnStartMatch.classList.add('disabled');
      btnText.textContent = 'Create or Join Room';
      return;
    }

    if (mp.role === 'host') {
      if (mp.isPartyReady) {
        this.btnStartMatch.disabled = false;
        this.btnStartMatch.classList.add('party-ready');
        btnText.textContent = 'Start Match (Player 2 Ready)';
      } else {
        this.btnStartMatch.disabled = true;
        this.btnStartMatch.classList.add('disabled');
        btnText.textContent = 'Waiting for Player 2 to Join...';
      }
    } else if (mp.role === 'client') {
      this.btnStartMatch.disabled = true;
      if (mp.isPartyReady) {
        this.btnStartMatch.classList.add('client-waiting');
        btnText.textContent = 'Waiting for Host to Start...';
      } else {
        this.btnStartMatch.classList.add('disabled');
        btnText.textContent = 'Connecting to Room...';
      }
    }
  }

  updatePartyLobbyUI(roomId, role) {
    if (!this.partyLobbyCard) return;
    const mp = this.app?.multiplayer;

    if (roomId) {
      if (this.onlineSplitRow) this.onlineSplitRow.style.display = 'none';
      this.partyLobbyCard.style.display = 'block';
      if (this.partyRoomCodeVal) this.partyRoomCodeVal.textContent = roomId;

      if (role === 'host') {
        if (this.partySlotP1) this.partySlotP1.className = 'party-slot p1 ready';
        if (this.partyP1Name) this.partyP1Name.textContent = 'Host (You)';
        if (this.partyP1Role) this.partyP1Role.textContent = 'Room Leader';
        if (this.partyP1Status) this.partyP1Status.className = 'party-slot-status ready';
        if (this.partyP1StatusText) this.partyP1StatusText.textContent = 'Ready';

        if (!mp?.isPartyReady) {
          if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2';
          if (this.partyP2Name) this.partyP2Name.textContent = 'Waiting for opponent...';
          if (this.partyP2Role) this.partyP2Role.textContent = 'Guest';
          if (this.partyP2Status) this.partyP2Status.className = 'party-slot-status standby';
          if (this.partyP2StatusText) this.partyP2StatusText.textContent = 'Standby';
          if (this.partyStatusPill) this.partyStatusPill.className = 'party-status-pill waiting';
          if (this.partyStatusPillText) this.partyStatusPillText.textContent = 'Waiting for Player 2...';
          if (this.partyInfoBanner) {
            this.partyInfoBanner.className = 'party-info-banner';
            this.partyInfoBanner.textContent = 'Share this 5-letter code with an opponent to load player.';
          }
        }
      } else if (role === 'client') {
        if (this.partySlotP1) this.partySlotP1.className = 'party-slot p1 ready';
        if (this.partyP1Name) this.partyP1Name.textContent = 'Host';
        if (this.partyP1Role) this.partyP1Role.textContent = 'Room Leader';
        if (this.partyP1Status) this.partyP1Status.className = 'party-slot-status ready';
        if (this.partyP1StatusText) this.partyP1StatusText.textContent = 'Ready';

        if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2';
        if (this.partyP2Name) this.partyP2Name.textContent = 'You (Guest)';
        if (this.partyP2Role) this.partyP2Role.textContent = 'Guest';

        if (!mp?.isPartyReady) {
          if (this.partyP2Status) this.partyP2Status.className = 'party-slot-status standby';
          if (this.partyP2StatusText) this.partyP2StatusText.textContent = 'Connecting...';
          if (this.partyStatusPill) this.partyStatusPill.className = 'party-status-pill waiting';
          if (this.partyStatusPillText) this.partyStatusPillText.textContent = 'Connecting to Room...';
          if (this.partyInfoBanner) {
            this.partyInfoBanner.className = 'party-info-banner';
            this.partyInfoBanner.textContent = 'Connecting to host party lobby...';
          }
        }
      }
    } else {
      if (this.onlineSplitRow) this.onlineSplitRow.style.display = '';
      this.partyLobbyCard.style.display = 'none';
      if (this.partySlotP1) this.partySlotP1.className = 'party-slot p1';
      if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2';
    }

    this.updateStartMatchButtonState();
  }

  onPartyPlayerLoaded(role) {
    if (this.partyStatusPill) {
      this.partyStatusPill.className = 'party-status-pill ready';
    }
    if (this.partyStatusPillText) {
      this.partyStatusPillText.textContent = 'Party Ready (2/2 Players Loaded)';
    }

    if (this.partySlotP1) this.partySlotP1.className = 'party-slot p1 ready';
    if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2 ready';

    if (this.partyP2Status) {
      this.partyP2Status.className = 'party-slot-status ready';
    }
    if (this.partyP2StatusText) {
      this.partyP2StatusText.textContent = 'Player Loaded!';
    }

    if (role === 'host') {
      if (this.partyP2Name) this.partyP2Name.textContent = 'Player 2';
      if (this.partyInfoBanner) {
        this.partyInfoBanner.className = 'party-info-banner ready';
        this.partyInfoBanner.textContent = 'Player loaded! As Room Leader, click Start Match to begin.';
      }
      this.showToast('Player Loaded! Ready to start');
    } else {
      if (this.partyP2Name) this.partyP2Name.textContent = 'You (Guest)';
      if (this.partyInfoBanner) {
        this.partyInfoBanner.className = 'party-info-banner ready';
        this.partyInfoBanner.textContent = 'Player loaded! Waiting for Room Leader to start match...';
      }
      this.showToast('Player Loaded! Waiting for host...');
    }

    this.updateStartMatchButtonState();
  }

  onPartyLeft() {
    if (this.state === APP_STATES.READY_WAIT) {
      this.quitToMenu();
    }
    const mp = this.app?.multiplayer;
    if (mp && mp.role === 'host' && mp.roomId) {
      mp.isPartyReady = false;
      if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2';
      if (this.partyP2Name) this.partyP2Name.textContent = 'Waiting for opponent...';
      if (this.partyP2Status) this.partyP2Status.className = 'party-slot-status standby';
      if (this.partyP2StatusText) this.partyP2StatusText.textContent = 'Standby';
      if (this.partyStatusPill) this.partyStatusPill.className = 'party-status-pill waiting';
      if (this.partyStatusPillText) this.partyStatusPillText.textContent = 'Waiting for Player 2...';
      if (this.partyInfoBanner) {
        this.partyInfoBanner.className = 'party-info-banner';
        this.partyInfoBanner.textContent = 'Opponent left the room. Share code to load a new player.';
      }
      this.showToast('Opponent left the party');
    } else {
      if (this.onlineSplitRow) this.onlineSplitRow.style.display = '';
      if (this.partyLobbyCard) this.partyLobbyCard.style.display = 'none';
      if (this.partySlotP1) this.partySlotP1.className = 'party-slot p1';
      if (this.partySlotP2) this.partySlotP2.className = 'party-slot p2';
      if (this.partyRoomCodeVal) this.partyRoomCodeVal.textContent = '-----';
      if (mp && mp.role === 'client') {
        this.showToast('Disconnected from Room');
      }
    }
    this.updateStartMatchButtonState();
  }

  startMatchAsClient() {
    this.triggerCalibrationGate(() => {
      this.startMatch();
    });
    this.showToast('Match Starting — Calibrating with Host...');
  }

  setDifficulty(difficulty) {
    if (!['easy', 'medium', 'hard'].includes(difficulty)) return;
    this.difficulty = difficulty;

    this.diffButtons.forEach((btn) => {
      const bDiff = btn.getAttribute('data-diff');
      btn.classList.toggle('active', bDiff === difficulty);
    });

    if (this.app) {
      this.app.setBotDifficulty(difficulty);
    }
  }

  syncUI() {
    this.setDiscipline(this.discipline);
    this.setMatchMode(this.matchMode);
    this.setDifficulty(this.difficulty);

    // Initial state visibility
    document.body.classList.remove('playing');
    if (this.heroSection) this.heroSection.style.display = 'flex';
    if (this.menuSection) this.menuSection.style.display = 'block';
    if (this.inGameHud) this.inGameHud.style.display = 'none';
    if (this.pauseModal) this.pauseModal.classList.remove('open');
    if (this.calibModal) this.calibModal.classList.remove('open');
    if (this.matchoverModal) this.matchoverModal.classList.remove('open');

    this.updateStartMatchButtonState();
  }

  setCameraUIStarting(isStarting) {
    const tracker = this.app.tracker;
    const isTracking = Boolean(tracker?.isTracking);
    const hasError = !isTracking && Boolean(tracker?.lastError);

    let promptText = 'Camera stream is offline';
    let btnText = 'Start Camera';

    if (isStarting) {
      promptText = 'Requesting camera access...';
      btnText = 'Starting...';
    } else if (isTracking) {
      promptText = 'Camera connected';
      btnText = 'Camera Active';
    } else if (hasError) {
      promptText = tracker.lastError.message;
      btnText = 'Retry Camera';
    }

    if (this.calibCamBtnText) {
      this.calibCamBtnText.textContent = btnText;
    }
    if (this.calibCameraPrompt) {
      this.calibCameraPrompt.textContent = promptText;
    }
    if (this.btnStartCamera) {
      this.btnStartCamera.disabled = isStarting;
      const span = this.btnStartCamera.querySelector('span');
      if (span) span.textContent = btnText;
    }
    if (this.menuCamText) {
      this.menuCamText.textContent = isStarting ? 'Starting Camera...' : (isTracking ? 'Camera Ready' : (hasError ? 'Retry Camera' : 'Start Camera'));
    }
  }

  updateCameraUI(isActive) {
    const tracker = this.app.tracker;
    const hasError = !isActive && Boolean(tracker?.lastError);
    const promptText = isActive ? 'Camera connected' : (hasError ? tracker.lastError.message : 'Camera stream is offline');
    const btnText = isActive ? 'Camera Active' : (hasError ? 'Retry Camera' : 'Start Camera');

    if (this.calibCameraOverlay) {
      if (isActive) {
        this.calibCameraOverlay.classList.add('hidden');
      } else {
        this.calibCameraOverlay.classList.remove('hidden');
      }
    }
    if (this.calibCameraPrompt) {
      this.calibCameraPrompt.textContent = promptText;
    }
    if (this.btnStartCamera) {
      this.btnStartCamera.disabled = false;
      const span = this.btnStartCamera.querySelector('span');
      if (span) span.textContent = btnText;
    }
    if (this.calibCamBtnText) {
      this.calibCamBtnText.textContent = btnText;
    }
    if (this.btnCalibToggleCamera) {
      this.btnCalibToggleCamera.classList.toggle('active', Boolean(isActive));
    }
    if (this.btnMenuCamToggle) {
      this.btnMenuCamToggle.classList.toggle('active', Boolean(isActive));
    }
    if (this.menuCamText) {
      this.menuCamText.textContent = isActive ? 'Camera Ready' : (hasError ? 'Retry Camera' : 'Start Camera');
    }
    if (this.heroSensorDot) {
      this.heroSensorDot.classList.toggle('active', Boolean(isActive));
    }
  }

  async requestStartCamera() {
    const tracker = this.app.tracker;
    if (!tracker) return false;

    if (tracker.isTracking) {
      if (this.psychLoader) this.psychLoader.hide();
      this.updateCameraUI(true);
      return true;
    }

    if (this.psychLoader) {
      this.psychLoader.start();
    }
    this.setCameraUIStarting(true);
    if (this.calibStatusText) {
      this.calibStatusText.textContent = 'Initializing vision sensors...';
    }

    try {
      const success = await tracker.startWebcamTracking();
      this.setCameraUIStarting(false);
      this.updateCameraUI(success);
      if (success) {
        if (this.psychLoader) {
          this.psychLoader.finish();
        }
        if (this.calibStatusText) {
          this.calibStatusText.textContent = 'Hold hand anywhere in camera view to calibrate';
        }
        if (this.app && this.app.faceTracker && !this.app.faceTracker.isTracking) {
          this.app.faceTracker.startTracking();
        }
        this.showToast('Camera Connected');
      } else {
        if (this.psychLoader) {
          this.psychLoader.hide();
        }
        const errorMsg = tracker.lastError?.message || 'Camera blocked or unavailable.';
        if (this.calibStatusText) {
          this.calibStatusText.textContent = errorMsg;
        }
        this.showToast(errorMsg);
      }
      return success;
    } catch (err) {
      console.warn('Camera request error:', err);
      if (this.psychLoader) {
        this.psychLoader.hide();
      }
      this.setCameraUIStarting(false);
      this.updateCameraUI(false);
      const errorMsg = tracker.lastError?.message || 'Camera blocked or unavailable.';
      if (this.calibStatusText) {
        this.calibStatusText.textContent = errorMsg;
      }
      this.showToast(errorMsg);
      return false;
    }
  }

  /**
   * Hand Tracking & Spatial Calibration Gate:
   * Multi-Step Wizard:
   *  Step 1: Hand Neutral & Gesture Alignment
   *  Step 2: Screen Gaze Center Calibration (Face & Perspective Alignment)
   *  Step 3: Interactive Reach Range Calibration (Dynamic Personal Court Limits)
   */
  triggerCalibrationGate(onComplete) {
    this.calibrationCallback = onComplete;
    this.state = APP_STATES.CALIBRATING;
    this.isCalibrating = true;
    this.calibrationStableDuration = 0;
    this.calibrationTargetDuration = 0.40;
    this.calibrationCompleted = false;
    this.reticlePos = { x: 240, y: 135 };

    this.currentCalibStep = 1;
    this.localStepDone = { 1: false, 2: false, 3: false };
    this.remoteStepDone = { 1: false, 2: false, 3: false };
    this.gazeHoldTimer = 0;
    this.reachExtents = { left: 0, right: 0, forward: 0, backward: 0 };
    this.capturedExtents = { center: false, left: false, right: false, forward: false, backward: false };
    this.anchorPhase = 'center';
    this.anchorHoldTimer = 0;

    if (this.valReachCenter) this.valReachCenter.textContent = 'Hold';
    if (this.valReachLeft) this.valReachLeft.textContent = 'Pending';
    if (this.valReachRight) this.valReachRight.textContent = 'Pending';
    if (this.valReachForward) this.valReachForward.textContent = 'Optional';
    if (this.valReachBackward) this.valReachBackward.textContent = 'Optional';
    if (this.reachBadgeCenter) this.reachBadgeCenter.classList.remove('captured', 'active-target');
    if (this.reachBadgeLeft) this.reachBadgeLeft.classList.remove('captured', 'active-target');
    if (this.reachBadgeRight) this.reachBadgeRight.classList.remove('captured', 'active-target');
    if (this.reachBadgeForward) this.reachBadgeForward.classList.remove('captured', 'active-target');
    if (this.reachBadgeBackward) this.reachBadgeBackward.classList.remove('captured', 'active-target');
    if (this.btnSkipDepth) this.btnSkipDepth.classList.add('hidden');

    const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
    if (this.calibMpSyncBar) {
      if (isOnline) {
        this.calibMpSyncBar.classList.remove('hidden');
        if (this.calibMpLocalText) this.calibMpLocalText.textContent = 'You: Calibrating...';
        if (this.calibMpLocalChip) this.calibMpLocalChip.className = 'mp-sync-chip waiting';
        if (this.calibMpRemoteText) this.calibMpRemoteText.textContent = 'Opponent: Calibrating...';
        if (this.calibMpRemoteChip) this.calibMpRemoteChip.className = 'mp-sync-chip waiting';
      } else {
        this.calibMpSyncBar.classList.add('hidden');
      }
    }

    if (this.calibModal) this.calibModal.classList.add('open');
    this.renderCalibStepUI();

    const tracker = this.app.tracker;
    if (tracker && tracker.isTracking) {
      this.updateCameraUI(true);
      if (this.psychLoader) this.psychLoader.hide();
    } else {
      this.updateCameraUI(false);
      this.requestStartCamera();
    }
  }

  closeCalibrationGate(proceed = false) {
    this.isCalibrating = false;
    if (this.psychLoader) this.psychLoader.hide();
    if (this.calibModal) this.calibModal.classList.remove('open');

    if (proceed && this.calibrationCallback) {
      if (this.app?.triggerFullCalibration) {
        this.app.triggerFullCalibration(false);
      }
      const cb = this.calibrationCallback;
      this.calibrationCallback = null;
      cb();
    } else {
      this.calibrationCallback = null;
      if (this.state === APP_STATES.CALIBRATING) {
        this.state = APP_STATES.MENU;
      }
    }
  }

  renderCalibStepUI() {
    const step = this.currentCalibStep;

    // Subheading
    if (this.calibModalSubheading) {
      if (step === 1) this.calibModalSubheading.textContent = 'Step 1 of 3: Hand Alignment';
      else if (step === 2) this.calibModalSubheading.textContent = 'Step 2 of 3: Screen Gaze Calibration';
      else this.calibModalSubheading.textContent = 'Step 3 of 3: Reach Range Calibration (Demo Mode)';
    }

    // Step Tabs
    if (this.calibTab1) {
      this.calibTab1.className = step === 1 ? 'calib-tab active' : (this.localStepDone[1] ? 'calib-tab done' : 'calib-tab');
    }
    if (this.calibTab2) {
      this.calibTab2.className = step === 2 ? 'calib-tab active' : (this.localStepDone[2] ? 'calib-tab done' : 'calib-tab');
    }
    if (this.calibTab3) {
      this.calibTab3.className = step === 3 ? 'calib-tab active' : (this.localStepDone[3] ? 'calib-tab done' : 'calib-tab');
    }

    // View Containers
    if (this.calibStep1Container) this.calibStep1Container.classList.toggle('hidden', step !== 1);
    if (this.calibStep2Container) this.calibStep2Container.classList.toggle('hidden', step !== 2);
    if (this.calibStep3Container) this.calibStep3Container.classList.toggle('hidden', step !== 3);

    // Back button
    if (this.btnCalibBack) {
      this.btnCalibBack.style.display = step > 1 ? 'inline-flex' : 'none';
    }

    // Status bar & stability fill reset for this step
    if (this.calibStabilityFill) {
      if (this.localStepDone[step]) {
        this.calibStabilityFill.style.width = '100%';
        this.calibStabilityFill.classList.add('locked');
      } else {
        this.calibStabilityFill.style.width = '0%';
        this.calibStabilityFill.classList.remove('locked');
      }
    }
    if (this.calibPercent) {
      this.calibPercent.textContent = this.localStepDone[step] ? '100%' : '0%';
    }

    if (this.calibStatusText) {
      if (step === 1) {
        this.calibStatusText.textContent = this.localStepDone[1]
          ? 'Hand Alignment Locked!'
          : 'Hold hand anywhere in camera view to calibrate...';
      } else if (step === 2) {
        this.calibStatusText.textContent = this.localStepDone[2]
          ? 'Screen Gaze Calibrated & Locked!'
          : 'Look directly at the glowing center target...';
      } else {
        this.calibStatusText.textContent = this.localStepDone[3]
          ? 'Personal Reach Range Calibrated & Locked!'
          : 'Move hand to comfortable Right, Left, Forward, Back...';
      }
    }

    // Update Multiplayer Status Chips
    const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
    if (isOnline) {
      if (this.calibMpLocalText) {
        this.calibMpLocalText.textContent = this.localStepDone[step] ? `You: Step ${step} Ready ✓` : 'You: Calibrating...';
      }
      if (this.calibMpLocalChip) {
        this.calibMpLocalChip.className = this.localStepDone[step] ? 'mp-sync-chip ready' : 'mp-sync-chip waiting';
      }
      if (this.calibMpRemoteText) {
        this.calibMpRemoteText.textContent = this.remoteStepDone[step] ? `Opponent: Step ${step} Ready ✓` : 'Opponent: Calibrating...';
      }
      if (this.calibMpRemoteChip) {
        this.calibMpRemoteChip.className = this.remoteStepDone[step] ? 'mp-sync-chip ready' : 'mp-sync-chip waiting';
      }
    }

    this.updateCalibrationActionButtons();
  }

  updateCalibrationActionButtons() {
    const step = this.currentCalibStep;
    const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
    const isHost = isOnline && this.app.multiplayer.role === 'host';
    const isClient = isOnline && this.app.multiplayer.role === 'client';

    if (!this.btnCalibNext) return;

    if (!isOnline) {
      // Solo mode: can advance as soon as current step is done
      if (this.localStepDone[step]) {
        this.btnCalibNext.style.display = 'inline-flex';
        this.btnCalibNext.disabled = false;
        this.btnCalibNext.textContent = step === 3 ? 'Enter Arena →' : 'Next Step →';
      } else {
        this.btnCalibNext.style.display = 'none';
      }
    } else if (isHost) {
      // Multiplayer Host: can advance when both players are ready
      if (this.localStepDone[step] && this.remoteStepDone[step]) {
        this.btnCalibNext.style.display = 'inline-flex';
        this.btnCalibNext.disabled = false;
        this.btnCalibNext.textContent = step === 3 ? 'Enter Arena (Both Ready) →' : 'Next Step (Both Ready) →';
      } else if (this.localStepDone[step]) {
        this.btnCalibNext.style.display = 'inline-flex';
        this.btnCalibNext.disabled = true;
        this.btnCalibNext.textContent = 'Waiting for Opponent...';
      } else {
        this.btnCalibNext.style.display = 'none';
      }
    } else if (isClient) {
      // Multiplayer Client: host advances both
      this.btnCalibNext.style.display = 'none';
    }
  }

  setCalibrationStep(step) {
    this.currentCalibStep = Math.max(1, Math.min(3, step));
    this.renderCalibStepUI();
  }

  advanceCalibrationStep(nextStep) {
    if (nextStep > 3) {
      const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
      if (isOnline && this.app.multiplayer.role === 'host') {
        this.app.multiplayer.sendControl(CONTROL_ACTIONS.CALIB_STEP_ADVANCE, 4);
      }
      this.closeCalibrationGate(true);
      return;
    }

    this.currentCalibStep = nextStep;
    const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
    if (isOnline && this.app.multiplayer.role === 'host') {
      this.app.multiplayer.sendControl(CONTROL_ACTIONS.CALIB_STEP_ADVANCE, nextStep);
    }
    this.renderCalibStepUI();
  }

  onRemoteCalibrationStepDone(stepNum) {
    this.remoteStepDone[stepNum] = true;
    if (this.calibMpRemoteText) {
      this.calibMpRemoteText.textContent = `Opponent: Step ${stepNum} Ready ✓`;
    }
    if (this.calibMpRemoteChip) {
      this.calibMpRemoteChip.className = 'mp-sync-chip ready';
    }

    if (this.currentCalibStep === stepNum && this.localStepDone[stepNum]) {
      this.updateCalibrationActionButtons();
      const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
      if (isOnline && this.app.multiplayer.role === 'host') {
        // Auto-advance after brief delay
        setTimeout(() => {
          if (this.currentCalibStep === stepNum && this.localStepDone[stepNum] && this.remoteStepDone[stepNum]) {
            this.advanceCalibrationStep(stepNum + 1);
          }
        }, 700);
      }
    }
  }

  onRemoteCalibrationAdvance(nextStep) {
    if (nextStep > 3) {
      this.closeCalibrationGate(true);
    } else {
      this.currentCalibStep = nextStep;
      this.renderCalibStepUI();
    }
  }

  /**
   * Updates calibration progress when modal is active across all 3 wizard steps.
   */
  updateCalibrationProgress(dt) {
    if (!this.isCalibrating || !this.calibModal || !this.calibModal.classList.contains('open')) return;

    const tracker = this.app.tracker;
    const now = performance.now();
    const isHandDetected = tracker && tracker.isTracking && (now - tracker.lastDetectedTime < 400);

    // Complete psychological loader once tracking frames arrive
    if (this.psychLoader && !this.psychLoader.isDone) {
      if (tracker && tracker.isTracking && tracker.hasReceivedFirstFrame) {
        this.psychLoader.finish();
      }
    }

    // Step 1: Hand Alignment
    if (this.currentCalibStep === 1) {
      this.updateHandAlignmentCalibration(dt, tracker, isHandDetected);
      return;
    }

    // Step 2: Screen Gaze Calibration
    if (this.currentCalibStep === 2) {
      this.updateScreenGazeCalibration(dt);
      return;
    }

    // Step 3: Dynamic Reach Range Calibration (Demo)
    if (this.currentCalibStep === 3) {
      this.updateReachCalibration(dt, tracker);
      return;
    }
  }

  updateHandAlignmentCalibration(dt, tracker, isHandDetected) {
    let distanceZone = 'none';
    let distanceLabel = 'Position hand anywhere in camera frame';
    let badgeClass = 'distance-none';

    if (isHandDetected && tracker.latestLandmarks) {
      const depth = tracker.currentDepth || (tracker.lastRawHand ? tracker.lastRawHand.depth : 0.20);
      if (depth < 0.04) {
        distanceZone = 'too_far';
        distanceLabel = 'Too far · Move slightly closer';
        badgeClass = 'distance-warning';
      } else if (depth > 0.44) {
        distanceZone = 'too_close';
        distanceLabel = 'Too close · Step slightly back';
        badgeClass = 'distance-warning';
      } else {
        distanceZone = 'optimal';
        distanceLabel = 'Good distance · Anywhere in view';
        badgeClass = 'distance-optimal';
      }
    }

    if (this.calibDistanceText) this.calibDistanceText.textContent = distanceLabel;
    if (this.calibDistanceBadge) this.calibDistanceBadge.className = `calib-distance-badge ${badgeClass}`;

    const isSpiderman = Boolean(tracker && tracker.isSpidermanActive);
    const isOpenHand = Boolean(tracker && tracker.isOpenHandActive);
    const isSteady = Boolean(tracker && tracker.isHandSteady);
    const isGestureActive = isSpiderman || isOpenHand || isSteady;
    const canCalibrate = isHandDetected && isGestureActive;

    if (canCalibrate) {
      const rate = isSpiderman ? 1.6 : (isOpenHand ? 1.3 : 1.0);
      this.calibrationStableDuration += dt * rate;
      if (this.calibStatusText) {
        if (isSpiderman) this.calibStatusText.textContent = '🤟 Sign detected · Locking...';
        else if (isOpenHand) this.calibStatusText.textContent = '🖐️ Open hand detected · Holding to lock...';
        else this.calibStatusText.textContent = 'Hand detected · Holding steady to calibrate...';
      }
    } else {
      this.calibrationStableDuration = Math.max(0, this.calibrationStableDuration - dt * 2.0);
      if (this.calibStatusText) {
        if (!tracker || !tracker.isTracking) {
          if (tracker && tracker.isStarting) this.calibStatusText.textContent = 'Initializing vision sensors...';
          else if (tracker && tracker.lastError) this.calibStatusText.textContent = tracker.lastError.message;
          else this.calibStatusText.textContent = 'Camera offline. Click Start Camera below.';
        } else if (!isHandDetected) {
          this.calibStatusText.textContent = 'Hold hand anywhere in camera view to calibrate...';
        } else if (distanceZone === 'too_far') {
          this.calibStatusText.textContent = 'Too far from camera — move slightly closer';
        } else if (distanceZone === 'too_close') {
          this.calibStatusText.textContent = 'Too close to camera — step slightly back';
        } else {
          this.calibStatusText.textContent = 'Hold hand steady (open palm 🖐️ or sign 🤟)...';
        }
      }
    }

    const progress = Math.min(1.0, this.calibrationStableDuration / this.calibrationTargetDuration);
    const pct = Math.round(progress * 100);

    if (this.calibPercent) this.calibPercent.textContent = `${pct}%`;
    if (this.calibStabilityFill) this.calibStabilityFill.style.width = `${pct}%`;

    this.renderReticleViewfinder(tracker, isHandDetected, distanceZone, isGestureActive, progress, dt);

    if (progress >= 1.0 && !this.localStepDone[1]) {
      this.localStepDone[1] = true;
      if (this.calibStatusText) this.calibStatusText.textContent = 'Hand Alignment Locked!';
      if (this.calibStabilityFill) this.calibStabilityFill.classList.add('locked');

      if (tracker) {
        tracker.setNeutralCenter();
      }
      if (this.app?.triggerFullCalibration) {
        this.app.triggerFullCalibration(false);
      }

      const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
      if (isOnline) {
        this.app.multiplayer.sendControl(CONTROL_ACTIONS.CALIB_STEP_DONE, 1);
        if (this.calibMpLocalText) this.calibMpLocalText.textContent = 'You: Step 1 Ready ✓';
        if (this.calibMpLocalChip) this.calibMpLocalChip.className = 'mp-sync-chip ready';
        if (this.app.multiplayer.role === 'host' && this.remoteStepDone[1]) {
          setTimeout(() => this.advanceCalibrationStep(2), 600);
        }
      } else {
        setTimeout(() => this.advanceCalibrationStep(2), 600);
      }
      this.updateCalibrationActionButtons();
    }
  }

  updateScreenGazeCalibration(dt) {
    const faceTracker = this.app.faceTracker;
    const isFaceReady = Boolean(faceTracker && faceTracker.isEnabled && faceTracker.isTracking && faceTracker.faceDetected);

    this.gazeHoldTimer += dt;
    const progress = Math.min(1.0, this.gazeHoldTimer / this.gazeTargetDuration);
    const pct = Math.round(progress * 100);

    if (this.calibPercent) this.calibPercent.textContent = `${pct}%`;
    if (this.calibStabilityFill) this.calibStabilityFill.style.width = `${pct}%`;

    if (this.calibStatusText) {
      if (isFaceReady) {
        this.calibStatusText.textContent = `Aligning screen gaze... (${pct}%)`;
      } else {
        this.calibStatusText.textContent = `Calibrating screen center... (${pct}%)`;
      }
    }

    if (progress >= 1.0 && !this.localStepDone[2]) {
      this.localStepDone[2] = true;
      if (faceTracker) {
        faceTracker.calibrateGazeCenter();
      }
      if (this.calibStatusText) {
        this.calibStatusText.textContent = 'Screen Gaze Calibrated & Locked!';
      }
      if (this.calibStabilityFill) {
        this.calibStabilityFill.classList.add('locked');
      }

      const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
      if (isOnline) {
        this.app.multiplayer.sendControl(CONTROL_ACTIONS.CALIB_STEP_DONE, 2);
        if (this.calibMpLocalText) this.calibMpLocalText.textContent = 'You: Step 2 Ready ✓';
        if (this.calibMpLocalChip) this.calibMpLocalChip.className = 'mp-sync-chip ready';
        if (this.app.multiplayer.role === 'host' && this.remoteStepDone[2]) {
          setTimeout(() => this.advanceCalibrationStep(3), 600);
        }
      } else {
        setTimeout(() => this.advanceCalibrationStep(3), 600);
      }
      this.updateCalibrationActionButtons();
    }
  }

  updateReachCalibration(dt, tracker) {
    let diffX = 0;
    let diffForward = 0;
    const isHandLive = Boolean(tracker && tracker.isTracking && tracker.lastRawHand && (performance.now() - tracker.lastDetectedTime < 400));

    if (isHandLive && tracker.neutralHand) {
      const userX = tracker.lastRawHand.x;
      const neutralX = tracker.neutralHand.x;
      diffX = userX - neutralX;

      const userDepth = tracker.currentDepth || tracker.lastRawHand.depth || 0.20;
      const neutralDepth = tracker.neutralHand.depth;
      const deltaDepth = (userDepth - neutralDepth) / Math.max(0.04, neutralDepth);
      const deltaY = tracker.lastRawHand.y - tracker.neutralHand.y;
      diffForward = deltaDepth * 0.55 + deltaY * 0.20;
    } else if (tracker && tracker.mouseTarget) {
      diffX = -tracker.mouseTarget.x / 1.5;
      diffForward = (tracker.mouseTarget.z + 0.88) / 1.5;
    }

    const isSteady = !isHandLive || (tracker.handVelocity < 0.45);
    const holdTarget = this.anchorHoldTarget || 0.35;

    // Update active-target badge highlights
    const setBadgeActive = (el, active) => {
      if (el) el.classList.toggle('active-target', active);
    };
    setBadgeActive(this.reachBadgeCenter, this.anchorPhase === 'center');
    setBadgeActive(this.reachBadgeRight, this.anchorPhase === 'right');
    setBadgeActive(this.reachBadgeLeft, this.anchorPhase === 'left');
    setBadgeActive(this.reachBadgeForward, this.anchorPhase === 'depth' && !this.capturedExtents.forward);
    setBadgeActive(this.reachBadgeBackward, this.anchorPhase === 'depth' && !this.capturedExtents.backward);

    let holdProgress = 0;

    if (this.anchorPhase === 'center') {
      if (this.anchorPhaseBadge) this.anchorPhaseBadge.textContent = '1/4 · Center';
      if (this.anchorPhaseInstruction) {
        this.anchorPhaseInstruction.textContent = 'Hold hand steady at your comfortable Center Point';
      }
      if ((isHandLive && isSteady) || (!isHandLive && tracker?.mouseTarget)) {
        this.anchorHoldTimer += dt;
      } else {
        this.anchorHoldTimer = Math.max(0, this.anchorHoldTimer - dt * 1.5);
      }
      holdProgress = Math.min(1.0, this.anchorHoldTimer / holdTarget);
      if (holdProgress >= 1.0) {
        if (tracker && isHandLive && tracker.lastRawHand) {
          tracker.setNeutralCenter(tracker.lastRawHand);
        }
        this.capturedExtents.center = true;
        if (this.valReachCenter) this.valReachCenter.textContent = 'Locked ✓';
        if (this.reachBadgeCenter) this.reachBadgeCenter.classList.add('captured');
        this.anchorPhase = 'right';
        this.anchorHoldTimer = 0;
        holdProgress = 0;
      }
    } else if (this.anchorPhase === 'right') {
      if (this.anchorPhaseBadge) this.anchorPhaseBadge.textContent = '2/4 · Most Right';
      if (this.anchorPhaseInstruction) {
        this.anchorPhaseInstruction.textContent = 'Move to your most RIGHT comfortable position & hold';
      }
      if (diffX > 0.045 && isSteady) {
        this.reachExtents.right = Math.max(this.reachExtents.right, diffX);
        this.anchorHoldTimer += dt;
      } else if (diffX > 0.045) {
        this.reachExtents.right = Math.max(this.reachExtents.right, diffX);
        this.anchorHoldTimer += dt * 0.4;
      } else {
        this.anchorHoldTimer = Math.max(0, this.anchorHoldTimer - dt * 1.5);
      }
      holdProgress = Math.min(1.0, this.anchorHoldTimer / holdTarget);
      if (holdProgress >= 1.0) {
        this.reachExtents.right = Math.max(0.05, this.reachExtents.right || diffX);
        this.capturedExtents.right = true;
        if (this.valReachRight) this.valReachRight.textContent = `+${Math.round(this.reachExtents.right * 100)}cm ✓`;
        if (this.reachBadgeRight) this.reachBadgeRight.classList.add('captured');
        this.anchorPhase = 'left';
        this.anchorHoldTimer = 0;
        holdProgress = 0;
      }
    } else if (this.anchorPhase === 'left') {
      if (this.anchorPhaseBadge) this.anchorPhaseBadge.textContent = '3/4 · Most Left';
      if (this.anchorPhaseInstruction) {
        this.anchorPhaseInstruction.textContent = 'Move to your most LEFT comfortable position & hold';
      }
      if (diffX < -0.045 && isSteady) {
        this.reachExtents.left = Math.min(this.reachExtents.left, diffX);
        this.anchorHoldTimer += dt;
      } else if (diffX < -0.045) {
        this.reachExtents.left = Math.min(this.reachExtents.left, diffX);
        this.anchorHoldTimer += dt * 0.4;
      } else {
        this.anchorHoldTimer = Math.max(0, this.anchorHoldTimer - dt * 1.5);
      }
      holdProgress = Math.min(1.0, this.anchorHoldTimer / holdTarget);
      if (holdProgress >= 1.0) {
        this.reachExtents.left = Math.min(-0.05, this.reachExtents.left || diffX);
        this.capturedExtents.left = true;
        if (this.valReachLeft) this.valReachLeft.textContent = `${Math.round(this.reachExtents.left * 100)}cm ✓`;
        if (this.reachBadgeLeft) this.reachBadgeLeft.classList.add('captured');
        this.anchorPhase = 'depth';
        this.anchorHoldTimer = 0;
        holdProgress = 0;

        // Apply calibrated Left/Right anchor points immediately
        if (tracker) {
          tracker.setCustomReachLimits({
            left: this.reachExtents.left,
            right: this.reachExtents.right,
            forward: this.reachExtents.forward || 0.14,
            backward: this.reachExtents.backward || -0.10,
          });
        }
        if (!this.localStepDone[3]) {
          this.localStepDone[3] = true;
          if (this.calibStabilityFill) this.calibStabilityFill.classList.add('locked');
          const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
          if (isOnline) {
            this.app.multiplayer.sendControl(CONTROL_ACTIONS.CALIB_STEP_DONE, 3);
            if (this.calibMpLocalText) this.calibMpLocalText.textContent = 'You: All Steps Ready ✓';
            if (this.calibMpLocalChip) this.calibMpLocalChip.className = 'mp-sync-chip ready';
          }
          this.updateCalibrationActionButtons();
        }
        if (this.btnSkipDepth) this.btnSkipDepth.classList.remove('hidden');
      }
    } else if (this.anchorPhase === 'depth') {
      if (this.anchorPhaseBadge) this.anchorPhaseBadge.textContent = '4/4 · Front & Back';
      if (this.anchorPhaseInstruction) {
        this.anchorPhaseInstruction.textContent = 'Optional: Push Forward & Pull Back, or click Enter Arena';
      }
      let updatedDepth = false;
      if (diffForward > 0.04) {
        this.reachExtents.forward = Math.max(this.reachExtents.forward, diffForward);
        this.capturedExtents.forward = true;
        if (this.valReachForward) this.valReachForward.textContent = `+${Math.round(this.reachExtents.forward * 100)}cm ✓`;
        if (this.reachBadgeForward) this.reachBadgeForward.classList.add('captured');
        updatedDepth = true;
      }
      if (diffForward < -0.03) {
        this.reachExtents.backward = Math.min(this.reachExtents.backward, diffForward);
        this.capturedExtents.backward = true;
        if (this.valReachBackward) this.valReachBackward.textContent = `${Math.round(this.reachExtents.backward * 100)}cm ✓`;
        if (this.reachBadgeBackward) this.reachBadgeBackward.classList.add('captured');
        updatedDepth = true;
      }
      if (updatedDepth && tracker) {
        tracker.setCustomReachLimits({
          left: this.reachExtents.left || -0.16,
          right: this.reachExtents.right || 0.16,
          forward: this.reachExtents.forward || 0.14,
          backward: this.reachExtents.backward || -0.10,
        });
      }
      if (this.capturedExtents.forward && this.capturedExtents.backward) {
        this.anchorPhase = 'done';
        const isOnline = this.matchMode === 'online' && this.app?.multiplayer?.isConnected;
        if (!isOnline || (this.app.multiplayer.role === 'host' && this.remoteStepDone[3])) {
          setTimeout(() => {
            if (this.isCalibrating && this.currentCalibStep === 3) {
              this.advanceCalibrationStep(4);
            }
          }, 600);
        }
      }
    }

    // Render 2D Anchor Arena
    this.renderReachDemoCanvas(diffX, diffForward, holdProgress);

    let anchorScore = 0;
    if (this.capturedExtents.center) anchorScore += 1;
    if (this.capturedExtents.right) anchorScore += 1;
    if (this.capturedExtents.left) anchorScore += 1;
    if (this.capturedExtents.forward) anchorScore += 0.5;
    if (this.capturedExtents.backward) anchorScore += 0.5;

    const progress = Math.min(1.0, anchorScore / 3.0);
    const pct = Math.round(progress * 100);

    if (this.calibPercent) this.calibPercent.textContent = `${pct}%`;
    if (this.calibStabilityFill) this.calibStabilityFill.style.width = `${pct}%`;

    if (this.calibStatusText) {
      if (this.anchorPhase === 'center') {
        this.calibStatusText.textContent = `Step 1/4: Hold steady at Center Point (${Math.round(holdProgress * 100)}%)`;
      } else if (this.anchorPhase === 'right') {
        this.calibStatusText.textContent = `Step 2/4: Hold at your Most Right comfortable point (${Math.round(holdProgress * 100)}%)`;
      } else if (this.anchorPhase === 'left') {
        this.calibStatusText.textContent = `Step 3/4: Hold at your Most Left comfortable point (${Math.round(holdProgress * 100)}%)`;
      } else {
        this.calibStatusText.textContent = 'Left & Right Anchors Locked! Push Front/Back or Enter Arena →';
      }
    }
  }

  renderReachDemoCanvas(diffX, diffForward, holdProgress = 0) {
    if (!this.calibReachCanvas) return;
    const ctx = this.calibReachCanvas.getContext('2d');
    if (!ctx) return;
    const w = this.calibReachCanvas.width;
    const h = this.calibReachCanvas.height;

    ctx.clearRect(0, 0, w, h);

    // Background
    ctx.fillStyle = '#0d0c0a';
    ctx.fillRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;

    // Grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 40; x < w; x += 40) {
      ctx.moveTo(x, 0); ctx.lineTo(x, h);
    }
    for (let y = 30; y < h; y += 30) {
      ctx.moveTo(0, y); ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Center Crosshairs
    ctx.strokeStyle = 'rgba(212, 160, 60, 0.25)';
    ctx.beginPath();
    ctx.moveTo(cx, 15); ctx.lineTo(cx, h - 15);
    ctx.moveTo(20, cy); ctx.lineTo(w - 20, cy);
    ctx.stroke();

    // Dynamic Reach Bounding Envelope
    const minL = Math.min(-0.06, this.reachExtents.left || -0.06);
    const maxR = Math.max(0.06, this.reachExtents.right || 0.06);
    const maxF = Math.max(0.05, this.reachExtents.forward || 0.05);
    const minB = Math.min(-0.04, this.reachExtents.backward || -0.04);

    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const scalePix = 420;
    const envLeft = clamp(cx + minL * scalePix, 28, cx - 24);
    const envRight = clamp(cx + maxR * scalePix, cx + 24, w - 28);
    const envTop = clamp(cy - maxF * scalePix, 22, cy - 18);
    const envBottom = clamp(cy - minB * scalePix, cy + 18, h - 22);

    // Fill envelope
    ctx.fillStyle = 'rgba(212, 160, 60, 0.07)';
    ctx.fillRect(envLeft, envTop, envRight - envLeft, envBottom - envTop);
    ctx.strokeStyle = 'rgba(212, 160, 60, 0.45)';
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(envLeft, envTop, envRight - envLeft, envBottom - envTop);
    ctx.setLineDash([]);

    // Draw Anchor Point Targets (Center, Right, Left)
    const drawAnchorNode = (ax, ay, captured, isTarget, label) => {
      ctx.save();
      if (isTarget) {
        ctx.strokeStyle = '#e8b84e';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ax, ay, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = captured ? '#50cd6e' : (isTarget ? '#e8b84e' : 'rgba(255,255,255,0.22)');
      ctx.beginPath();
      ctx.arc(ax, ay, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = 'bold 9.5px system-ui, sans-serif';
      ctx.fillStyle = captured ? '#50cd6e' : (isTarget ? '#f3d27a' : 'rgba(255,255,255,0.45)');
      ctx.textAlign = 'center';
      ctx.fillText(label, ax, ay + 24);
      ctx.restore();
    };

    const rightTargetX = this.capturedExtents.right ? envRight : Math.min(w - 50, cx + 95);
    const leftTargetX = this.capturedExtents.left ? envLeft : Math.max(50, cx - 95);
    drawAnchorNode(cx, cy, this.capturedExtents.center, this.anchorPhase === 'center', 'CENTER');
    drawAnchorNode(rightTargetX, cy, this.capturedExtents.right, this.anchorPhase === 'right', 'RIGHT ANCHOR');
    drawAnchorNode(leftTargetX, cy, this.capturedExtents.left, this.anchorPhase === 'left', 'LEFT ANCHOR');

    // Live hand / paddle cursor
    const cursorX = clamp(cx + diffX * scalePix, 15, w - 15);
    const cursorY = clamp(cy - diffForward * scalePix, 15, h - 15);

    // Glow halo
    const grad = ctx.createRadialGradient(cursorX, cursorY, 2, cursorX, cursorY, 22);
    grad.addColorStop(0, 'rgba(232, 184, 78, 0.9)');
    grad.addColorStop(0.4, 'rgba(212, 160, 60, 0.4)');
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cursorX, cursorY, 22, 0, Math.PI * 2);
    ctx.fill();

    // Hold-to-lock circular progress ring around cursor
    if (holdProgress > 0) {
      ctx.strokeStyle = '#50cd6e';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(cursorX, cursorY, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * holdProgress);
      ctx.stroke();
    }

    // Solid core cursor
    ctx.fillStyle = '#e8b84e';
    ctx.beginPath();
    ctx.arc(cursorX, cursorY, 6, 0, Math.PI * 2);
    ctx.fill();

    // Direction labels
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255, 248, 230, 0.4)';
    ctx.textAlign = 'center';
    ctx.fillText('⬆️ FORWARD', cx, 16);
    ctx.fillText('⬇️ BACKWARD', cx, h - 8);
    ctx.textAlign = 'left';
    ctx.fillText('⬅️ LEFT', 8, cy - 4);
    ctx.textAlign = 'right';
    ctx.fillText('RIGHT ➡️', w - 8, cy - 4);
  }

  renderReticleViewfinder(tracker, isHandDetected, distanceZone = 'none', isGestureActive = false, progress = 0, dt = 0.016) {
    if (!this.calibCanvas) return;
    const ctx = this.calibCanvas.getContext('2d');
    const w = this.calibCanvas.width;
    const h = this.calibCanvas.height;

    ctx.clearRect(0, 0, w, h);

    // 1. Draw webcam feed if active (mirrored for natural reflection)
    let videoDrawn = false;
    if (tracker && tracker.videoElement && tracker.videoElement.readyState >= 2 && tracker.videoElement.videoWidth > 0) {
      try {
        ctx.save();
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(tracker.videoElement, 0, 0, w, h);
        ctx.restore();
        videoDrawn = true;
      } catch (e) {
        videoDrawn = false;
      }
    }

    if (this.calibCameraOverlay) {
      if (videoDrawn) {
        this.calibCameraOverlay.classList.add('hidden');
      } else if (!tracker || !tracker.isTracking) {
        this.calibCameraOverlay.classList.remove('hidden');
      }
    }

    if (!videoDrawn) {
      // Subtle ambient viewfinder backdrop
      ctx.fillStyle = '#0e0d0b';
      ctx.fillRect(0, 0, w, h);
    }

    // 2. Subtle dark luxury glass tint overlay
    ctx.fillStyle = 'rgba(10, 9, 7, 0.38)';
    ctx.fillRect(0, 0, w, h);

    // 3. Dynamic Vector Alignment Reticle (Follows hand anywhere in frame — center not required)
    if (!this.reticlePos) {
      this.reticlePos = { x: w / 2, y: h / 2 };
    }

    if (isHandDetected && tracker.latestLandmarks && tracker.latestLandmarks.length >= 21) {
      const wrist = tracker.latestLandmarks[0];
      const middleKnuckle = tracker.latestLandmarks[9];
      const palmX = middleKnuckle.x * 0.75 + wrist.x * 0.25;
      const palmY = middleKnuckle.y * 0.75 + wrist.y * 0.25;
      const targetX = (1.0 - palmX) * w;
      const targetY = palmY * h;
      this.reticlePos.x += (targetX - this.reticlePos.x) * Math.min(1.0, 18.0 * dt);
      this.reticlePos.y += (targetY - this.reticlePos.y) * Math.min(1.0, 18.0 * dt);
    } else {
      this.reticlePos.x += (w / 2 - this.reticlePos.x) * Math.min(1.0, 8.0 * dt);
      this.reticlePos.y += (h / 2 - this.reticlePos.y) * Math.min(1.0, 8.0 * dt);
    }

    const rx = this.reticlePos.x;
    const ry = this.reticlePos.y;
    const reticleRadius = isHandDetected ? 42 : 48;
    const isLockedOrLocking = isGestureActive;

    ctx.strokeStyle = isLockedOrLocking ? '#e8b84e' : (isHandDetected ? 'rgba(212, 160, 60, 0.75)' : 'rgba(212, 160, 60, 0.35)');
    ctx.lineWidth = 1.5;

    if (isHandDetected) {
      // Dynamic crosshair ticks centered on the hand
      ctx.beginPath();
      ctx.moveTo(rx - 55, ry);
      ctx.lineTo(rx - 22, ry);
      ctx.moveTo(rx + 22, ry);
      ctx.lineTo(rx + 55, ry);
      ctx.moveTo(rx, ry - 55);
      ctx.lineTo(rx, ry - 22);
      ctx.moveTo(rx, ry + 22);
      ctx.lineTo(rx, ry + 55);
      ctx.stroke();

      // Hand targeting ring
      ctx.beginPath();
      ctx.arc(rx, ry, reticleRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Hand center dot
      ctx.fillStyle = isLockedOrLocking ? '#e8b84e' : 'rgba(212, 160, 60, 0.8)';
      ctx.beginPath();
      ctx.arc(rx, ry, 3.5, 0, Math.PI * 2);
      ctx.fill();

      // Circular Lock Progress Arc centered directly on user's hand
      if (progress > 0) {
        ctx.save();
        ctx.strokeStyle = '#e8b84e';
        ctx.lineWidth = 4;
        ctx.shadowColor = 'rgba(232, 184, 78, 0.85)';
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(rx, ry, reticleRadius + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
        ctx.stroke();
        ctx.restore();
      }

      // Dynamic corner brackets framing user's hand
      const bSize = 14;
      const bOffset = reticleRadius + 8;
      ctx.lineWidth = 2.0;

      // Top-left
      ctx.beginPath();
      ctx.moveTo(rx - bOffset, ry - bOffset + bSize);
      ctx.lineTo(rx - bOffset, ry - bOffset);
      ctx.lineTo(rx - bOffset + bSize, ry - bOffset);
      ctx.stroke();

      // Top-right
      ctx.beginPath();
      ctx.moveTo(rx + bOffset - bSize, ry - bOffset);
      ctx.lineTo(rx + bOffset, ry - bOffset);
      ctx.lineTo(rx + bOffset, ry - bOffset + bSize);
      ctx.stroke();

      // Bottom-left
      ctx.beginPath();
      ctx.moveTo(rx - bOffset, ry + bOffset - bSize);
      ctx.lineTo(rx - bOffset, ry + bOffset);
      ctx.lineTo(rx - bOffset + bSize, ry + bOffset);
      ctx.stroke();

      // Bottom-right
      ctx.beginPath();
      ctx.moveTo(rx + bOffset - bSize, ry + bOffset);
      ctx.lineTo(rx + bOffset, ry + bOffset);
      ctx.lineTo(rx + bOffset, ry + bOffset - bSize);
      ctx.stroke();
    } else {
      // Wide ambient frame guide indicating the entire camera area is active
      const bSize = 24;
      const margin = 24;
      ctx.lineWidth = 1.5;

      // Top-left
      ctx.beginPath();
      ctx.moveTo(margin, margin + bSize);
      ctx.lineTo(margin, margin);
      ctx.lineTo(margin + bSize, margin);
      ctx.stroke();

      // Top-right
      ctx.beginPath();
      ctx.moveTo(w - margin - bSize, margin);
      ctx.lineTo(w - margin, margin);
      ctx.lineTo(w - margin, margin + bSize);
      ctx.stroke();

      // Bottom-left
      ctx.beginPath();
      ctx.moveTo(margin, h - margin - bSize);
      ctx.lineTo(margin, h - margin);
      ctx.lineTo(margin + bSize, h - margin);
      ctx.stroke();

      // Bottom-right
      ctx.beginPath();
      ctx.moveTo(w - margin - bSize, h - margin);
      ctx.lineTo(w - margin, h - margin);
      ctx.lineTo(w - margin, h - margin - bSize);
      ctx.stroke();

      // Subtle center dot & dashed circle
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 36, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Draw Hand Landmarks Overlay if detected
    if (isHandDetected && tracker.latestLandmarks) {
      const landmarks = tracker.latestLandmarks;
      ctx.save();

      // Connections
      const connections = [
        [0, 1], [1, 2], [2, 3], [3, 4],
        [0, 5], [5, 6], [6, 7], [7, 8],
        [0, 9], [9, 10], [10, 11], [11, 12],
        [0, 13], [13, 14], [14, 15], [15, 16],
        [0, 17], [17, 18], [18, 19], [19, 20],
        [5, 9], [9, 13], [13, 17],
      ];

      ctx.strokeStyle = isGestureActive ? '#e8b84e' : 'rgba(212, 160, 60, 0.55)';
      ctx.lineWidth = isGestureActive ? 2.5 : 1.8;

      if (landmarks && landmarks.length >= 21) {
        connections.forEach(([i, j]) => {
          const p1 = landmarks[i];
          const p2 = landmarks[j];
          if (p1 && p2) {
            ctx.beginPath();
            ctx.moveTo((1.0 - p1.x) * w, p1.y * h);
            ctx.lineTo((1.0 - p2.x) * w, p2.y * h);
            ctx.stroke();
          }
        });
      }

      // Landmark Nodes
      landmarks.forEach((lm, idx) => {
        if (!lm) return;
        const lx = (1.0 - lm.x) * w;
        const ly = lm.y * h;
        const isExtendedTip = isGestureActive && (idx === 4 || idx === 8 || idx === 20);

        ctx.fillStyle = isExtendedTip ? '#e8b84e' : 'rgba(212, 160, 60, 0.85)';
        ctx.beginPath();
        ctx.arc(lx, ly, isExtendedTip ? 5.5 : 3.0, 0, Math.PI * 2);
        ctx.fill();

        if (isExtendedTip) {
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      });

      ctx.restore();
    }
  }

  resetMatchReadyState() {
    this.localClickReady = false;
    this.remoteClickReady = false;
    this.isArenaLoading = false;
    if (this._arenaLoadAnimId) {
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this._arenaLoadAnimId);
      else clearTimeout(this._arenaLoadAnimId);
      this._arenaLoadAnimId = null;
    }
    if (this._arenaLoadTimer) {
      clearTimeout(this._arenaLoadTimer);
      this._arenaLoadTimer = null;
    }
  }

  hideMatchReadyOverlay() {
    if (this._arenaLoadAnimId) {
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this._arenaLoadAnimId);
      else clearTimeout(this._arenaLoadAnimId);
      this._arenaLoadAnimId = null;
    }
    if (this._arenaLoadTimer) {
      clearTimeout(this._arenaLoadTimer);
      this._arenaLoadTimer = null;
    }
    this.isArenaLoading = false;
    if (this.matchReadyOverlay) {
      this.matchReadyOverlay.classList.remove('open', 'is-ready');
    }
  }

  updateMatchReadyOverlayUI() {
    const isOnline = this.matchMode === 'online' && Boolean(this.app?.multiplayer?.isConnected);
    const discLabel = this.discipline === 'hockey' ? 'AIR HOCKEY' : 'TABLE TENNIS';

    if (this.matchReadyBadge) {
      this.matchReadyBadge.textContent = isOnline ? `ONLINE 1v1 · ${discLabel}` : `SOLO MATCH · ${discLabel}`;
    }

    if (this.matchReadyMpBar) {
      this.matchReadyMpBar.classList.toggle('hidden', !isOnline);
    }

    if (isOnline) {
      if (this.matchReadyLocalChip) {
        this.matchReadyLocalChip.className = this.localClickReady ? 'mp-sync-chip ready' : 'mp-sync-chip waiting';
      }
      if (this.matchReadyLocalText) {
        this.matchReadyLocalText.textContent = this.localClickReady ? 'You: Ready ✓' : 'You: Click screen to start';
      }
      if (this.matchReadyRemoteChip) {
        this.matchReadyRemoteChip.className = this.remoteClickReady ? 'mp-sync-chip ready' : 'mp-sync-chip waiting';
      }
      if (this.matchReadyRemoteText) {
        this.matchReadyRemoteText.textContent = this.remoteClickReady ? 'Opponent: Ready ✓' : 'Opponent: Waiting...';
      }
    }

    if (this.isArenaLoading) {
      if (this.matchReadyOverlay) this.matchReadyOverlay.classList.remove('is-ready');
      if (this.matchReadyTitle) this.matchReadyTitle.textContent = 'PREPARING ARENA';
      if (this.matchReadySubtitle) {
        this.matchReadySubtitle.textContent = isOnline
          ? 'Loading 3D court & syncing 1v1 peer link...'
          : 'Loading 3D court & physics engine...';
      }
      if (this.matchReadyProgressWrap) this.matchReadyProgressWrap.classList.remove('hidden');
      if (this.matchReadyTapPrompt) this.matchReadyTapPrompt.classList.add('hidden');
      return;
    }

    if (this.matchReadyOverlay) this.matchReadyOverlay.classList.add('is-ready');
    if (this.matchReadyProgressWrap) this.matchReadyProgressWrap.classList.add('hidden');
    if (this.matchReadyTapPrompt) {
      this.matchReadyTapPrompt.classList.remove('hidden');
      this.matchReadyTapPrompt.classList.toggle('waiting', this.localClickReady && isOnline && !this.remoteClickReady);
    }

    if (this.localClickReady && isOnline && !this.remoteClickReady) {
      if (this.matchReadyTitle) this.matchReadyTitle.textContent = 'LOCKED IN';
      if (this.matchReadySubtitle) this.matchReadySubtitle.textContent = 'Waiting for opponent to click their screen...';
      if (this.matchReadyTapText) this.matchReadyTapText.textContent = 'Ready · Waiting for opponent...';
    } else {
      if (this.matchReadyTitle) this.matchReadyTitle.textContent = isOnline ? '1v1 ARENA READY' : 'ARENA READY';
      if (this.matchReadySubtitle) this.matchReadySubtitle.textContent = 'Click anywhere on the screen when you are ready to play.';
      if (this.matchReadyTapText) this.matchReadyTapText.textContent = 'Click anywhere on the screen to start';
    }
  }

  finishArenaLoading() {
    if (this._arenaLoadAnimId) {
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this._arenaLoadAnimId);
      else clearTimeout(this._arenaLoadAnimId);
      this._arenaLoadAnimId = null;
    }
    if (this._arenaLoadTimer) {
      clearTimeout(this._arenaLoadTimer);
      this._arenaLoadTimer = null;
    }
    if (this.matchReadyBarFill) this.matchReadyBarFill.style.width = '100%';
    if (this.matchReadyPercent) this.matchReadyPercent.textContent = '100%';
    this.isArenaLoading = false;
    this.updateMatchReadyOverlayUI();
  }

  confirmReadyClick() {
    if (this.state !== APP_STATES.READY_WAIT || this.isArenaLoading) return;
    if (this.localClickReady) return;

    this.localClickReady = true;
    if (this.app?.tracker && typeof this.app.tracker.resetPositionToStart === 'function' && this.discipline === 'hockey') {
      this.app.tracker.resetPositionToStart();
    }

    const isOnline = this.matchMode === 'online' && Boolean(this.app?.multiplayer?.isConnected);
    if (isOnline) {
      this.app.multiplayer.sendControl(CONTROL_ACTIONS.MATCH_CLICK_READY);
      this.updateMatchReadyOverlayUI();

      if (this.remoteClickReady) {
        if (this.app.multiplayer.role === 'host') {
          this.app.multiplayer.sendControl(CONTROL_ACTIONS.MATCH_BEGIN);
        }
        this.beginMatchPlay();
      }
    } else {
      this.beginMatchPlay();
    }
  }

  onRemoteMatchClickReady() {
    this.remoteClickReady = true;
    if (this.state === APP_STATES.READY_WAIT) {
      this.updateMatchReadyOverlayUI();
      if (!this.isArenaLoading && this.localClickReady) {
        if (this.app?.multiplayer?.role === 'host') {
          this.app.multiplayer.sendControl(CONTROL_ACTIONS.MATCH_BEGIN);
        }
        this.beginMatchPlay();
      }
    }
  }

  onRemoteMatchBegin() {
    this.remoteClickReady = true;
    if (this.state === APP_STATES.READY_WAIT && this.localClickReady && !this.isArenaLoading) {
      this.beginMatchPlay();
    }
  }

  beginMatchPlay() {
    if (this.state !== APP_STATES.READY_WAIT) return;
    this.hideMatchReadyOverlay();
    this.state = APP_STATES.PLAYING;

    if (this.discipline === 'hockey' && this.app?.tracker?.resetPositionToStart) {
      this.app.tracker.resetPositionToStart();
    }
    this.showToast('Match Started');
  }

  startMatch() {
    this.state = APP_STATES.READY_WAIT;
    this.localClickReady = false;
    this.isArenaLoading = true;
    document.body.classList.add('playing');

    // Hide Menu, Modals & Hero sections, Show In-game HUD
    if (this.heroSection) this.heroSection.style.display = 'none';
    if (this.menuSection) this.menuSection.style.display = 'none';
    if (this.pauseModal) this.pauseModal.classList.remove('open');
    if (this.matchoverModal) this.matchoverModal.classList.remove('open');
    if (this.inGameHud) this.inGameHud.style.display = 'flex';

    // Disable idle camera orbit in 3D scene
    if (this.app && this.app.scene) {
      this.app.scene.setOrbit(false);
      this.app.scene.setViewMode(this.app.currentCameraView || 'host');
    }

    // Ensure Face Tracker is active for 3D holographic head tracking in both disciplines
    if (this.app && this.app.faceTracker && this.app.tracker?.isTracking && !this.app.faceTracker.isTracking) {
      this.app.faceTracker.startTracking();
    }

    // Reset scores & rally for active discipline (physics remains paused until player clicks screen)
    if (this.discipline === 'hockey') {
      if (this.app.tracker && typeof this.app.tracker.resetPositionToStart === 'function') {
        this.app.tracker.resetPositionToStart();
      }
      this.app.hockeyGame.restartMatch();
    } else {
      this.app.game.restartMatch();
    }

    // Show Arena Loading -> Click-to-Start Overlay
    if (this.matchReadyBarFill) this.matchReadyBarFill.style.width = '0%';
    if (this.matchReadyPercent) this.matchReadyPercent.textContent = '0%';
    if (this.matchReadyOverlay) {
      this.matchReadyOverlay.classList.add('open');
    }
    this.updateMatchReadyOverlayUI();

    const loadStart = performance.now();
    const loadDurationMs = 850;
    const stepLoad = () => {
      if (this.state !== APP_STATES.READY_WAIT || !this.isArenaLoading) return;
      const elapsed = performance.now() - loadStart;
      const progress = Math.min(1, elapsed / loadDurationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const pct = Math.round(eased * 100);
      if (this.matchReadyBarFill) this.matchReadyBarFill.style.width = `${pct}%`;
      if (this.matchReadyPercent) this.matchReadyPercent.textContent = `${pct}%`;

      if (progress >= 1) {
        this.finishArenaLoading();
      } else if (typeof requestAnimationFrame !== 'undefined') {
        this._arenaLoadAnimId = requestAnimationFrame(stepLoad);
      } else {
        this._arenaLoadTimer = setTimeout(stepLoad, 16);
      }
    };

    if (typeof requestAnimationFrame !== 'undefined') {
      this._arenaLoadAnimId = requestAnimationFrame(stepLoad);
    } else {
      this._arenaLoadTimer = setTimeout(stepLoad, 16);
    }
  }

  togglePause() {
    if (this.state === APP_STATES.PLAYING) {
      this.pauseMatch();
    } else if (this.state === APP_STATES.PAUSED) {
      this.resumeMatch();
    }
  }

  pauseMatch() {
    this.state = APP_STATES.PAUSED;
    if (this.pauseModal) this.pauseModal.classList.add('open');
  }

  resumeMatch() {
    this.state = APP_STATES.PLAYING;
    if (this.pauseModal) this.pauseModal.classList.remove('open');
  }

  quitToMenu() {
    this.resetMatchReadyState();
    this.hideMatchReadyOverlay();
    this.state = APP_STATES.MENU;
    document.body.classList.remove('playing');

    // Hide HUD & Modals, Show Hero & Menu
    if (this.inGameHud) this.inGameHud.style.display = 'none';
    if (this.pauseModal) this.pauseModal.classList.remove('open');
    if (this.matchoverModal) this.matchoverModal.classList.remove('open');
    if (this.heroSection) this.heroSection.style.display = 'flex';
    if (this.menuSection) this.menuSection.style.display = 'block';

    // Resume Idle Orbit in 3D scene
    if (this.app && this.app.scene) {
      this.app.scene.setOrbit(true);
    }

    this.updateStartMatchButtonState();

    window.scrollTo({ top: 0, behavior: 'smooth' });
    this.showToast('Returned to Menu');
  }

  onMatchConcluded(result) {
    this.state = APP_STATES.MATCH_OVER;
    if (this.matchoverModal) {
      if (this.matchoverHeadline) {
        this.matchoverHeadline.textContent = `${result.winner} Victorious`;
      }
      if (this.matchoverFinalScore && result.scores) {
        this.matchoverFinalScore.textContent = `${result.scores[0]} - ${result.scores[1]}`;
      }
      this.matchoverModal.classList.add('open');
    }
  }

  updateHUD(p1Score = 0, p2Score = 0, server = 1) {
    // Scoreboard pill: "Player 1  0 - 0  Bot"
    if (this.hudScoreDisplay) {
      this.hudScoreDisplay.textContent = `${p1Score} - ${p2Score}`;
    }

    if (this.hudP1Serve) {
      this.hudP1Serve.classList.toggle('active', server === 1);
    }
    if (this.hudP2Serve) {
      this.hudP2Serve.classList.toggle('active', server === 2);
    }
  }

  updateTrackingStatus(isTracked) {
    if (this.hudTrackingDot) {
      this.hudTrackingDot.classList.toggle('active', isTracked);
      this.hudTrackingDot.classList.toggle('lost', !isTracked);
    }
    if (this.heroSensorDot) {
      this.heroSensorDot.classList.toggle('active', isTracked);
    }
    if (this.hudTrackingLabel) {
      this.hudTrackingLabel.textContent = isTracked ? 'Tracked' : 'Searching';
    }
  }

  updateFPS() {
    this.frameCount++;
    const now = performance.now();
    if (now - this.lastFpsUpdate >= 500) {
      this.fpsCounter = Math.round((this.frameCount * 1000) / (now - this.lastFpsUpdate));
      this.frameCount = 0;
      this.lastFpsUpdate = now;
      if (this.hudFpsCounter) {
        this.hudFpsCounter.textContent = `${this.fpsCounter}`;
      }
    }
  }

  showToast(text) {
    if (!this.actionToast) return;
    this.actionToast.textContent = text;
    this.actionToast.classList.add('show');
    clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => {
      if (this.actionToast) this.actionToast.classList.remove('show');
    }, 1400);
  }
}
