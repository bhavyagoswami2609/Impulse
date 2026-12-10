import confetti from 'canvas-confetti';
import { TableTennisScene } from './graphics/scene.js';
import { PhysicsWorld } from './physics/physics_world.js';
import { AirHockeyPhysics } from './physics/air_hockey_physics.js';
import { HandTracker } from './tracking/hand_tracker.js';
import { FaceTracker } from './tracking/face_tracker.js';
import { MultiplayerManager, PACKET_TYPES, CONTROL_ACTIONS } from './network/multiplayer.js';
import { TableTennisGame, GAME_STATES } from './game/table_tennis_game.js';
import { AirHockeyGame, AIR_HOCKEY_STATES } from './game/air_hockey_game.js';
import { StateController, APP_STATES } from './ui/state_controller.js';
import { sound } from './audio/sound_effects.js';

class TableTennisApp {
  constructor() {
    this.container = document.getElementById('canvas-container');
    window.app = window.gameApp = window.__tableTennisApp = this;

    // 1. Initialize 3D Graphics Scene
    this.scene = new TableTennisScene(this.container);

    // 2. Initialize Physics Engines
    this.physics = new PhysicsWorld();
    this.hockeyPhysics = new AirHockeyPhysics();

    // Default discipline is Air Hockey (Card 1 active outline)
    this.gameMode = 'hockey';
    this.scene.setGameMode('hockey');

    // 3. Initialize WebRTC Multiplayer (PeerJS with binary packets & raw serialization)
    this.multiplayer = new MultiplayerManager({
      onConnected: this.onPeerConnected.bind(this),
      onDisconnected: this.onPeerDisconnected.bind(this),
      onDataReceived: (packet) => {
        if (packet instanceof Float32Array) {
          const tag = packet[0];
          if (tag === PACKET_TYPES.CONTROL) {
            this.handleControlPacket(packet);
            return;
          }
          if (this.gameMode === 'hockey' || tag === 3.0 || tag === 4.0) {
            this.hockeyGame.handleNetworkData(packet);
          } else {
            this.game.handleNetworkData(packet);
          }
          return;
        }
        if (packet && packet.type && packet.type.startsWith('hockey')) {
          this.hockeyGame.handleNetworkData(packet);
        } else {
          this.game.handleNetworkData(packet);
        }
      },
      onStatusChange: (status, msg) => this.updateMultiplayerStatus(status, msg),
      onPartyReady: (role, peerId, discipline) => {
        if (this.stateController) {
          this.stateController.onPartyPlayerLoaded(role);
        }
      },
      onRemoteStartMatch: (discipline) => {
        if (discipline) {
          this.setGameMode(discipline === 1.0 ? 'tennis' : 'hockey');
        }
        if (this.stateController) {
          this.stateController.startMatchAsClient();
        }
      },
      onPartyLeft: () => {
        if (this.stateController) {
          this.stateController.onPartyLeft();
        }
      },
      onRoomIdUpdated: (newRoomId) => {
        if (this.stateController && this.stateController.partyRoomCodeVal) {
          this.stateController.partyRoomCodeVal.textContent = newRoomId;
        }
      },
    });

    // 4. Initialize MediaPipe Hand Tracker (Decoupled boot pipeline: does NOT auto-boot straight into gameplay)
    this.tracker = new HandTracker({
      gameMode: this.gameMode,
      videoElement: document.getElementById('webcam-video'),
      canvasElement: document.getElementById('webcam-canvas'),
      onStatusChange: this.onTrackingStatusChange.bind(this),
      onCalibrationUpdate: this.onCalibrationUpdate.bind(this),
      onGestureCalibrate: () => {
        this.triggerFullCalibration(true);
      },
    });

    // Preload & warm up MediaPipe vision model in the background immediately
    if (typeof this.tracker.preload === 'function') {
      this.tracker.preload();
    }

    // 4b. Initialize Face Tracker for VR Parallax Perspective
    this.faceTracker = new FaceTracker({
      videoElement: document.getElementById('webcam-video'),
      canvasElement: document.getElementById('webcam-canvas'),
      onStatusChange: () => {},
    });

    // 5. Initialize Table Tennis Game Rules & Logic
    this.game = new TableTennisGame({
      scene: this.scene,
      physics: this.physics,
      multiplayer: this.multiplayer,
      onStateChange: (st) => {
        if (this.gameMode === 'tennis') this.onGameStateChange(st);
      },
      onScoreUpdate: (sc) => {
        if (this.gameMode === 'tennis') this.onScoreUpdate(sc);
      },
      onActionToast: (msg) => {
        if (this.stateController) this.stateController.showToast(msg);
      },
      onMatchOver: this.onMatchOver.bind(this),
    });

    // 6. Initialize Air Hockey Game Rules & Logic
    this.hockeyGame = new AirHockeyGame({
      scene: this.scene,
      physics: this.hockeyPhysics,
      multiplayer: this.multiplayer,
      onStateChange: (st) => {
        if (this.gameMode === 'hockey') this.onGameStateChange(st);
      },
      onScoreUpdate: (sc) => {
        if (this.gameMode === 'hockey') this.onScoreUpdate(sc);
      },
      onActionToast: (msg) => {
        if (this.stateController) this.stateController.showToast(msg);
      },
      onMatchOver: this.onMatchOver.bind(this),
    });

    this.lastTime = performance.now();
    this.currentCameraView = 'host';
    this.botDifficulty = 'medium';

    // 7. Initialize State Controller (Menu, Calibration Gate, HUD, Pause Flow)
    this.stateController = new StateController(this);

    // 8. Background 3D Canvas starts in Idle Camera Orbit around the selected table
    this.scene.setOrbit(true);

    // 9. Check for Room ID in URL parameters
    this.checkUrlParams();

    // 10. Start Animation Loop
    this.animate = this.animate.bind(this);
    requestAnimationFrame(this.animate);
  }

