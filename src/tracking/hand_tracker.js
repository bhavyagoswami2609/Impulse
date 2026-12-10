import * as THREE from 'three';
import { TABLE_WIDTH, TABLE_HEIGHT, TABLE_LENGTH } from '../graphics/procedural_models.js';

/**
 * LowPassFilter component for OneEuroFilter
 */
class LowPassFilter {
  constructor(alpha = 0.5) {
    this.alpha = alpha;
    this.s = null;
  }
  filter(val, alpha = this.alpha) {
    if (this.s === null) {
      this.s = val;
    } else {
      this.s = alpha * val + (1.0 - alpha) * this.s;
    }
    return this.s;
  }
  reset() {
    this.s = null;
  }
}

/**
 * 1D One Euro Filter (Casiez et al., CHI 2012)
 * Adaptive low-pass filter: cutoff frequency fc = minCutoff + beta * |dx/dt|
 * Eliminates jitter at low velocities while minimizing lag during fast strokes.
 */
export class OneEuroFilter {
  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xFilter = new LowPassFilter();
    this.dxFilter = new LowPassFilter();
    this.prevX = null;
    this.prevTime = null;
  }

  alpha(rate, cutoff) {
    const tau = 1.0 / (2.0 * Math.PI * cutoff);
    const te = 1.0 / rate;
    return 1.0 / (1.0 + tau / te);
  }

  filter(x, timestampOrDt) {
    if (this.prevX === null) {
      this.prevX = x;
      this.prevTime = typeof timestampOrDt === 'number' && timestampOrDt > 1.0 ? timestampOrDt : performance.now();
      return this.xFilter.filter(x, 1.0);
    }

    let dt = 0.016;
    if (typeof timestampOrDt === 'number') {
      if (timestampOrDt < 1.0) {
        dt = Math.max(0.001, timestampOrDt);
      } else {
        dt = Math.max(0.001, (timestampOrDt - this.prevTime) / 1000.0);
        this.prevTime = timestampOrDt;
      }
    }

    const rate = 1.0 / dt;
    const dx = (x - this.prevX) / dt;
    this.prevX = x;

    const aD = this.alpha(rate, this.dCutoff);
    const edx = this.dxFilter.filter(dx, aD);

    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const a = this.alpha(rate, cutoff);
    return this.xFilter.filter(x, a);
  }

  reset() {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.prevX = null;
    this.prevTime = null;
  }
}

/**
 * Ensures MediaPipe Hands library is loaded in the window.
 * Checks existing global window.Hands, polls, and falls back to dynamic CDN script injection if needed.
 */
