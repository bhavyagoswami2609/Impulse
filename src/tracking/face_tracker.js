import * as THREE from 'three';
import { OneEuroFilter } from './hand_tracker.js';

/**
 * Dynamically loads MediaPipe FaceDetection onto the main window after Hands is initialized.
 * Ensures zero Emscripten collisions and seamless native WebGL GPU hardware acceleration.
 */
export async function ensureFaceDetectionLibrary() {
  if (typeof window === 'undefined') return false;
  if (typeof window.FaceDetection !== 'undefined') return true;

  return new Promise((resolve) => {
    const existing = document.querySelector('script[data-face-detect]');
    if (existing) {
      if (window.FaceDetection) return resolve(true);
      existing.addEventListener('load', () => resolve(true));
      existing.addEventListener('error', () => resolve(false));
      return;
    }

    const script = document.createElement('script');
    script.setAttribute('data-face-detect', 'true');
    script.src = 'https://cdn.jsdelivr.net/npm/@mediapipe/face_detection@0.4.1646425229/face_detection.js';
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve(true);
    script.onerror = () => {
      // Secondary fallback to unpkg
      const unpkgScript = document.createElement('script');
      unpkgScript.src = 'https://unpkg.com/@mediapipe/face_detection@0.4.1646425229/face_detection.js';
      unpkgScript.crossOrigin = 'anonymous';
      unpkgScript.onload = () => resolve(true);
      unpkgScript.onerror = () => resolve(false);
      document.head.appendChild(unpkgScript);
    };
    document.head.appendChild(script);
  });
}

/**
 * Legacy loader alias
 */
export async function getIsolatedFaceDetectionClass() {
  const ready = await ensureFaceDetectionLibrary();
  return (ready && typeof window !== 'undefined') ? window.FaceDetection : null;
}

/**
 * FaceTracker - Lightweight, 60fps head-tracking parallax engine for 3D holographic VR perspective.
 *
 * Uses MediaPipe FaceDetection (BlazeFace short-range, ~200KB model) to track head position in real time.
 * When the user moves their head left/right, up/down, or leans forward/back, calculates a silky-smooth
 * 3D camera parallax offset that gives the feeling of looking through a real physical window into the arena.
 */
export class FaceTracker {
  constructor(options = {}) {
    this.videoElement = options.videoElement || null;
    this.canvasElement = options.canvasElement || null;
    this.onStatusChange = options.onStatusChange || null;

    this.enabled = options.enabled !== undefined ? options.enabled : true;
    this.invertX = options.invertX !== undefined ? options.invertX : false; // Default unmirrored as requested
    this.aspectRatio = options.aspectRatio ?? null;
    this.isTracking = false;
    this.isStarting = false;
    this.lastDetectedTime = 0;

    // Adaptive OneEuroFilters for zero-jitter, low-latency head tracking
    this.filterX = new OneEuroFilter(0.40, 0.02, 1.0);
    this.filterY = new OneEuroFilter(0.40, 0.02, 1.0);
    this.filterZ = new OneEuroFilter(0.30, 0.015, 1.0);
    this.filterYaw = new OneEuroFilter(0.40, 0.025, 1.0); // Head Yaw rotation filter

    // 3D Parallax Offsets & Head Yaw (Three.js world units & radians)
    this.targetOffset = new THREE.Vector3(0, 0, 0);
    this.currentOffset = new THREE.Vector3(0, 0, 0);
    this.targetYaw = 0;
    this.currentYaw = 0;

    // Calibrated neutral center { x, y, size } and neutral yaw
    this.neutralCenter = null;
    this.neutralYaw = null;
    this.autoCalibrateCount = 0;
    this.autoCalibrateYawCount = 0;
    this.smoothedLandmarks = null;
    this.lastProcessTime = null;
    this.lastFilteredYaw = null;
    this.lastFilteredX = null;
    this.steadyFrames = 0;
    this.lastDeltaYaw = 0;
    this.lastValidRaw = null;
    this.lastValidYaw = null;
    this.lastValidYawTime = 0;

    // Parallax Sensitivity Gains & Clamps (Tuned for realistic, organic, fluid head rotation)
    this.gainX = options.gainX ?? 0.50;    // Subtle lateral parallax shift
    this.gainY = options.gainY ?? 0.32;    // Subtle vertical parallax elevation
    this.gainZ = options.gainZ ?? 0.40;    // Subtle depth zoom
    this.gainYaw = options.gainYaw ?? 0.48; // Natural, responsive head yaw rotation (turns with physical gaze)

    this.maxOffsetX = options.maxOffsetX ?? 0.16; // Max 16cm lateral shift
    this.maxOffsetY = options.maxOffsetY ?? 0.08; // Max 8cm vertical shift
    this.maxOffsetZ = options.maxOffsetZ ?? 0.10; // Max 10cm depth shift
    this.maxYaw = options.maxYaw ?? 0.18;         // Max ~10.5 degrees rotation
    this.yawDeadband = options.yawDeadband ?? 0.020; // S-curve deadband to absorb physiological tremors
    this.parallaxDeadband = options.parallaxDeadband ?? 0.012; // Deadband for position shifts

    // MediaPipe FaceDetection instance
    this.faceDetection = null;
    this.isProcessing = false;
    this.lastFrameTime = 0;
    this.frameIntervalMs = 60; // ~16 FPS detection for silky head tracking without contending with hand tracker

    // Video frame callback handle
    this.frameCallbackId = null;
    this.frameAnimId = null;

    // Raw detected face for PIP HUD visualization
    this.latestFaceBox = null;
    this.latestLandmarks = null;
    this.faceDetected = false;

    // Mouse fallback parallax when webcam is off
    this.mouseNormalized = { x: 0, y: 0 };
    this.useMouseFallback = true;
    this.onGazeCalibrated = options.onGazeCalibrated || null;
    this.bindMouseFallback();
  }