  showActionToast(msg) {
    if (this.stateController) {
      this.stateController.showToast(msg);
    }
  }

  setGameMode(mode) {
    if (mode !== 'tennis' && mode !== 'hockey') return;
    this.gameMode = mode;
    this.scene.setGameMode(mode);

    if (this.tracker) {
      this.tracker.setGameMode(mode);
    }

    if (this.stateController && this.stateController.discipline !== mode) {
      this.stateController.setDiscipline(mode);
    }

    // Sync discipline to client if host in active online room
    if (this.multiplayer && this.multiplayer.isConnected && this.multiplayer.role === 'host') {
      const discCode = mode === 'tennis' ? 1.0 : 2.0;
      this.multiplayer.sendControl(CONTROL_ACTIONS.DISCIPLINE_SYNC, discCode);
    }

    const activeGame = mode === 'hockey' ? this.hockeyGame : this.game;
    this.onScoreUpdate(activeGame.scores);
    this.onGameStateChange(activeGame.state);
  }

  setBotDifficulty(level) {
    if (!['easy', 'medium', 'hard'].includes(level)) return;
    this.botDifficulty = level;

    if (this.game && typeof this.game.setDifficulty === 'function') {
      this.game.setDifficulty(level);
    }
    if (this.hockeyGame && typeof this.hockeyGame.setDifficulty === 'function') {
      this.hockeyGame.setDifficulty(level);
    }
  }

  cycleBotDifficulty() {
    const cycle = { easy: 'medium', medium: 'hard', hard: 'easy' };
    const nextLevel = cycle[this.botDifficulty] || 'medium';
    this.setBotDifficulty(nextLevel);
    if (this.stateController) {
      this.stateController.setDifficulty(nextLevel);
    }
  }

  triggerFullCalibration(isGesture = false) {
    sound.ensureContext();
    if (sound && sound.playCalibrate) {
      sound.playCalibrate();
    }

    // 1. Calibrate Hand Tracker neutral center
    if (this.tracker) {
      this.tracker.setNeutralCenter();
    }

    // 2. Calibrate Face Tracker neutral position
    if (this.faceTracker) {
      this.faceTracker.setNeutralCenter();
    }

    if (this.stateController) {
      this.stateController.showToast(isGesture ? 'Gesture Calibrated' : 'Calibrated');
    }
  }

  onTrackingStatusChange(info) {
    const isTracked = info.status === 'active';
    if (this.stateController) {
      this.stateController.updateTrackingStatus(isTracked);
      this.stateController.updateCameraUI(isTracked);
    }
    if (isTracked) {
      if (this.faceTracker && !this.faceTracker.isTracking) {
        this.faceTracker.startTracking();
      }
    } else {
      if (this.faceTracker && this.faceTracker.isTracking) {
        this.faceTracker.stopTracking();
      }
    }
  }

  onCalibrationUpdate(data) {
    if (data.status === 'calibrated') {
      if (this.faceTracker) {
        this.faceTracker.setNeutralCenter();
      }
      if (sound && sound.playCalibrate) {
        sound.playCalibrate();
      }
      if (this.stateController) {
        this.stateController.showToast('Calibrated');
      }
    }
  }