export async function ensureHandsLibrary() {
  if (typeof window.Hands !== 'undefined') return true;

  // Poll for up to 6 seconds in case script tag in index.html is still downloading
  const start = performance.now();
  while (typeof window.Hands === 'undefined' && performance.now() - start < 6000) {
    await new Promise((r) => setTimeout(r, 100));
  }
  if (typeof window.Hands !== 'undefined') return true;

  // Fallback: inject script with pinned version for zero binary mismatches
  return new Promise((resolve) => {
    const existing = document.querySelector('script[data-mp-hands-fallback]');
    if (existing) {
      existing.addEventListener('load', () => resolve(typeof window.Hands !== 'undefined'));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.setAttribute('data-mp-hands-fallback', 'true');
    script.src = 'https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/hands.js';
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve(typeof window.Hands !== 'undefined');
    script.onerror = () => {
      // Secondary fallback to unpkg
      const unpkgScript = document.createElement('script');
      unpkgScript.src = 'https://unpkg.com/@mediapipe/hands@0.4.1675469240/hands.js';
      unpkgScript.crossOrigin = 'anonymous';
      unpkgScript.onload = () => resolve(typeof window.Hands !== 'undefined');
      unpkgScript.onerror = () => resolve(false);
      document.head.appendChild(unpkgScript);
    };
    document.head.appendChild(script);
  });
}

/**
 * HandTracker manages MediaPipe Hands tracking, webcam video feed,
 * relative position calibration, 1D One Euro filtering for (x, y, z, yaw),
 * Y-axis wrist angling, and open/closed hand gesture detection.
 */
export class HandTracker {
  constructor(options = {}) {
    this.videoElement = options.videoElement || null;
    this.canvasElement = options.canvasElement || null;
    this.canvasCtx = this.canvasElement ? this.canvasElement.getContext('2d') : null;

    this.onStatusChange = options.onStatusChange || (() => {});
    this.onCalibrationUpdate = options.onCalibrationUpdate || (() => {});
    this.onGestureCalibrate = options.onGestureCalibrate || (() => {});

    // Spider-Man (🤟) gesture calibration states
    this.spidermanGestureTimer = 0;
    this.spidermanGestureCooldown = 0;
    this.spidermanGestureProgress = 0;
    this.gestureCalibratedFlashTimer = 0;
    this.lastResultsTimestamp = 0;
    this.latestLandmarks = null;
    this.isSpidermanActive = false;

    this.isTracking = false;
    this.isStarting = false;
    this.startPromise = null;
    this.hasReceivedFirstFrame = false;
    this.isOpenHandActive = false;
    this.isHandSteady = false;
    this.handSteadyTimer = 0;
    this.prevHandPalm = null;
    this.handVelocity = 0;
    this.preloadStarted = false;
    this.mediaStream = null;
    this.frameCallbackId = null;
    this.frameAnimId = null;
    this.lastError = null;

    this.handDetected = false;
    this.lastDetectedTime = 0;
    this.cameraInstance = null;
    this.handsInstance = null;

    // Target camera inference FPS: 60 FPS for ultra-responsive low-latency tracking
    this.targetInferenceFPS = 60;
    this.inferenceIntervalMs = 1000 / this.targetInferenceFPS;
    this.lastInferenceTime = 0;
    this.inferenceCanvas = null;
    this.inferenceCtx = null;
    this.customReach = null;

    // Control mode: starts as 'webcam' by default, falls back to 'mouse' if camera unavailable or toggled off
    this.controlMode = 'webcam';
    this.playerRole = 'host'; // 'host' (P1, South) or 'client' (P2, North)
    this.gameMode = options.gameMode || 'tennis';

    // Neutral baseline for relative tracking
    this.neutralHand = {
      x: 0.5,
      y: 0.5,
      depth: 0.22,
      yaw: 0,
    };
    this.isCalibrated = false;
    this.autoCalibrateTimer = 0;

    // Direct mapping by default: physical hand moves right -> screen paddle/striker moves right
    this.invertX = false;
    this.settings = {
      sensitivityX: 2.8,
      sensitivityY: 2.0,
      sensitivityZ: 2.0,
      smoothSpeed: 90.0,
    };

    // 1D One Euro Filters for x, y, z, and Y-axis yaw
    // Tuned for near-zero latency on human hand tracking in normalized coordinates [0, 1]:
    // High beta eliminates tracking latency on rapid arm swings while minCutoff keeps stationary jitter zero.
    this.xFilter = new OneEuroFilter(2.2, 28.0, 1.0);
    this.yFilter = new OneEuroFilter(2.2, 28.0, 1.0);
    this.zFilter = new OneEuroFilter(1.6, 20.0, 1.0);
    this.yawFilter = new OneEuroFilter(1.5, 2.5, 1.0);

    // Ratio-scaled world velocity & acceleration tracking for near-zero latency prediction
    this.measuredHandVelocity = new THREE.Vector3();
    this.measuredHandAcceleration = new THREE.Vector3();
    this._prevMappedWorldPos = null;
    this._prevMappedWorldVel = new THREE.Vector3();

    // Dynamic rotation & gesture states
    this.currentYaw = 0;
    this.isHandOpen = false;
    this.wasHandOpen = false;
    this.justOpenedHand = false;
    this.activeBallHeight = null;
    this.prevRawX = null;

    // Court limits:
    // - Table Tennis: expanded X bounds (TABLE_WIDTH * 0.82 = 1.25m vs table edge 0.76m)
    // - Air Hockey: Table is 2.14m long (Z: -1.07m to +1.07m, midline Z = 0), width 1.10m (X: -0.55m to +0.55m)
    //   Striker radius is 0.05m. Striker center can advance all the way up to the midline (-0.005m for P1, +0.005m for P2).
    this.courtLimitsTennis = {
      p1: {
        minX: -TABLE_WIDTH * 0.82,
        maxX: TABLE_WIDTH * 0.82,
        minY: TABLE_HEIGHT - 0.28,
        maxY: TABLE_HEIGHT + 0.65,
        minZ: -TABLE_LENGTH * 0.75,
        maxZ: -0.35,
      },
      p2: {
        minX: -TABLE_WIDTH * 0.82,
        maxX: TABLE_WIDTH * 0.82,
        minY: TABLE_HEIGHT - 0.28,
        maxY: TABLE_HEIGHT + 0.65,
        minZ: 0.35,
        maxZ: TABLE_LENGTH * 0.75,
      },
    };

    this.courtLimitsHockey = {
      p1: {
        minX: -0.50,
        maxX: 0.50,
        minY: 0.80,
        maxY: 1.10,
        minZ: -1.02,
        maxZ: -0.005, // Can go up to the midline (Z=0)
      },
      p2: {
        minX: -0.50,
        maxX: 0.50,
        minY: 0.80,
        maxY: 1.10,
        minZ: 0.005,  // Can go up to the midline (Z=0)
        maxZ: 1.02,
      },
    };

    this.courtLimits = this.gameMode === 'hockey' ? this.courtLimitsHockey : this.courtLimitsTennis;

    // Position & Velocity State
    const isHockey = this.gameMode === 'hockey';
    const baseY = isHockey ? 0.82 : 0.95;
    const baseZ = isHockey ? -0.88 : -1.45;
    this.basePosition = new THREE.Vector3(0, baseY, baseZ);
    this.targetPosition = this.basePosition.clone();
    this.currentPosition = this.basePosition.clone();
    this.previousPosition = this.basePosition.clone();
    this.velocity = new THREE.Vector3();
    this.reachBoost = 0;
    this.snapNextTransform = true;

    // Orientation State
    this.targetQuaternion = new THREE.Quaternion();
    this.currentQuaternion = new THREE.Quaternion();

    // Mouse fallback tracking state
    this.mouseTarget = this.basePosition.clone();
    this.isMouseDown = false;
    this.swingBoostTimer = 0;

    // Relative readouts
    this.relativeReadout = { dx: 0, dy: 0, dz: 0, yaw: '0°', direction: 'CENTER', hand: 'CLOSED' };

    this.setupMouseEvents();
  }

  setGameMode(mode) {
    if (this.gameMode === mode) return;
    this.gameMode = mode;
    this.courtLimits = mode === 'hockey' ? this.courtLimitsHockey : this.courtLimitsTennis;

    const isHockey = mode === 'hockey';
    const baseY = isHockey ? 0.82 : 0.95;
    const baseZ = isHockey
      ? (this.playerRole === 'client' ? 0.88 : -0.88)
      : (this.playerRole === 'client' ? 1.45 : -1.45);

    this.basePosition.set(0, baseY, baseZ);
    this.mouseTarget.set(0, baseY, baseZ);
    this.targetPosition.copy(this.basePosition);
    this.currentPosition.copy(this.basePosition);
    this.previousPosition.copy(this.basePosition);
    this.velocity.set(0, 0, 0);
    this.reachBoost = 0;
    this.snapNextTransform = true;

    this.xFilter.reset();
    this.yFilter.reset();
    this.zFilter.reset();
    this.yawFilter.reset();
  }

  setPlayerRole(role) {
    this.playerRole = role;
    const isHockey = this.gameMode === 'hockey';
    const baseY = isHockey ? 0.82 : 0.95;
    const baseZ = isHockey
      ? (role === 'client' ? 0.88 : -0.88)
      : (role === 'client' ? 1.45 : -1.45);

    this.basePosition.set(0, baseY, baseZ);
    this.mouseTarget.set(0, baseY, baseZ);
    this.targetPosition.copy(this.basePosition);
    this.currentPosition.copy(this.basePosition);
    this.previousPosition.copy(this.basePosition);
    this.velocity.set(0, 0, 0);
    this.reachBoost = 0;
    this.snapNextTransform = true;

    this.xFilter.reset();
    this.yFilter.reset();
    this.zFilter.reset();
    this.yawFilter.reset();
  }

  /**
   * Reset tracker target/current position back to centered starting crease position.
   */
  resetPositionToStart() {
    this.mouseTarget.copy(this.basePosition);
    this.targetPosition.copy(this.basePosition);
    this.currentPosition.copy(this.basePosition);
    this.previousPosition.copy(this.basePosition);
    this.velocity.set(0, 0, 0);
    this.swingBoostTimer = 0;
    this.snapNextTransform = true;
  }

  /**
   * Recalibrate neutral center from current hand position
   */
  setNeutralCenter(handData = null) {
    const src = handData || this.lastRawHand;
    if (src) {
      this.neutralHand.x = src.x;
      this.neutralHand.y = src.y;
      this.neutralHand.depth = src.depth || 0.22;
      this.neutralHand.yaw = src.yaw || 0;
    }
    this.isCalibrated = true;
    this.snapNextTransform = true;

    this.xFilter.reset();
    this.yFilter.reset();
    this.zFilter.reset();
    this.yawFilter.reset();

    this.onCalibrationUpdate({
      status: 'calibrated',
      neutral: this.neutralHand,
      message: 'Center Position Locked',
    });
  }

  /**
   * Set custom reach limits from dynamic reach calibration (comfortable Left, Right, Forward, Back extents).
   * @param {Object|null} limits { left, right, forward, backward }
   */
  setCustomReachLimits(limits) {
    if (!limits) {
      this.customReach = null;
      return;
    }
    this.customReach = {
      left: typeof limits.left === 'number' ? Math.min(-0.04, limits.left) : -0.16,
      right: typeof limits.right === 'number' ? Math.max(0.04, limits.right) : 0.16,
      forward: typeof limits.forward === 'number' ? Math.max(0.04, limits.forward) : 0.14,
      backward: typeof limits.backward === 'number' ? Math.min(-0.04, limits.backward) : -0.10,
    };
  }

  /**
   * Get currently active custom reach limits, if calibrated.
   */
  getCustomReachLimits() {
    return this.customReach ? { ...this.customReach } : null;
  }

  clearCustomReachLimits() {
    this.customReach = null;
  }

  /**
   * Mouse events with 2D mapping (normX -> X, normY -> Z forward/back)
   */
  setupMouseEvents() {
    window.addEventListener('mousemove', (e) => {
      const isHandActive = this.controlMode === 'webcam' && (performance.now() - this.lastDetectedTime < 800);
      if (isHandActive) return;

      const normX = (e.clientX / window.innerWidth) * 2 - 1;
      const normY = -(e.clientY / window.innerHeight) * 2 + 1; // Top = +1, Bottom = -1

      const limits = this.playerRole === 'host' ? this.courtLimits.p1 : this.courtLimits.p2;

      // In Three.js:
      // Host camera is at -Z looking towards +Z:
      // Mouse moving right (normX > 0) maps to screen right (world negative X: -courtX)
      // Mouse moving left (normX < 0) maps to screen left (world positive X: -courtX)
      const isHockey = this.gameMode === 'hockey';
      const courtX = isHockey ? normX * 0.50 : normX * (TABLE_WIDTH * 0.82);
      const targetX = THREE.MathUtils.clamp(
        this.playerRole === 'client' ? courtX : -courtX,
        limits.minX,
        limits.maxX
      );

      // Map mouse vertical movement (normY) to forward/back (Z-axis):
      // Moving mouse UP on screen (normY > 0) pushes FORWARD (+Z for host, -Z for client)
      // Moving mouse DOWN on screen (normY < 0) pulls BACKWARD (-Z for host, +Z for client)
      let targetZ;
      if (isHockey) {
        // Air Hockey: P1 starts centered inside goal crease semi-circle (-0.88m)
        // Moving mouse up (normY > 0) advances all the way to the midline (-0.005m)
        // Moving mouse down (normY < 0) retreats back to the goal rail (-1.02m)
        const baseZ = this.playerRole === 'client' ? 0.88 : -0.88;
        const forwardReach = normY >= 0 ? normY * 0.90 : normY * 0.16;
        if (this.playerRole === 'host') {
          targetZ = THREE.MathUtils.clamp(baseZ + forwardReach, limits.minZ, limits.maxZ);
        } else {
          targetZ = THREE.MathUtils.clamp(baseZ - forwardReach, limits.minZ, limits.maxZ);
        }
      } else {
        if (this.playerRole === 'host') {
          targetZ = THREE.MathUtils.clamp(-1.15 + normY * 0.65, limits.minZ, limits.maxZ);
        } else {
          targetZ = THREE.MathUtils.clamp(1.15 - normY * 0.65, limits.minZ, limits.maxZ);
        }
      }

      const targetY = isHockey
        ? 0.82
        : THREE.MathUtils.clamp(
            TABLE_HEIGHT + 0.16 + normY * 0.14,
            limits.minY,
            limits.maxY
          );

      this.mouseTarget.set(targetX, targetY, targetZ);
      this.targetPosition.copy(this.mouseTarget);
    });

    window.addEventListener('wheel', (e) => {
      const isHandActive = this.controlMode === 'webcam' && (performance.now() - this.lastDetectedTime < 800);
      if (isHandActive) return;

      const limits = this.playerRole === 'host' ? this.courtLimits.p1 : this.courtLimits.p2;
      const step = e.deltaY * 0.002;

      if (this.playerRole === 'host') {
        this.mouseTarget.z = THREE.MathUtils.clamp(this.mouseTarget.z + step, limits.minZ, limits.maxZ);
      } else {
        this.mouseTarget.z = THREE.MathUtils.clamp(this.mouseTarget.z - step, limits.minZ, limits.maxZ);
      }
      this.targetPosition.z = this.mouseTarget.z;
    });

    window.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        this.isMouseDown = true;
        this.swingBoostTimer = 0.22;
        // Mouse click also simulates gesture trigger
        this.justOpenedHand = true;
      }
    });

    window.addEventListener('mouseup', () => {
      this.isMouseDown = false;
      this.justOpenedHand = false;
    });
  }

  /**
   * Preload & warm up MediaPipe Hands in the background on startup
   * Eliminates the 2-4s WASM download/compilation delay when camera is activated.
   */
  preload() {
    if (this.preloadStarted) return;
    this.preloadStarted = true;
    ensureHandsLibrary()
      .then(() => {
        if (!this.handsInstance && typeof window !== 'undefined' && typeof window.Hands !== 'undefined') {
          this.handsInstance = new window.Hands({
            locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`,
          });
          this.handsInstance.setOptions({
            maxNumHands: 1,
            modelComplexity: 1,
            minDetectionConfidence: 0.48,
            minTrackingConfidence: 0.45,
          });
          this.handsInstance.onResults(this.onMediaPipeResults.bind(this));
          if (typeof this.handsInstance.initialize === 'function') {
            this.handsInstance.initialize().catch(() => {});
          }
        }
      })
      .catch((e) => console.warn('Preload Hands error:', e));
  }

  async startWebcamTracking() {
    if (this.isTracking) return true;
    if (this.startPromise) return this.startPromise;

    this.isStarting = true;
    this.hasReceivedFirstFrame = false;
    this.lastError = null;
    this.onStatusChange({ status: 'initializing', message: 'Starting webcam...' });

    this.startPromise = (async () => {
      try {
        // Clean up any stale media tracks before requesting a fresh stream
        if (this.mediaStream) {
          try {
            this.mediaStream.getTracks().forEach((track) => track.stop());
          } catch (e) {}
          this.mediaStream = null;
        }

        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          const isLocalhost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
          const isHttps = window.location.protocol === 'https:';
          const err = new Error(
            !isLocalhost && !isHttps
              ? 'Webcam requires HTTPS or http://localhost. Please open via http://localhost:5173'
              : 'Webcam API is not supported in this browser.'
          );
          err.name = 'InsecureContextError';
          throw err;
        }

        // Check if camera permission is explicitly blocked
        if (navigator.permissions && navigator.permissions.query) {
          try {
            const pStatus = await navigator.permissions.query({ name: 'camera' });
            if (pStatus && pStatus.state === 'denied') {
              const permErr = new Error('Camera permission denied by browser. Click the camera/lock icon in your address bar to allow camera access, then click Retry.');
              permErr.name = 'NotAllowedError';
              throw permErr;
            }
          } catch (pErr) {
            if (pErr.name === 'NotAllowedError') throw pErr;
          }
        }

        // Check if any video hardware exists, and prioritize built-in FaceTime HD camera if on Mac
        let preferredDeviceId = null;
        if (navigator.mediaDevices.enumerateDevices) {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoDevices = devices.filter((d) => d.kind === 'videoinput');
            if (devices.length > 0 && videoDevices.length === 0) {
              const noCamErr = new Error('No webcam detected. Connect a camera or click "Use Mouse Instead".');
              noCamErr.name = 'NotFoundError';
              throw noCamErr;
            }
            // On Mac, prioritize built-in FaceTime camera over disconnected Continuity cameras
            const builtIn = videoDevices.find((d) => {
              const label = (d.label || '').toLowerCase();
              return label.includes('facetime') || label.includes('built-in') || label.includes('apple camera');
            });
            if (builtIn && builtIn.deviceId) {
              preferredDeviceId = builtIn.deviceId;
            }
          } catch (e) {
            if (e.name === 'NotFoundError') throw e;
          }
        }

        // Progressive constraints fallback:
        // Tier 1: Ideal built-in camera if detected
        // Tier 2: Ideal 640x480 user-facing
        // Tier 3: User-facing simple
        // Tier 4: Ideal 640x480 any
        // Tier 5: Most compatible { video: true, audio: false }
        const constraintTiers = [];
        if (preferredDeviceId) {
          constraintTiers.push({
            audio: false,
            video: { deviceId: { exact: preferredDeviceId }, width: { ideal: 640 }, height: { ideal: 480 } },
          });
        }
        constraintTiers.push(
          { audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' } },
          { audio: false, video: { facingMode: 'user' } },
          { audio: false, video: { width: { ideal: 640 }, height: { ideal: 480 } } },
          { audio: false, video: true }
        );

        let stream = null;
        let lastErrorCaptured = null;

        for (const constraints of constraintTiers) {
          try {
            stream = await navigator.mediaDevices.getUserMedia(constraints);
            if (stream) break;
          } catch (tierErr) {
            lastErrorCaptured = tierErr;
            // Stop immediately if user explicitly denied permission
            if (tierErr.name === 'NotAllowedError' || tierErr.name === 'PermissionDeniedError') {
              throw tierErr;
            }
          }
        }

        if (!stream) {
          throw lastErrorCaptured || new Error('Could not start any video source.');
        }

        this.mediaStream = stream;

        if (this.videoElement) {
          // In Safari on Mac, muted, defaultMuted and playsInline MUST be set before srcObject
          this.videoElement.muted = true;
          this.videoElement.defaultMuted = true;
          this.videoElement.playsInline = true;
          this.videoElement.setAttribute('playsinline', '');
          this.videoElement.setAttribute('webkit-playsinline', '');
          this.videoElement.setAttribute('autoplay', '');
          this.videoElement.srcObject = stream;

          const ensurePlaying = async () => {
            try {
              if (this.videoElement && this.videoElement.paused) {
                await this.videoElement.play();
              }
            } catch (e) {}
          };

          this.videoElement.onloadedmetadata = ensurePlaying;
          this.videoElement.onloadeddata = ensurePlaying;
          this.videoElement.oncanplay = ensurePlaying;

          await ensurePlaying();

          if (this.videoElement.readyState < 2) {
            await new Promise((resolve) => {
              let resolved = false;
              const onReady = () => {
                if (!resolved) {
                  resolved = true;
                  ensurePlaying();
                  resolve();
                }
              };
              this.videoElement.addEventListener('loadeddata', onReady, { once: true });
              this.videoElement.addEventListener('canplay', onReady, { once: true });
              setTimeout(onReady, 1200);
            });
          }
        }

        // 2. Ensure MediaPipe Hands library is ready
        this.onStatusChange({ status: 'initializing', message: 'Loading Vision AI...' });
        const hasHands = await ensureHandsLibrary();
        if (!hasHands || typeof window.Hands === 'undefined') {
          const err = new Error('Failed to load MediaPipe Hands model.');
          err.name = 'ModelLoadError';
          throw err;
        }

        if (!this.handsInstance) {
          this.handsInstance = new window.Hands({
            locateFile: (file) => {
              return `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${file}`;
            },
          });

          this.handsInstance.setOptions({
            maxNumHands: 1,
            modelComplexity: 1,
            minDetectionConfidence: 0.48,
            minTrackingConfidence: 0.45,
          });

          this.handsInstance.onResults(this.onMediaPipeResults.bind(this));
        }

        this.isTracking = true;
        this.isStarting = false;
        this.controlMode = 'webcam';
        this.isCalibrated = false;
        this.autoCalibrateTimer = 0;
        this.lastError = null;

        // 3. Start high-performance frame processing loop
        this.startProcessingLoop();

        this.onStatusChange({ status: 'active', message: 'Hand Tracking Active' });
        return true;
      } catch (err) {
        console.warn('Webcam initialization failed:', err);
        this.isTracking = false;
        this.isStarting = false;
        this.controlMode = 'mouse';

        let errType = 'unknown';
        let userMessage = err.message || 'Webcam unavailable. Mouse controls active.';

        if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
          errType = 'not_allowed';
          userMessage = 'Camera permission denied. Click the lock or camera icon in your address bar to Allow camera, then click Retry.';
        } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
          errType = 'not_found';
          userMessage = 'No webcam detected. Connect a camera or click "Use Mouse Instead".';
        } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
          errType = 'not_readable';
          userMessage = 'Camera in use by another app (Zoom/FaceTime/Teams). Close other apps and click Retry.';
        } else if (err.name === 'InsecureContextError') {
          errType = 'insecure';
          userMessage = 'Camera requires HTTPS or http://localhost. Please open http://localhost:5173';
        } else if (err.name === 'ModelLoadError') {
          errType = 'model_failed';
          userMessage = 'Vision model failed to load. Check internet connection and click Retry.';
        }

        this.lastError = { type: errType, message: userMessage, original: err };
        this.onStatusChange({
          status: 'error',
          errorType: errType,
          message: userMessage,
        });

        this.stopWebcamTracking();
        return false;
      } finally {
        this.isStarting = false;
        this.startPromise = null;
      }
    })();

    return this.startPromise;
  }

  startProcessingLoop() {
    this.stopProcessingLoop();

    let isProcessing = false;
    const processFrame = async () => {
      if (!this.isTracking) return;

      const now = performance.now();
      if (this.videoElement) {
        // Safari/Mac: proactively guarantee video playback is active and unpaused
        if (this.videoElement.paused && this.mediaStream) {
          try {
            await this.videoElement.play();
          } catch (e) {}
        }

        const isReady = this.videoElement.readyState >= 2 || (this.videoElement.videoWidth > 0 && !this.videoElement.paused);
        if (isReady && this.videoElement.videoWidth > 0) {
          // Decouple tracking from rendering: throttle camera inference to 30 FPS
          if (!isProcessing && (now - this.lastInferenceTime >= this.inferenceIntervalMs) && this.handsInstance) {
            isProcessing = true;
            this.lastInferenceTime = now;
            try {
              // Prefer standard detached DOM canvas for universal cross-browser WebGL compatibility on Mac/Safari
              if (!this.inferenceCanvas && typeof document !== 'undefined') {
                this.inferenceCanvas = document.createElement('canvas');
                this.inferenceCanvas.width = 320;
                this.inferenceCanvas.height = 240;
                this.inferenceCtx = this.inferenceCanvas.getContext('2d', { willReadFrequently: true });
              }

              let sent = false;
              if (this.inferenceCtx && this.inferenceCanvas && !this.disableInferenceCanvas) {
                try {
                  this.inferenceCtx.drawImage(this.videoElement, 0, 0, 320, 240);
                  await this.handsInstance.send({ image: this.inferenceCanvas });
                  sent = true;
                } catch (canvasErr) {
                  // Fallback: If WebGL rejects canvas (e.g. platform texture error), switch permanently to direct videoElement
                  console.warn('Canvas send failed, switching to direct videoElement:', canvasErr);
                  this.disableInferenceCanvas = true;
                }
              }

              if (!sent) {
                await this.handsInstance.send({ image: this.videoElement });
              }
            } catch (err) {
              console.warn('MediaPipe send frame error:', err);
            } finally {
              isProcessing = false;
            }
          }
        }
      }

      if (this.isTracking) {
        if (this.videoElement && 'requestVideoFrameCallback' in this.videoElement) {
          this.frameCallbackId = this.videoElement.requestVideoFrameCallback(() => processFrame());
        } else {
          this.frameAnimId = requestAnimationFrame(processFrame);
        }
      }
    };

    if (this.videoElement && 'requestVideoFrameCallback' in this.videoElement) {
      this.frameCallbackId = this.videoElement.requestVideoFrameCallback(() => processFrame());
    } else {
      this.frameAnimId = requestAnimationFrame(processFrame);
    }
  }

  stopProcessingLoop() {
    if (this.frameCallbackId && this.videoElement && 'cancelVideoFrameCallback' in this.videoElement) {
      try {
        this.videoElement.cancelVideoFrameCallback(this.frameCallbackId);
      } catch (e) {}
      this.frameCallbackId = null;
    }
    if (this.frameAnimId) {
      cancelAnimationFrame(this.frameAnimId);
      this.frameAnimId = null;
    }
  }

  stopWebcamTracking() {
    this.isTracking = false;
    this.isStarting = false;
    this.startPromise = null;

    this.stopProcessingLoop();

    if (this.cameraInstance) {
      try {
        this.cameraInstance.stop();
      } catch (e) {}
      this.cameraInstance = null;
    }

    if (this.mediaStream) {
      try {
        this.mediaStream.getTracks().forEach((track) => track.stop());
      } catch (e) {}
      this.mediaStream = null;
    }

    if (this.videoElement && this.videoElement.srcObject) {
      try {
        const stream = this.videoElement.srcObject;
        if (stream && stream.getTracks) {
          stream.getTracks().forEach((track) => track.stop());
        }
        this.videoElement.srcObject = null;
      } catch (e) {}
    }

    if (this.canvasCtx && this.canvasElement) {
      this.canvasCtx.clearRect(0, 0, this.canvasElement.width, this.canvasElement.height);
    }

    this.controlMode = 'mouse';
    this.handDetected = false;
    this.snapNextTransform = true;
    this.onStatusChange({ status: 'stopped', message: 'Mouse Controls Active' });
  }

  /**
   * Detects an open hand / flat palm facing camera (🖐️):
   * All fingers extended outward away from palm and wrist
   */
  isOpenHandGesture(landmarks) {
    if (!landmarks || landmarks.length < 21) return false;
    const dist = (i, j) => {
      const p1 = landmarks[i];
      const p2 = landmarks[j];
      return Math.hypot(p1.x - p2.x, p1.y - p2.y, (p1.z || 0) - (p2.z || 0));
    };

    const wrist = 0;
    const fingerPairs = [
      { tip: 8, pip: 6, mcp: 5 },
      { tip: 12, pip: 10, mcp: 9 },
      { tip: 16, pip: 14, mcp: 13 },
      { tip: 20, pip: 18, mcp: 17 },
    ];

    let extendedCount = 0;
    for (const f of fingerPairs) {
      const dWrist = dist(f.tip, wrist);
      const dPip = dist(f.pip, wrist);
      const dMcp = dist(f.tip, f.mcp);
      const dPipMcp = dist(f.pip, f.mcp);
      if (dWrist > dPip * 1.02 && dMcp > dPipMcp * 0.95) {
        extendedCount++;
      }
    }

    const thumbExtended = dist(4, 9) > dist(0, 9) * 0.38;
    return extendedCount >= 3 && thumbExtended;
  }

  /**
   * Detects calibration-eligible gesture:
   * Supports either Spider-Man sign (🤟) or Open Palm (🖐️)
   */
  isCalibrationGesture(landmarks) {
    return this.isSpidermanSign(landmarks) || this.isOpenHandGesture(landmarks);
  }

  /**
   * Detects the Spider-Man web-shooting / ILY hand sign (🤟):
   * - Index finger: EXTENDED
   * - Pinky finger: EXTENDED
   * - Middle finger: CURLED / FOLDED into palm
   * - Ring finger: CURLED / FOLDED into palm
   * - Thumb: EXTENDED outward from palm
   */
  isSpidermanSign(landmarks) {
    if (!landmarks || landmarks.length < 21) return false;

    const dist = (i, j) => {
      const p1 = landmarks[i];
      const p2 = landmarks[j];
      return Math.hypot(p1.x - p2.x, p1.y - p2.y, (p1.z || 0) - (p2.z || 0));
    };

    const wrist = 0;
    const thumbMCP = 2, thumbTip = 4;
    const indexMCP = 5, indexPIP = 6, indexTip = 8;
    const middleMCP = 9, middlePIP = 10, middleTip = 12;
    const ringMCP = 13, ringPIP = 14, ringTip = 16;
    const pinkyMCP = 17, pinkyPIP = 18, pinkyTip = 20;

    // Palm scale reference: wrist to middle knuckle
    const palmScale = Math.max(0.04, dist(wrist, middleMCP));

    // 1. Index Finger: EXTENDED
    const indexDistToWrist = dist(indexTip, wrist);
    const indexPipToWrist = dist(indexPIP, wrist);
    const indexExtended = (indexDistToWrist > indexPipToWrist * 1.08) &&
                          (dist(indexTip, indexMCP) > dist(indexPIP, indexMCP) * 1.12) &&
                          (indexDistToWrist > palmScale * 1.10);

    // 2. Pinky Finger: EXTENDED
    const pinkyDistToWrist = dist(pinkyTip, wrist);
    const pinkyPipToWrist = dist(pinkyPIP, wrist);
    const pinkyExtended = (pinkyDistToWrist > pinkyPipToWrist * 1.08) &&
                          (dist(pinkyTip, pinkyMCP) > dist(pinkyPIP, pinkyMCP) * 1.12) &&
                          (pinkyDistToWrist > palmScale * 0.90);

    // 3. Middle Finger: CURLED / FOLDED
    const middleDistToWrist = dist(middleTip, wrist);
    const middlePipToWrist = dist(middlePIP, wrist);
    const middleCurled = (middleDistToWrist < middlePipToWrist * 1.05) ||
                         (dist(middleTip, middleMCP) < palmScale * 0.78) ||
                         (middleDistToWrist < indexDistToWrist * 0.75);

    // 4. Ring Finger: CURLED / FOLDED
    const ringDistToWrist = dist(ringTip, wrist);
    const ringPipToWrist = dist(ringPIP, wrist);
    const ringCurled = (ringDistToWrist < ringPipToWrist * 1.05) ||
                       (dist(ringTip, ringMCP) < palmScale * 0.78) ||
                       (ringDistToWrist < pinkyDistToWrist * 0.75);

    // 5. Thumb: EXTENDED OUT
    const thumbDistToMiddleKnuckle = dist(thumbTip, middleMCP);
    const thumbDistToIndexKnuckle = dist(thumbTip, indexMCP);
    const thumbExtended = (thumbDistToMiddleKnuckle > palmScale * 0.45) &&
                          (thumbDistToIndexKnuckle > palmScale * 0.32) &&
                          (dist(thumbTip, wrist) > dist(thumbMCP, wrist));

    // 6. Contrast test:
    const extendedSum = indexDistToWrist + pinkyDistToWrist;
    const curledSum = middleDistToWrist + ringDistToWrist;
    const hasContrast = extendedSum > curledSum * 1.18;

    return indexExtended && pinkyExtended && middleCurled && ringCurled && thumbExtended && hasContrast;
  }

  onMediaPipeResults(results) {
    if (this.canvasCtx && this.canvasElement) {
      const ctx = this.canvasCtx;
      const w = this.canvasElement.width;
      const h = this.canvasElement.height;

      ctx.save();
      ctx.clearRect(0, 0, w, h);
      if (results.image && (results.image.width || results.image.videoWidth)) {
        try {
          ctx.drawImage(results.image, 0, 0, w, h);
        } catch (e) {}
      }
    }

    if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
      this.handDetected = true;
      this.hasReceivedFirstFrame = true;
      const now = performance.now();
      const dt = this.lastResultsTimestamp ? Math.min(0.1, (now - this.lastResultsTimestamp) / 1000) : 0.033;
      this.lastResultsTimestamp = now;
      this.lastDetectedTime = now;
      const landmarks = results.multiHandLandmarks[0];
      this.latestLandmarks = landmarks;

      const wrist = landmarks[0];
      const indexKnuckle = landmarks[5];
      const middleKnuckle = landmarks[9];
      const pinkyKnuckle = landmarks[17];

      // True geometric center of the hand/palm (centered across the palm and between knuckles and wrist)
      const knucklesCenterX = (indexKnuckle.x + middleKnuckle.x + pinkyKnuckle.x) / 3;
      const knucklesCenterY = (indexKnuckle.y + middleKnuckle.y + pinkyKnuckle.y) / 3;
      const palmX = knucklesCenterX * 0.75 + wrist.x * 0.25;
      const palmY = knucklesCenterY * 0.75 + wrist.y * 0.25;

      // Inverted selfie camera X so physical movement to the right increases userX
      const userX = 1.0 - palmX;
      // Inverted Y (moving physical hand up increases userY)
      const userY = 1.0 - palmY;

      // Hand scale in pixels (depth)
      const dx = wrist.x - middleKnuckle.x;
      const dy = wrist.y - middleKnuckle.y;
      const palmHeight = Math.sqrt(dx * dx + dy * dy);
      const palmWidth = Math.hypot(landmarks[5].x - landmarks[17].x, landmarks[5].y - landmarks[17].y);
      const userDepth = palmWidth > 0.03 ? palmWidth * 0.70 + palmHeight * 0.30 : palmHeight;

      // Filter raw sensor inputs with OneEuroFilter using sensor sampling dt (~0.033s)
      const filteredUserX = this.xFilter.filter(userX, dt);
      const filteredUserY = this.yFilter.filter(userY, dt);
      const filteredDepth = this.zFilter.filter(userDepth, dt);

      // Y-Axis Yaw Angle: compare Z-depth between index knuckle (5) and pinky knuckle (17)
      // combined with horizontal palm orientation
      const indexZ = indexKnuckle.z || 0;
      const pinkyZ = pinkyKnuckle.z || 0;
      const rawYaw = THREE.MathUtils.clamp(
        (indexZ - pinkyZ) * 4.5 - (middleKnuckle.x - wrist.x) * 1.8,
        -Math.PI / 3,
        Math.PI / 3
      );
      const filteredYaw = this.yawFilter.filter(rawYaw, dt);

      this.lastRawHand = { x: userX, y: userY, depth: userDepth, yaw: rawYaw };
      this.currentDepth = filteredDepth;

      // Distance zone evaluation based on normalized hand scale in camera frame (generous range)
      if (filteredDepth < 0.04) {
        this.handDistanceZone = 'too_far';
      } else if (filteredDepth > 0.44) {
        this.handDistanceZone = 'too_close';
      } else {
        this.handDistanceZone = 'optimal';
      }

      // Calibration Gestures: 🤟 Spider-Man or 🖐️ Open Hand or Steady Hand
      const isCalibGesture = this.isCalibrationGesture(landmarks);
      const isSpiderman = this.isSpidermanSign(landmarks);
      const isOpenHand = this.isOpenHandGesture(landmarks);

      this.isSpidermanActive = isSpiderman;
      this.isOpenHandActive = isOpenHand;
      this.isCalibrationGestureActive = isCalibGesture;

      // Steady hand tracking: detects when hand is held still anywhere in camera view
      if (this.prevHandPalm) {
        const moveDist = Math.hypot(palmX - this.prevHandPalm.x, palmY - this.prevHandPalm.y);
        this.handVelocity = dt > 0.001 ? moveDist / dt : 0;
        if (this.handVelocity < 0.28) {
          this.handSteadyTimer += dt;
          if (this.handSteadyTimer >= 0.15) {
            this.isHandSteady = true;
          }
        } else {
          this.handSteadyTimer = Math.max(0, this.handSteadyTimer - dt * 2.0);
          this.isHandSteady = false;
        }
      }
      this.prevHandPalm = { x: palmX, y: palmY };

      if (this.gestureCalibratedFlashTimer > 0) {
        this.gestureCalibratedFlashTimer = Math.max(0, this.gestureCalibratedFlashTimer - dt);
      }

      if (this.spidermanGestureCooldown > 0) {
        this.spidermanGestureCooldown = Math.max(0, this.spidermanGestureCooldown - dt);
      }

      if (isSpiderman && this.spidermanGestureCooldown <= 0) {
        this.spidermanGestureTimer += dt;
        this.spidermanGestureProgress = Math.min(1.0, this.spidermanGestureTimer / 0.20);

        if (this.spidermanGestureProgress >= 1.0) {
          this.spidermanGestureTimer = 0;
          this.spidermanGestureProgress = 0;
          this.spidermanGestureCooldown = 2.0;
          this.gestureCalibratedFlashTimer = 1.4;

          this.setNeutralCenter(this.lastRawHand);

          if (this.onGestureCalibrate) {
            this.onGestureCalibrate();
          }
        }
      } else if (!isSpiderman) {
        this.spidermanGestureTimer = Math.max(0, this.spidermanGestureTimer - dt * 2.0);
        this.spidermanGestureProgress = 0;
      }

      if (this.canvasCtx && this.canvasElement) {
        this.drawHandSkeleton(this.canvasCtx, landmarks, this.canvasElement.width, this.canvasElement.height, isSpiderman);
      }

      if (!this.isCalibrated) {
        this.autoCalibrateTimer += 0.033;
        if (this.autoCalibrateTimer >= 0.7) {
          this.setNeutralCenter(this.lastRawHand);
        }
      }

      // Calculate relative displacement from neutral reference
      const rawDiffX = filteredUserX - this.neutralHand.x;
      const rawDeltaY = (filteredUserY - this.neutralHand.y);
      const rawDeltaDepth = ((filteredDepth - this.neutralHand.depth) / Math.max(0.04, this.neutralHand.depth));

      let deltaX;
      if (this.customReach && this.customReach.left && this.customReach.right) {
        // Dynamic reach scaling calibrated to player's comfortable extent
        if (rawDiffX >= 0) {
          deltaX = rawDiffX / Math.max(0.04, this.customReach.right);
        } else {
          deltaX = rawDiffX / Math.max(0.04, Math.abs(this.customReach.left));
        }
      } else {
        deltaX = rawDiffX * this.settings.sensitivityX;
      }

      if (this.invertX) {
        deltaX = -deltaX;
      }
      const deltaY = rawDeltaY * this.settings.sensitivityY;
      const deltaDepth = rawDeltaDepth * (this.settings.sensitivityZ || 2.0);

      const isHockey = this.gameMode === 'hockey';
      const limits = this.playerRole === 'host' ? this.courtLimits.p1 : this.courtLimits.p2;

      // Lateral court coordinate:
      // In Air Hockey: strictly linear 0.50 scale across 1.10m table (no speed-dependent warping)
      // In Table Tennis: base scale (TABLE_WIDTH * 0.90) with smoothed reach boost for lunging at wide shots
      let reachScale;
      if (this.customReach && this.customReach.left && this.customReach.right) {
        // Direct span from center to lateral court boundary
        reachScale = (limits.maxX - limits.minX) * 0.5;
      } else if (isHockey) {
        reachScale = 0.50;
      } else {
        const rawSpeedX = dt > 0.001 ? Math.abs(userX - (this.prevRawX !== null ? this.prevRawX : this.neutralHand.x)) / dt : 0;
        this.prevRawX = userX;
        const targetReachBoost = THREE.MathUtils.clamp(rawSpeedX * 0.18, 0, 0.40);
        if (this.reachBoost === undefined) this.reachBoost = 0;
        if (targetReachBoost > this.reachBoost) {
          this.reachBoost = targetReachBoost;
        } else {
          this.reachBoost += (targetReachBoost - this.reachBoost) * Math.min(1.0, 6.0 * dt);
        }
        reachScale = (TABLE_WIDTH * 0.90) * (1.0 + this.reachBoost);
      }

      const courtX = (this.playerRole === 'client' ? deltaX : -deltaX) * reachScale;
      const baseTargetX = THREE.MathUtils.clamp(courtX, limits.minX, limits.maxX);

      // Forward/Backward motion
      const unscaledForward = isHockey
        ? deltaDepth * 0.55 + deltaY * 0.20
        : deltaDepth * 0.70 + deltaY * 0.25;

      let forwardMotion;
      if (this.customReach && this.customReach.forward && this.customReach.backward) {
        if (isHockey) {
          if (unscaledForward >= 0) {
            forwardMotion = (unscaledForward / Math.max(0.04, this.customReach.forward)) * 0.88;
          } else {
            forwardMotion = (unscaledForward / Math.max(0.04, Math.abs(this.customReach.backward))) * 0.16;
          }
        } else {
          if (unscaledForward >= 0) {
            forwardMotion = (unscaledForward / Math.max(0.04, this.customReach.forward)) * 0.55;
          } else {
            forwardMotion = (unscaledForward / Math.max(0.04, Math.abs(this.customReach.backward))) * 0.55;
          }
        }
      } else if (isHockey) {
        forwardMotion = unscaledForward >= 0 ? unscaledForward * 1.45 : unscaledForward * 0.40;
      } else {
        forwardMotion = unscaledForward;
      }

      // Map Forward/Backward movement to Z-Axis:
      let baseTargetZ;
      if (isHockey) {
        // Air hockey starts centered inside goal crease semi-circle (±0.88m) with smooth reach to midline
        const baseZ = this.playerRole === 'client' ? 0.88 : -0.88;
        if (this.playerRole === 'host') {
          baseTargetZ = THREE.MathUtils.clamp(baseZ + forwardMotion, limits.minZ, limits.maxZ);
        } else {
          baseTargetZ = THREE.MathUtils.clamp(baseZ - forwardMotion, limits.minZ, limits.maxZ);
        }
      } else {
        // Table tennis: forward motion steps into ball; retreating pulls back behind table endline
        const baseZ = this.playerRole === 'client' ? 1.15 : -1.15;
        if (this.playerRole === 'host') {
          baseTargetZ = THREE.MathUtils.clamp(baseZ + forwardMotion * 0.85, limits.minZ, limits.maxZ);
        } else {
          baseTargetZ = THREE.MathUtils.clamp(baseZ - forwardMotion * 0.85, limits.minZ, limits.maxZ);
        }
      }

      // Vertical height:
      const targetY = isHockey
        ? 0.82
        : THREE.MathUtils.clamp(
            (this.activeBallHeight !== null
              ? THREE.MathUtils.clamp(this.activeBallHeight - 0.082, limits.minY, limits.maxY)
              : (TABLE_HEIGHT + 0.14)) + deltaY * 0.28,
            limits.minY,
            limits.maxY
          );

      // Ratio-scaled world velocity & acceleration + near-zero-latency kinematic lead
      let targetX = baseTargetX;
      let targetZ = baseTargetZ;
      if (this._prevMappedWorldPos && dt > 0.001) {
        const vx = (baseTargetX - this._prevMappedWorldPos.x) / dt;
        const vy = (targetY - this._prevMappedWorldPos.y) / dt;
        const vz = (baseTargetZ - this._prevMappedWorldPos.z) / dt;
        this.measuredHandVelocity.set(vx, vy, vz);

        const ax = THREE.MathUtils.clamp((vx - this._prevMappedWorldVel.x) / dt, -45, 45);
        const ay = THREE.MathUtils.clamp((vy - this._prevMappedWorldVel.y) / dt, -45, 45);
        const az = THREE.MathUtils.clamp((vz - this._prevMappedWorldVel.z) / dt, -45, 45);
        this.measuredHandAcceleration.set(ax, ay, az);
        this._prevMappedWorldVel.copy(this.measuredHandVelocity);

        // Apply 14ms kinematic lead when hand is actively moving to cancel camera pipeline latency
        const speedXZ = Math.hypot(vx, vz);
        if (speedXZ > 0.35) {
          const leadTau = 0.014;
          const leadX = THREE.MathUtils.clamp(vx * leadTau + 0.5 * ax * leadTau * leadTau, -0.09, 0.09);
          const leadZ = THREE.MathUtils.clamp(vz * leadTau + 0.5 * az * leadTau * leadTau, -0.09, 0.09);
          targetX = THREE.MathUtils.clamp(baseTargetX + leadX, limits.minX, limits.maxX);
          targetZ = THREE.MathUtils.clamp(baseTargetZ + leadZ, limits.minZ, limits.maxZ);
        }
      } else {
        this._prevMappedWorldPos = new THREE.Vector3(baseTargetX, targetY, baseTargetZ);
        this.measuredHandVelocity.set(0, 0, 0);
        this.measuredHandAcceleration.set(0, 0, 0);
        this._prevMappedWorldVel.set(0, 0, 0);
      }
      this._prevMappedWorldPos.set(baseTargetX, targetY, baseTargetZ);

      this.targetPosition.set(targetX, targetY, targetZ);

      // Orientation (Euler & Quaternion):
      const deltaYaw = filteredYaw - this.neutralHand.yaw;
      if (isHockey) {
        // Air hockey striker rests flat on the table (pitch=0, roll=0)
        this.currentYaw = 0;
        const targetEuler = new THREE.Euler(0, this.playerRole === 'client' ? Math.PI : 0, 0);
        this.targetQuaternion.setFromEuler(targetEuler);
      } else {
        // Table tennis paddle tilts and yaws
        this.currentYaw = -deltaYaw;
        const pitchAngle = (landmarks[0].y - landmarks[9].y) * 0.35;
        const targetEuler = new THREE.Euler(
          pitchAngle * 0.15,
          (this.playerRole === 'client' ? Math.PI : 0) - deltaYaw,
          0
        );
        this.targetQuaternion.setFromEuler(targetEuler);
      }

      // Open-Hand vs. Closed-Hand Gesture Detection:
      // Measure average distance from fingertips (8, 12, 16, 20) to wrist (0), normalized by userDepth
      const tipIndices = [8, 12, 16, 20];
      let totalTipDist = 0;
      for (const idx of tipIndices) {
        const tip = landmarks[idx];
        const d = Math.hypot(tip.x - wrist.x, tip.y - wrist.y, (tip.z || 0) - (wrist.z || 0));
        totalTipDist += d;
      }
      const avgFingerTipDist = totalTipDist / tipIndices.length;
      this.isHandOpen = !isSpiderman && ((avgFingerTipDist / Math.max(0.04, userDepth)) > 1.65);
      this.justOpenedHand = !isSpiderman && (this.isHandOpen && !this.wasHandOpen);
      this.wasHandOpen = this.isHandOpen;

      let dirStr = '';
      if (Math.abs(deltaX) > 0.08) dirStr += deltaX > 0 ? 'RIGHT ' : 'LEFT ';
      if (Math.abs(forwardMotion) > 0.08) dirStr += forwardMotion > 0 ? 'FORWARD ' : 'BACKWARD ';
      if (!dirStr) dirStr = 'CENTER';

      this.relativeReadout = {
        dx: deltaX.toFixed(2),
        dy: deltaY.toFixed(2),
        dz: targetZ.toFixed(2),
        yaw: `${Math.round((-deltaYaw * 180) / Math.PI)}°`,
        direction: dirStr.trim(),
        hand: isSpiderman ? '🤟 CALIBRATE' : (this.isHandOpen ? 'OPEN' : 'GRIP'),
      };
      this.onCalibrationUpdate({ status: 'tracking', readout: this.relativeReadout });
    } else {
      const now = performance.now();
      if (now - this.lastDetectedTime > 350) {
        this.handDetected = false;
        this.latestLandmarks = null;
        this.isCalibrationGestureActive = false;
        this.isSpidermanActive = false;
        this.isOpenHandActive = false;
        this.isHandSteady = false;
        this.handSteadyTimer = 0;
        this.prevHandPalm = null;
        this.spidermanGestureTimer = 0;
        this.spidermanGestureProgress = 0;
      }
    }

    if (this.canvasCtx) {
      this.canvasCtx.restore();
    }
  }

  drawHandSkeleton(ctx, landmarks, w, h, isSpiderman = false) {
    if (!landmarks || landmarks.length < 21) return;
    ctx.save();

    // Only render calibrated center crosshair AFTER neutral center is locked
    if (this.isCalibrated) {
      const refX = (1.0 - this.neutralHand.x) * w;
      const refY = (1.0 - this.neutralHand.y) * h;

      ctx.strokeStyle = 'rgba(212, 160, 60, 0.25)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);

      ctx.beginPath();
      ctx.moveTo(refX, 0);
      ctx.lineTo(refX, h);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(0, refY);
      ctx.lineTo(w, refY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = '#e8b84e';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(refX, refY, 14, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Dark luxury metallic amber theme when gesture is charging or active
    if (isSpiderman || this.spidermanGestureProgress > 0) {
      ctx.strokeStyle = '#e8b84e';
      ctx.fillStyle = '#d4a03c';
    } else {
      ctx.strokeStyle = this.isHandOpen ? '#e8b84e' : 'rgba(212, 160, 60, 0.7)';
      ctx.fillStyle = 'rgba(212, 160, 60, 0.85)';
    }
    ctx.lineWidth = (isSpiderman || this.spidermanGestureProgress > 0) ? 3.0 : 2.5;

    const connections = [
      [0, 1], [1, 2], [2, 3], [3, 4],
      [0, 5], [5, 6], [6, 7], [7, 8],
      [0, 9], [9, 10], [10, 11], [11, 12],
      [0, 13], [13, 14], [14, 15], [15, 16],
      [0, 17], [17, 18], [18, 19], [19, 20],
      [5, 9], [9, 13], [13, 17],
    ];

    connections.forEach(([i, j]) => {
      const p1 = landmarks[i];
      const p2 = landmarks[j];
      ctx.beginPath();
      ctx.moveTo(p1.x * w, p1.y * h);
      ctx.lineTo(p2.x * w, p2.y * h);
      ctx.stroke();
    });

    landmarks.forEach((p) => {
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // Visual HUD Badge & Charging Ring centered squarely in the true center of the hand
    const knucklesCenterX = (landmarks[5].x + landmarks[9].x + landmarks[17].x) / 3;
    const knucklesCenterY = (landmarks[5].y + landmarks[9].y + landmarks[17].y) / 3;
    const cx = (knucklesCenterX * 0.75 + landmarks[0].x * 0.25) * w;
    const cy = (knucklesCenterY * 0.75 + landmarks[0].y * 0.25) * h;

    if (this.gestureCalibratedFlashTimer > 0) {
      ctx.save();
      ctx.strokeStyle = '#e8b84e';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(212, 160, 60, 0.25)';
      ctx.fill();

      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.fillStyle = '#e8b84e';
      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(212, 160, 60, 0.9)';
      ctx.shadowBlur = 8;
      ctx.fillText('LOCKED ✓', cx, cy - 32);
      if (this.canvasCtx) {
      this.canvasCtx.restore();
    }
    } else if (this.spidermanGestureProgress > 0) {
      const radius = 26;
      ctx.save();
      // Background arc track
      ctx.strokeStyle = 'rgba(212, 160, 60, 0.25)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Progress arc
      ctx.strokeStyle = '#e8b84e';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * this.spidermanGestureProgress);
      ctx.stroke();

      // Text badge
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillStyle = '#e8b84e';
      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(212, 160, 60, 0.9)';
      ctx.shadowBlur = 8;
      ctx.fillText(`LOCKING ${Math.round(this.spidermanGestureProgress * 100)}%`, cx, cy - 32);
      if (this.canvasCtx) {
      this.canvasCtx.restore();
    }
    }
    if (this.canvasCtx) {
      this.canvasCtx.restore();
    }
  }

  getTransform(dt = 0.016) {
    const isHandActive = this.controlMode === 'webcam' && (performance.now() - this.lastDetectedTime < 800);

    if (!isHandActive) {
      const mousePos = this.mouseTarget.clone();
      if (this.swingBoostTimer > 0) {
        this.swingBoostTimer -= dt;
        const forwardDir = this.playerRole === 'host' ? 0.38 : -0.38;
        mousePos.z += forwardDir * Math.sin((this.swingBoostTimer / 0.22) * Math.PI);
        const limits = this.playerRole === 'host' ? this.courtLimits.p1 : this.courtLimits.p2;
        mousePos.z = THREE.MathUtils.clamp(mousePos.z, limits.minZ, limits.maxZ);
      }
      this.targetPosition.copy(mousePos);

      // In mouse mode, subtle Y-axis tilt based on court X position
      const tiltX = (this.currentPosition.x / (TABLE_WIDTH * 0.82)) * 0.35;
      this.currentYaw = this.playerRole === 'client' ? -tiltX : tiltX;
      const mouseEuler = new THREE.Euler(
        0,
        (this.playerRole === 'client' ? Math.PI : 0) + this.currentYaw,
        0
      );
      this.targetQuaternion.setFromEuler(mouseEuler);
    }

    if (this.snapNextTransform) {
      this.currentPosition.copy(this.targetPosition);
      this.previousPosition.copy(this.targetPosition);
      this.currentQuaternion.copy(this.targetQuaternion);
      this.velocity.set(0, 0, 0);
      this.snapNextTransform = false;
    } else {
      this.previousPosition.copy(this.currentPosition);

      // Continuous exponential smoothing: bridges camera updates to silky 60/120 FPS display
      // Velocity-adaptive boost: scales smoothing dynamically by ratio-scaled hand speed & acceleration
      const distToTarget = this.currentPosition.distanceTo(this.targetPosition);
      const handSpeed = isHandActive ? this.measuredHandVelocity.length() : this.velocity.length();
      const velocityBoost = Math.min(5.0, 1.2 + distToTarget * 14.0 + handSpeed * 0.9);
      const effectiveSmoothSpeed = this.settings.smoothSpeed * velocityBoost;
      const smoothFactor = 1.0 - Math.exp(-effectiveSmoothSpeed * dt);
      if (smoothFactor > 0.96) {
        this.currentPosition.copy(this.targetPosition);
      } else {
        this.currentPosition.lerp(this.targetPosition, smoothFactor);
      }

      if (dt > 0.0001) {
        const instantVel = new THREE.Vector3().subVectors(this.currentPosition, this.previousPosition).divideScalar(dt);
        if (isHandActive && this.measuredHandVelocity.lengthSq() > instantVel.lengthSq()) {
          instantVel.lerp(this.measuredHandVelocity, 0.5);
        }
        this.velocity.lerp(instantVel, Math.min(1.0, 45.0 * dt));
      }

      this.currentQuaternion.slerp(this.targetQuaternion, Math.min(1.0, 40.0 * dt));
    }

    return {
      position: this.currentPosition,
      quaternion: this.currentQuaternion,
      velocity: this.velocity,
      yaw: this.currentYaw,
      isHandOpen: this.isHandOpen,
      justOpenedHand: this.justOpenedHand,
    };
  }
}