  bindMouseFallback() {
    if (typeof window === 'undefined') return;
    window.addEventListener('mousemove', (e) => {
      // Normalized from -1 to +1 relative to screen center
      this.mouseNormalized.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.mouseNormalized.y = -(e.clientY / window.innerHeight) * 2 + 1;
    });
  }

  /**
   * Toggle Face Tracking ON / OFF.
   * @returns {Promise<boolean>} New enabled state
   */
  async toggle() {
    if (this.enabled) {
      this.disable();
      return false;
    } else {
      return await this.enable();
    }
  }

  /**
   * Enable Face Tracking.
   */
  async enable() {
    this.enabled = true;
    this.neutralCenter = null;
    this.neutralYaw = null;
    this.autoCalibrateCount = 0;
    this.autoCalibrateYawCount = 0;
    this.smoothedLandmarks = null;
    this.lastProcessTime = null;
    this.lastFilteredYaw = null;
    this.lastFilteredX = null;
    this.steadyFrames = 0;
    this.lastDeltaYaw = 0;
    this.lastValidRaw = null;
    this.lastValidYaw = null;
    this.lastValidYawTime = 0;
    this.filterX = new OneEuroFilter(0.40, 0.02, 1.0);
    this.filterY = new OneEuroFilter(0.40, 0.02, 1.0);
    this.filterZ = new OneEuroFilter(0.30, 0.015, 1.0);
    this.filterYaw = new OneEuroFilter(0.40, 0.025, 1.0);

    if (this.onStatusChange) {
      this.onStatusChange({ enabled: true, tracking: this.isTracking });
    }

    if (this.videoElement && this.videoElement.srcObject) {
      await this.startTracking();
    } else {
      this.useMouseFallback = true;
    }

    return true;
  }

  /**
   * Disable Face Tracking.
   */
  disable() {
    this.enabled = false;
    this.stopTracking();
    this.targetOffset.set(0, 0, 0);
    this.targetYaw = 0;
    this.latestFaceBox = null;
    this.latestLandmarks = null;
    this.faceDetected = false;
    this.smoothedLandmarks = null;
    this.lastValidRaw = null;
    this.lastValidYaw = null;
    this.lastValidYawTime = 0;
    this.neutralCenter = null;
    this.neutralYaw = null;
    this.autoCalibrateCount = 0;
    this.autoCalibrateYawCount = 0;
    this.lastProcessTime = null;
    this.lastFilteredYaw = null;
    this.lastFilteredX = null;
    this.steadyFrames = 0;
    this.lastDeltaYaw = 0;
    this.lastValidRaw = null;
    this.lastValidYaw = null;
    this.lastValidYawTime = 0;

    if (this.onStatusChange) {
      this.onStatusChange({ enabled: false, tracking: false });
    }
  }