  onGameStateChange(state) {
    const isHockey = this.gameMode === 'hockey';
    const activeGame = isHockey ? this.hockeyGame : this.game;
    const isServeWait = isHockey
      ? state === AIR_HOCKEY_STATES.SERVE_WAIT
      : state === GAME_STATES.SERVE_WAIT;

    const servePrompt = document.getElementById('serve-prompt');
    if (servePrompt) {
      if (isServeWait) {
        servePrompt.style.display = 'block';
        const serverNum = (activeGame && activeGame.server) ? activeGame.server : 1;
        if (serverNum === 1) {
          servePrompt.textContent = isHockey
            ? 'Your Puck Serve - Strike Puck to Serve'
            : 'Open Hand or Swing Paddle to Serve';
        } else {
          servePrompt.textContent = 'Opponent Serving...';
        }
      } else {
        servePrompt.style.display = 'none';
      }
    }
  }

  onScoreUpdate(scores) {
    const isHockey = this.gameMode === 'hockey';
    const activeGame = isHockey ? this.hockeyGame : this.game;
    const serverNum = (activeGame && activeGame.server) ? activeGame.server : 1;

    if (this.stateController && scores) {
      this.stateController.updateHUD(scores[0], scores[1], serverNum);
    }
  }

  onMatchOver(result) {
    const isPlayerWinner = result.winner === 'PLAYER 1';
    if (isPlayerWinner) {
      sound.playMatchVictory();
      this.triggerVictoryCelebration();
    } else {
      sound.playMatchDefeat();
    }

    if (this.stateController) {
      this.stateController.onMatchConcluded(result);
    }
  }

  triggerVictoryCelebration() {
    confetti({
      particleCount: 120,
      spread: 80,
      origin: { y: 0.6 },
    });
    setTimeout(() => {
      confetti({
        particleCount: 80,
        angle: 60,
        spread: 55,
        origin: { x: 0 },
      });
      confetti({
        particleCount: 80,
        angle: 120,
        spread: 55,
        origin: { x: 1 },
      });
    }, 320);
  }

  createRoom(roomId) {
    const code = this.multiplayer.createRoom(roomId);
    this.tracker.setPlayerRole('host');
    this.scene.setViewMode('host');
    this.currentCameraView = 'host';

    if (this.stateController) {
      this.stateController.setMatchMode('online');
      this.stateController.updatePartyLobbyUI(code, 'host');
      this.stateController.requestStartCamera();
    }
    return code;
  }

  joinAsClient(code) {
    this.multiplayer.joinRoom(code);
    this.tracker.setPlayerRole('client');
    this.scene.setViewMode('client');
    this.currentCameraView = 'client';

    if (this.stateController) {
      this.stateController.setMatchMode('online');
      this.stateController.updatePartyLobbyUI(code, 'client');
      if (this.stateController.hudP1Label) this.stateController.hudP1Label.textContent = 'Host';
      if (this.stateController.hudP2Label) this.stateController.hudP2Label.textContent = 'You (Client)';
      this.stateController.requestStartCamera();
    }
  }