  /**
   * Start MediaPipe FaceDetection inference loop.
   */
  async startTracking() {
    if (!this.enabled || this.isTracking || this.isStarting) return;
    this.isStarting = true;

    try {
      const ready = await ensureFaceDetectionLibrary();
      if (!ready || typeof window.FaceDetection === 'undefined') {
        console.warn('MediaPipe FaceDetection library could not be loaded, using mouse fallback');
        this.useMouseFallback = true;
        this.isStarting = false;
        return;
      }

      if (!this.faceDetection) {
        this.faceDetection = new window.FaceDetection({
          locateFile: (file) => {
            return `https://cdn.jsdelivr.net/npm/@mediapipe/face_detection@0.4.1646425229/${file}`;
          },
        });

        await this.faceDetection.setOptions({
          model: 'short', // 0-2m desktop distance
          minDetectionConfidence: 0.5,
        });

        this.faceDetection.onResults(this.onDetectionResults.bind(this));
      }

      this.isTracking = true;
      this.isStarting = false;
      this.useMouseFallback = false;
      this.startProcessingLoop();

      if (this.onStatusChange) {
        this.onStatusChange({ enabled: true, tracking: true });
      }
    } catch (err) {
      console.warn('FaceTracker startTracking error:', err);
      this.isStarting = false;
      this.useMouseFallback = true;
    }
  }

  /**
   * Stop MediaPipe FaceDetection inference loop.
   */
  stopTracking() {
    this.isTracking = false;
    this.isStarting = false;
    this.stopProcessingLoop();
  }