  handleControlPacket(packet) {
    const action = packet[1];
    const param1 = packet[2]; // e.g. discipline code (1.0 = tennis, 2.0 = hockey)

    switch (action) {
      case CONTROL_ACTIONS.PARTY_JOINED: {
        // Host receives that client has joined the party (idempotent reply if retried)
        const wasReady = this.multiplayer.isPartyReady;
        this.multiplayer.isPartyReady = true;
        const discCode = this.gameMode === 'tennis' ? 1.0 : 2.0;
        this.multiplayer.sendControl(CONTROL_ACTIONS.PARTY_ACK, discCode);
        if (!wasReady && this.stateController) {
          this.stateController.onPartyPlayerLoaded('host');
        }
        break;
      }

      case CONTROL_ACTIONS.PARTY_ACK: {
        // Client receives acknowledgment and active discipline from host
        const wasReady = this.multiplayer.isPartyReady;
        this.multiplayer.isPartyReady = true;
        if (param1 === 1.0 && this.gameMode !== 'tennis') {
          this.setGameMode('tennis');
        } else if (param1 === 2.0 && this.gameMode !== 'hockey') {
          this.setGameMode('hockey');
        }
        if (!wasReady && this.stateController) {
          this.stateController.onPartyPlayerLoaded('client');
        }
        break;
      }

      case CONTROL_ACTIONS.DISCIPLINE_SYNC: {
        // Client syncs discipline from host
        const disc = param1 === 1.0 ? 'tennis' : 'hockey';
        if (this.gameMode !== disc) {
          this.setGameMode(disc);
        }
        if (this.stateController) {
          this.stateController.setDiscipline(disc);
          this.stateController.showToast(`Discipline set to ${disc === 'hockey' ? 'Air Hockey' : 'Table Tennis'}`);
        }
        break;
      }

      case CONTROL_ACTIONS.START_MATCH: {
        // Client launches match simultaneously with host (deduped against safety resend burst)
        const now = performance.now();
        if (this._lastRemoteStartAt && now - this._lastRemoteStartAt < 500) {
          break;
        }
        this._lastRemoteStartAt = now;

        const disc = param1 === 1.0 ? 'tennis' : 'hockey';
        if (this.gameMode !== disc) {
          this.setGameMode(disc);
        }
        if (this.stateController) {
          if (typeof this.stateController.resetMatchReadyState === 'function') {
            this.stateController.resetMatchReadyState();
          }
          this.stateController.startMatchAsClient();
        }
        break;
      }

      case CONTROL_ACTIONS.CALIB_STEP_DONE: {
        const stepNum = Math.round(param1) || 1;
        if (this.stateController) {
          this.stateController.onRemoteCalibrationStepDone(stepNum);
        }
        break;
      }

      case CONTROL_ACTIONS.CALIB_STEP_ADVANCE: {
        const nextStep = Math.round(param1) || 2;
        if (this.stateController) {
          this.stateController.onRemoteCalibrationAdvance(nextStep);
        }
        break;
      }

      case CONTROL_ACTIONS.MATCH_CLICK_READY: {
        if (this.stateController && typeof this.stateController.onRemoteMatchClickReady === 'function') {
          this.stateController.onRemoteMatchClickReady();
        }
        break;
      }

      case CONTROL_ACTIONS.MATCH_BEGIN: {
        if (this.stateController && typeof this.stateController.onRemoteMatchBegin === 'function') {
          this.stateController.onRemoteMatchBegin();
        }
        break;
      }

      case CONTROL_ACTIONS.LEAVE_PARTY: {
        if (this.stateController) {
          this.stateController.onPartyLeft();
        }
        break;
      }
    }
  }

  startOnlineMatchAsHost() {
    if (!this.multiplayer.isConnected || !this.multiplayer.isPartyReady) {
      if (this.stateController) {
        this.stateController.showToast('Waiting for Player 2 to join...');
      }
      return;
    }

    if (this.stateController && typeof this.stateController.resetMatchReadyState === 'function') {
      this.stateController.resetMatchReadyState();
    }

    const discCode = this.gameMode === 'tennis' ? 1.0 : 2.0;

    // Send START_MATCH control signal burst to client for zero drop rate
    this.multiplayer.sendControl(CONTROL_ACTIONS.START_MATCH, discCode);
    setTimeout(() => {
      if (this.multiplayer.isConnected) {
        this.multiplayer.sendControl(CONTROL_ACTIONS.START_MATCH, discCode);
      }
    }, 45);

    // Launch match on host
    if (this.stateController) {
      this.stateController.triggerCalibrationGate(() => {
        this.stateController.startMatch();
      });
    }
  }

  restartOnlineRematch() {
    if (!this.multiplayer?.isConnected) return false;
    if (this.multiplayer.role === 'host') {
      if (this.stateController && typeof this.stateController.resetMatchReadyState === 'function') {
        this.stateController.resetMatchReadyState();
      }
      const discCode = this.gameMode === 'tennis' ? 1.0 : 2.0;
      this.multiplayer.sendControl(CONTROL_ACTIONS.START_MATCH, discCode);
      setTimeout(() => {
        if (this.multiplayer.isConnected) {
          this.multiplayer.sendControl(CONTROL_ACTIONS.START_MATCH, discCode);
        }
      }, 45);
      return true;
    }
    return false;
  }

  checkUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get('room');
    const roleParam = params.get('role');

    if (roomParam && roleParam === 'client') {
      setTimeout(() => {
        this.joinAsClient(roomParam);
        if (this.stateController) {
          this.stateController.showToast(`Joining Room ${roomParam}`);
        }
      }, 500);
    }
  }

  onPeerConnected(role) {
    if (this.stateController) {
      this.stateController.showToast(role === 'host' ? 'Opponent Connected' : 'Connected to Host');
      if (role === 'host') {
        if (this.stateController.hudP2Label) this.stateController.hudP2Label.textContent = 'Player 2';
      } else {
        if (this.stateController.hudP1Label) this.stateController.hudP1Label.textContent = 'Host';
        if (this.stateController.hudP2Label) this.stateController.hudP2Label.textContent = 'You (Client)';
      }
    }
    sound.playScore(true);
  }

  onPeerDisconnected() {
    if (this.stateController) {
      this.stateController.onPartyLeft();
    }
  }

  updateMultiplayerStatus(status, message) {
    const statusHint = document.getElementById('online-status-hint');
    if (statusHint) {
      statusHint.textContent = message;
    }
    if (status === 'error' && this.stateController && this.stateController.partyInfoBanner && !this.multiplayer?.isPartyReady) {
      this.stateController.partyInfoBanner.textContent = message;
    }
  }

  renderPIPCanvas() {
    if (!this.tracker || !this.tracker.canvasCtx || !this.tracker.canvasElement) return;

    const canvas = this.tracker.canvasElement;
    const ctx = this.tracker.canvasCtx;
    const video = this.tracker.videoElement;
    const w = canvas.width;
    const h = canvas.height;

    ctx.clearRect(0, 0, w, h);

    if (this.tracker.isTracking && video && video.readyState >= 2) {
      try {
        ctx.drawImage(video, 0, 0, w, h);
      } catch (e) {
        ctx.fillStyle = '#0e0d0b';
        ctx.fillRect(0, 0, w, h);
      }
    } else {
      ctx.fillStyle = '#0e0d0b';
      ctx.fillRect(0, 0, w, h);
    }

    // Render Face Parallax & Hand Skeleton on PIP
    if (this.tracker && this.tracker.isTracking) {
      const isHandActive = performance.now() - this.tracker.lastDetectedTime < 400;
      if (isHandActive && this.tracker.latestLandmarks) {
        this.tracker.drawHandSkeleton(ctx, this.tracker.latestLandmarks, w, h, this.tracker.isSpidermanActive);
      }
      if (this.faceTracker && this.faceTracker.isTracking) {
        this.faceTracker.drawPIPOverlay(ctx, w, h);
      }
    }
  }

  animate(now) {
    requestAnimationFrame(this.animate);

    const deltaTime = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;

    // 1. Update FPS counter in StateController
    if (this.stateController) {
      this.stateController.updateFPS();
    }

    const appState = this.stateController ? this.stateController.state : APP_STATES.MENU;

    // 2. Decoupled Pipeline: On Menu, game loop and physics remain paused while idle orbit runs in background
    if (appState === APP_STATES.MENU) {
      this.scene.update(deltaTime);
      this.scene.render();
      return;
    }

    // 3. Calibration Gate state: camera reticle updates while physics remains paused
    if (appState === APP_STATES.CALIBRATING) {
      if (this.stateController) {
        this.stateController.updateCalibrationProgress(deltaTime);
      }
      if (this.faceTracker && this.faceTracker.enabled) {
        const headOffset = this.faceTracker.getParallaxOffset(deltaTime);
        const headYaw = this.faceTracker.getYaw(deltaTime);
        this.scene.setHeadParallaxOffset(headOffset, headYaw);
      }
      this.scene.update(deltaTime);
      this.scene.render();
      return;
    }

    // 4. Paused state or Arena Ready Gate: 3D physics paused while scene renders
    if (appState === APP_STATES.PAUSED || appState === APP_STATES.READY_WAIT) {
      if (appState === APP_STATES.READY_WAIT) {
        this.renderPIPCanvas();
        this.scene.update(deltaTime);
      }
      this.scene.render();
      return;
    }

    // 5. Active PLAYING state: full 3D physics & real-time gesture tracking
    const localPaddleTransform = this.tracker.getTransform(deltaTime);

    // Update Face Tracking Parallax Offset
    if (this.faceTracker && this.faceTracker.enabled) {
      const headOffset = this.faceTracker.getParallaxOffset(deltaTime);
      const headYaw = this.faceTracker.getYaw(deltaTime);
      this.scene.setHeadParallaxOffset(headOffset, headYaw);
    }

    // Render PIP Viewfinder
    this.renderPIPCanvas();

    // Update active game physics
    if (this.gameMode === 'hockey') {
      this.hockeyGame.update(deltaTime, localPaddleTransform);
    } else {
      this.game.update(deltaTime, localPaddleTransform);
    }

    // Update Scene graphics effects & shadows
    this.scene.update(deltaTime);

    // Render Three.js frame
    this.scene.render();
  }
}

// Instantiate application on DOM readiness
if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => {
    window.app = window.gameApp = new TableTennisApp();
  });
} else {
  window.app = window.gameApp = new TableTennisApp();
}