  startProcessingLoop() {
    this.stopProcessingLoop();

    let isProcessing = false;
    const processFrame = async () => {
      if (!this.enabled || !this.isTracking) return;

      const now = performance.now();
      const isReady = this.videoElement && (this.videoElement.readyState >= 2 || (this.videoElement.videoWidth > 0 && !this.videoElement.paused));
      if (
        isReady &&
        this.videoElement.videoWidth > 0 &&
        now - this.lastFrameTime >= this.frameIntervalMs
      ) {
        if (!isProcessing && this.faceDetection) {
          isProcessing = true;
          this.lastFrameTime = now;
          try {
            // Downscale camera input for fast face detection using detached DOM canvas
            // Maintain exact aspect ratio to prevent squashing or distorting facial geometry
            const vw = this.videoElement.videoWidth || 320;
            const vh = this.videoElement.videoHeight || 240;
            const targetW = 320;
            const targetH = Math.max(120, Math.round(320 * (vh / vw)));

            if (!this.inferenceCanvas && typeof document !== 'undefined') {
              this.inferenceCanvas = document.createElement('canvas');
              this.inferenceCanvas.width = targetW;
              this.inferenceCanvas.height = targetH;
              this.inferenceCtx = this.inferenceCanvas.getContext('2d', { willReadFrequently: true });
            } else if (this.inferenceCanvas && (this.inferenceCanvas.width !== targetW || this.inferenceCanvas.height !== targetH)) {
              this.inferenceCanvas.width = targetW;
              this.inferenceCanvas.height = targetH;
            }

            let sent = false;
            if (this.inferenceCtx && this.inferenceCanvas && !this.disableInferenceCanvas) {
              try {
                this.inferenceCtx.drawImage(this.videoElement, 0, 0, targetW, targetH);
                await this.faceDetection.send({ image: this.inferenceCanvas });
                sent = true;
              } catch (canvasErr) {
                console.warn('Face canvas send failed, switching to direct videoElement:', canvasErr);
                this.disableInferenceCanvas = true;
              }
            }

            if (!sent) {
              await this.faceDetection.send({ image: this.videoElement });
            }
          } catch (err) {
            console.warn('Face tracking frame send error:', err);
          } finally {
            isProcessing = false;
          }
        }
      }

      if (this.enabled && this.isTracking) {
        this.frameAnimId = requestAnimationFrame(processFrame);
      }
    };

    this.frameAnimId = requestAnimationFrame(processFrame);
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

  /**
   * Helper to determine camera stream aspect ratio for isotropic projection
   */
  getAspectRatio() {
    if (this.videoElement && this.videoElement.videoWidth > 0 && this.videoElement.videoHeight > 0) {
      return this.videoElement.videoWidth / this.videoElement.videoHeight;
    }
    if (this.canvasElement && this.canvasElement.width > 0 && this.canvasElement.height > 0) {
      return this.canvasElement.width / this.canvasElement.height;
    }
    return this.aspectRatio || 1.0;
  }

  /**
   * Calculates head yaw angle from facial triangle landmarks in isotropic space.
   *
   * By transforming normalized [0, 1] landmark coordinates into an isotropic physical
   * metric space (scaled by aspect ratio W/H), the eye-axis projection becomes mathematically
   * invariant to head roll tilt, ensuring zero false yaw when staring straight even if the head
   * has natural ear-to-shoulder tilt or the webcam is angled.
   */
  calculateRawYaw(rightEye, leftEye, nose, aspect = 1.0) {
    const rX = rightEye.x * aspect;
    const rY = rightEye.y;
    const lX = leftEye.x * aspect;
    const lY = leftEye.y;
    const nX = nose.x * aspect;
    const nY = nose.y;

    const eyeVecX = lX - rX;
    const eyeVecY = lY - rY;
    const eyeDist = Math.max(0.015, Math.hypot(eyeVecX, eyeVecY));

    const uX = eyeVecX / eyeDist;
    const uY = eyeVecY / eyeDist;

    const midEyeX = (rX + lX) / 2;
    const midEyeY = (rY + lY) / 2;
    const noseVecX = nX - midEyeX;
    const noseVecY = nY - midEyeY;

    // Projected displacement along the eye axis
    const projectedDisplacement = -(noseVecX * uX + noseVecY * uY);
    return projectedDisplacement / (eyeDist * 0.52);
  }

  /**
   * Process MediaPipe FaceDetection results.
   */
  onDetectionResults(results, timestamp = null) {
    if (!this.enabled) return;

    const now = typeof timestamp === 'number' ? timestamp : performance.now();
    if (results.detections && results.detections.length > 0) {
      // Pick the primary face (detection with largest bounding box or highest confidence)
      const det = results.detections[0];
      const box = det.boundingBox; // { xCenter, yCenter, width, height }
      const landmarks = det.landmarks || []; // 6 keypoints: right eye, left eye, nose, mouth...

      this.latestFaceBox = box;
      this.latestLandmarks = landmarks;
      this.faceDetected = true;
      this.lastDetectedTime = now;
      this.useMouseFallback = false;

      // Horizontal head position:
      // In unmirrored camera feed, when user physically moves head RIGHT,
      // face moves towards the camera's LEFT (box.xCenter decreases towards 0.0).
      // In Three.js host view (camera looking along +Z), screen right is world -X.
      // Therefore, rawX = box.xCenter (decreasing) produces negative deltaX, which shifts camera to world -X (SCREEN RIGHT).
      const rawX = this.invertX ? (1.0 - box.xCenter) : box.xCenter;
      // In camera feed, Y=0 is top, Y=1 is bottom; moving head UP should be positive
      const rawY = 1.0 - box.yCenter;
      // Box width / eye distance represents depth (closer = larger box)
      const rawSize = box.width;

      // Occlusion / Hand-in-front-of-camera glitch guard:
      // Reject implausible single-frame jumps in face box position or scale
      if (this.lastValidRaw && (now - this.lastValidRaw.time) < 300) {
        const jumpX = Math.abs(rawX - this.lastValidRaw.x);
        const jumpY = Math.abs(rawY - this.lastValidRaw.y);
        const jumpSize = Math.abs(rawSize - this.lastValidRaw.size);
        const maxSizeJump = Math.max(0.06, this.lastValidRaw.size * 0.40);
        if (jumpX > 0.14 || jumpY > 0.14 || jumpSize > maxSizeJump) {
          return;
        }
      }
      if (this.neutralCenter && this.autoCalibrateCount >= 20) {
        if (rawSize < this.neutralCenter.size * 0.40 || rawSize > this.neutralCenter.size * 2.2) {
          return;
        }
      }
      this.lastValidRaw = { x: rawX, y: rawY, size: rawSize, time: now };

      // Filter signals with rock-solid low-frequency cutoff
      const filteredX = this.filterX.filter(rawX, now);
      const filteredY = this.filterY.filter(rawY, now);
      const filteredSize = this.filterZ.filter(rawSize, now);

      const dtSec = THREE.MathUtils.clamp((now - (this.lastProcessTime || now)) / 1000, 0.001, 0.1);
      const posVel = this.lastFilteredX !== null ? Math.abs(filteredX - this.lastFilteredX) / dtSec : 0;
      this.lastFilteredX = filteredX;

      // Auto-calibrate neutral center on first stable frames
      if (this.autoCalibrateCount < 20) {
        if (!this.neutralCenter) {
          this.neutralCenter = { x: filteredX, y: filteredY, size: filteredSize };
        } else {
          const alpha = 0.25;
          this.neutralCenter.x = this.neutralCenter.x * (1 - alpha) + filteredX * alpha;
          this.neutralCenter.y = this.neutralCenter.y * (1 - alpha) + filteredY * alpha;
          this.neutralCenter.size = this.neutralCenter.size * (1 - alpha) + filteredSize * alpha;
        }
        this.autoCalibrateCount++;
      } else {
        // Continuous gentle resting recentering for lateral position:
        // If user is resting relatively steady near center, gently adapt to prevent drift
        const rawDx = filteredX - this.neutralCenter.x;
        const rawDy = filteredY - this.neutralCenter.y;
        if (posVel < 0.04 && Math.abs(rawDx) < 0.06 && Math.abs(rawDy) < 0.05) {
          const posLeak = 1.0 - Math.exp(-dtSec * 0.40);
          this.neutralCenter.x += rawDx * posLeak;
          this.neutralCenter.y += rawDy * posLeak;
        }
      }

      // Delta relative to neutral center with smoothstep deadband
      const rawDx = filteredX - this.neutralCenter.x;
      const rawDy = filteredY - this.neutralCenter.y;
      const rawDsize = filteredSize - this.neutralCenter.size;

      const applySmoothDeadband = (value, deadband, rampWidth = 0.025) => {
        const absVal = Math.abs(value);
        if (absVal <= deadband) return 0;
        const excess = absVal - deadband;
        const t = Math.min(1.0, excess / rampWidth);
        const smoothFactor = t * t * (3.0 - 2.0 * t);
        return Math.sign(value) * excess * smoothFactor;
      };

      const cleanDx = applySmoothDeadband(rawDx, this.parallaxDeadband, 0.025);
      const cleanDy = applySmoothDeadband(rawDy, this.parallaxDeadband, 0.025);
      const cleanDsize = applySmoothDeadband(rawDsize, this.parallaxDeadband, 0.025);

      // Map to 3D world parallax offsets with sensible clamps
      const offsetX = THREE.MathUtils.clamp(cleanDx * this.gainX, -this.maxOffsetX, this.maxOffsetX);
      const offsetY = THREE.MathUtils.clamp(cleanDy * this.gainY, -this.maxOffsetY, this.maxOffsetY);
      const offsetZ = THREE.MathUtils.clamp(cleanDsize * this.gainZ, -this.maxOffsetZ, this.maxOffsetZ);

      this.targetOffset.set(offsetX, offsetY, offsetZ);

      // Head Yaw Rotation (Looking Left vs Looking Right around vertical Y-axis)
      // Uses the rigid eye-nose facial triangle in isotropic metric space
      if (landmarks && landmarks.length >= 3) {
        const rightEye = landmarks[0];
        const leftEye = landmarks[1];
        const nose = landmarks[2];

        // Temporal landmark smoothing to eliminate detection micro-jitter at the source
        if (!this.smoothedLandmarks) {
          this.smoothedLandmarks = {
            rightEye: { x: rightEye.x, y: rightEye.y },
            leftEye: { x: leftEye.x, y: leftEye.y },
            nose: { x: nose.x, y: nose.y },
          };
        } else {
          const kAlpha = 0.65;
          this.smoothedLandmarks.rightEye.x += (rightEye.x - this.smoothedLandmarks.rightEye.x) * kAlpha;
          this.smoothedLandmarks.rightEye.y += (rightEye.y - this.smoothedLandmarks.rightEye.y) * kAlpha;
          this.smoothedLandmarks.leftEye.x += (leftEye.x - this.smoothedLandmarks.leftEye.x) * kAlpha;
          this.smoothedLandmarks.leftEye.y += (leftEye.y - this.smoothedLandmarks.leftEye.y) * kAlpha;
          this.smoothedLandmarks.nose.x += (nose.x - this.smoothedLandmarks.nose.x) * kAlpha;
          this.smoothedLandmarks.nose.y += (nose.y - this.smoothedLandmarks.nose.y) * kAlpha;
        }

        const aspect = this.getAspectRatio();
        let rawYaw = this.calculateRawYaw(
          this.smoothedLandmarks.rightEye,
          this.smoothedLandmarks.leftEye,
          this.smoothedLandmarks.nose,
          aspect
        );

        if (this.invertX) {
          rawYaw = -rawYaw;
        }

        // Reject single-frame yaw spikes caused by partial hand occlusion of eye/nose landmarks
        if (this.lastValidYaw !== null && (now - this.lastValidYawTime) < 300 && Math.abs(rawYaw - this.lastValidYaw) > 0.45) {
          return;
        }
        this.lastValidYaw = rawYaw;
        this.lastValidYawTime = now;

        const filteredYaw = this.filterYaw.filter(rawYaw, now);

        const yawVel = this.lastFilteredYaw !== null ? Math.abs(filteredYaw - this.lastFilteredYaw) / dtSec : 0;
        this.lastFilteredYaw = filteredYaw;

        if (yawVel < 0.05) {
          this.steadyFrames = (this.steadyFrames || 0) + 1;
        } else {
          this.steadyFrames = 0;
        }

        if (this.autoCalibrateYawCount < 20) {
          if (this.neutralYaw === null) {
            this.neutralYaw = filteredYaw;
          } else {
            const alpha = 0.25;
            this.neutralYaw = this.neutralYaw * (1 - alpha) + filteredYaw * alpha;
          }
          this.autoCalibrateYawCount++;
        } else {
          // Continuous gentle resting recentering:
          // When head is relatively steady and close to neutral (<= 0.08 rad, ~4.5°),
          // gently adapt neutral center towards resting pose.
          // If the user actively turns their head (> 0.08 rad or fast movement), no adaptation occurs.
          const currentDelta = filteredYaw - (this.neutralYaw ?? filteredYaw);
          if (this.steadyFrames >= 4 && Math.abs(currentDelta) <= 0.08) {
            const leakRate = 1.0 - Math.exp(-dtSec * 1.0);
            this.neutralYaw += currentDelta * leakRate;
          }
        }
        this.lastProcessTime = now;

        const deltaYaw = filteredYaw - (this.neutralYaw ?? filteredYaw);

        // Smooth Hermite cubic deadband: zero micro-tremors when steady, smooth organic ramp when turning
        const absDelta = Math.abs(deltaYaw);
        if (absDelta <= this.yawDeadband) {
          this.targetYaw = 0;
        } else {
          const excess = absDelta - this.yawDeadband;
          const t = Math.min(1.0, excess / 0.035);
          const smoothFactor = t * t * (3.0 - 2.0 * t);
          const scaled = excess * smoothFactor * this.gainYaw;
          this.targetYaw = Math.sign(deltaYaw) * THREE.MathUtils.clamp(scaled, 0, this.maxYaw);
        }
      }
    } else {
      // If no face detected for > 1200ms (e.g. prolonged absence, not brief hand occlusion), gently return to neutral
      if (now - this.lastDetectedTime > 1200) {
        this.faceDetected = false;
        this.targetOffset.set(0, 0, 0);
        this.targetYaw = 0;
        this.smoothedLandmarks = null;
        this.lastValidRaw = null;
        this.lastValidYaw = null;
      }
    }
  }

  /**
   * Locks the user's current head position as the neutral center (calibration).
   */
  setNeutralCenter() {
    this.smoothedLandmarks = null;

    if (this.latestFaceBox) {
      const rawX = this.invertX ? (1.0 - this.latestFaceBox.xCenter) : this.latestFaceBox.xCenter;
      const rawY = 1.0 - this.latestFaceBox.yCenter;
      const rawSize = this.latestFaceBox.width;

      this.neutralCenter = {
        x: (this.filterX && this.filterX.prevX !== null) ? this.filterX.prevX : rawX,
        y: (this.filterY && this.filterY.prevX !== null) ? this.filterY.prevX : rawY,
        size: (this.filterZ && this.filterZ.prevX !== null) ? this.filterZ.prevX : rawSize,
      };

      if (this.latestLandmarks && this.latestLandmarks.length >= 3) {
        const aspect = this.getAspectRatio();
        let rawYaw = this.calculateRawYaw(
          this.latestLandmarks[0],
          this.latestLandmarks[1],
          this.latestLandmarks[2],
          aspect
        );
        if (this.invertX) rawYaw = -rawYaw;
        this.neutralYaw = (this.filterYaw && this.filterYaw.prevX !== null) ? this.filterYaw.prevX : rawYaw;
      } else {
        this.neutralYaw = (this.filterYaw && this.filterYaw.prevX !== null) ? this.filterYaw.prevX : 0;
      }

      this.autoCalibrateCount = 30; // Lock calibration
      this.autoCalibrateYawCount = 30;
      this.targetOffset.set(0, 0, 0);
      this.currentOffset.set(0, 0, 0);
      this.targetYaw = 0;
      this.currentYaw = 0;
      return true;
    } else {
      // Pending calibration: zero offsets and lock the next detected frame
      this.neutralCenter = null;
      this.neutralYaw = null;
      this.autoCalibrateCount = 0;
      this.autoCalibrateYawCount = 0;
      this.targetOffset.set(0, 0, 0);
      this.currentOffset.set(0, 0, 0);
      this.targetYaw = 0;
      this.currentYaw = 0;
      this.mouseNormalized = { x: 0, y: 0 };
      return true;
    }
  }

  /**
   * Calibrates gaze center when player is looking at the screen focal point.
   * Locks current head pose (both translation and yaw orientation) so that
   * naturally looking down at the screen table produces 0 yaw and 0 parallax offset.
   */
  calibrateGazeCenter() {
    const success = this.setNeutralCenter();
    if (this.onGazeCalibrated) {
      this.onGazeCalibrated({
        neutralCenter: this.neutralCenter,
        neutralYaw: this.neutralYaw,
      });
    }
    return success;
  }

  /**
   * Returns the current smoothed Head Yaw angle in radians around the Y-axis.
   * Positive = Looking Right (Unmirrored, screen moves right)
   * Negative = Looking Left (Unmirrored, screen moves left)
   * Smoothly returns to 0 when disabled.
   *
   * @param {number} deltaTime Frame delta in seconds
   * @returns {number} Head yaw angle in radians
   */
  getYaw(deltaTime) {
    const dt = Math.max(0.001, Math.min(deltaTime, 0.05));

    if (!this.enabled) {
      const blend = 1.0 - Math.exp(-dt * 8.0);
      this.currentYaw += (0 - this.currentYaw) * blend;
      return this.currentYaw;
    }

    if (this.useMouseFallback && !this.isTracking) {
      // Mouse fallback: moving mouse right rotates view right (+yaw), left rotates left (-yaw)
      const mouseFactor = this.invertX ? -0.22 : 0.22;
      this.targetYaw = THREE.MathUtils.clamp(this.mouseNormalized.x * mouseFactor, -this.maxYaw, this.maxYaw);
    }

    // Smooth critically damped exponential tracking
    const blend = 1.0 - Math.exp(-dt * 7.5);
    this.currentYaw += (this.targetYaw - this.currentYaw) * blend;
    return this.currentYaw;
  }

  /**
   * Returns the current smoothed 3D parallax offset vector.
   * Smoothly interpolates to (0, 0, 0) when disabled.
   *
   * @param {number} deltaTime Frame delta in seconds
   * @returns {THREE.Vector3} Parallax offset in world units
   */
  getParallaxOffset(deltaTime) {
    const dt = Math.max(0.001, Math.min(deltaTime, 0.05));

    if (!this.enabled) {
      const blend = 1.0 - Math.exp(-dt * 8.0);
      this.currentOffset.lerp(new THREE.Vector3(0, 0, 0), blend);
      return this.currentOffset;
    }

    if (this.useMouseFallback && !this.isTracking) {
      // Mouse fallback: moving mouse right shifts camera right (world -X for host view)
      const mouseFactor = this.invertX ? 0.22 : -0.22;
      const mouseX = THREE.MathUtils.clamp(this.mouseNormalized.x * mouseFactor, -this.maxOffsetX, this.maxOffsetX);
      const mouseY = THREE.MathUtils.clamp(this.mouseNormalized.y * 0.14, -this.maxOffsetY, this.maxOffsetY);
      this.targetOffset.set(mouseX, mouseY, 0);
    }

    // Smooth critically damped exponential damping
    const blend = 1.0 - Math.exp(-dt * 7.5);
    this.currentOffset.x += (this.targetOffset.x - this.currentOffset.x) * blend;
    this.currentOffset.y += (this.targetOffset.y - this.currentOffset.y) * blend;
    this.currentOffset.z += (this.targetOffset.z - this.currentOffset.z) * blend;

    return this.currentOffset;
  }

  /**
   * Renders the holographic face tracker HUD onto the PIP canvas.
   *
   * @param {CanvasRenderingContext2D} ctx PIP canvas 2D context
   * @param {number} width Canvas width
   * @param {number} height Canvas height
   */
  drawPIPOverlay(ctx, width, height) {
    if (!this.enabled || !this.faceDetected || !this.latestFaceBox) return;

    const box = this.latestFaceBox;
    // Bounding box matching PIP canvas coordinates
    const x = (box.xCenter - box.width / 2) * width;
    const y = (box.yCenter - box.height / 2) * height;
    const w = box.width * width;
    const h = box.height * height;

    ctx.save();

    // 1. Futuristic corner brackets
    ctx.strokeStyle = '#00e5ff';
    ctx.lineWidth = 2.0;
    ctx.shadowColor = '#00d4ff';
    ctx.shadowBlur = 6;

    const cornerLen = Math.min(w, h) * 0.22;

    // Top-Left
    ctx.beginPath();
    ctx.moveTo(x, y + cornerLen);
    ctx.lineTo(x, y);
    ctx.lineTo(x + cornerLen, y);
    ctx.stroke();

    // Top-Right
    ctx.beginPath();
    ctx.moveTo(x + w - cornerLen, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y + cornerLen);
    ctx.stroke();

    // Bottom-Left
    ctx.beginPath();
    ctx.moveTo(x, y + h - cornerLen);
    ctx.lineTo(x, y + h);
    ctx.lineTo(x + cornerLen, y + h);
    ctx.stroke();

    // Bottom-Right
    ctx.beginPath();
    ctx.moveTo(x + w - cornerLen, y + h);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x + w, y + h - cornerLen);
    ctx.stroke();

    // 2. Center Crosshairs on Nose / Eyes
    if (this.latestLandmarks && this.latestLandmarks.length >= 3) {
      const nose = this.latestLandmarks[2];
      const nx = nose.x * width;
      const ny = nose.y * height;

      ctx.strokeStyle = 'rgba(0, 229, 255, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(nx, ny, 3.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(nx - 7, ny);
      ctx.lineTo(nx + 7, ny);
      ctx.moveTo(nx, ny - 7);
      ctx.lineTo(nx, ny + 7);
      ctx.stroke();
    }

    // 3. Holographic Label
    ctx.fillStyle = '#00e5ff';
    ctx.font = 'bold 9px "Segoe UI", Arial, sans-serif';
    ctx.shadowBlur = 4;
    ctx.fillText('HEAD TRACKED', x + 4, y - 6);

    // 4. Subtle Real-Time Head Rotation (Yaw) Indicator
    if (Math.abs(this.currentYaw) > 0.05) {
      const deg = Math.round(THREE.MathUtils.radToDeg(this.currentYaw));
      const dirText = deg > 0 ? 'LOOKING RIGHT ▶' : '◀ LOOKING LEFT';
      ctx.fillStyle = 'rgba(0, 229, 255, 0.9)';
      ctx.font = 'bold 8.5px "Segoe UI", Arial, sans-serif';
      ctx.fillText(`${dirText} (${Math.abs(deg)}°)`, x + 4, y + h + 13);
    }

    ctx.restore();
  }
}
