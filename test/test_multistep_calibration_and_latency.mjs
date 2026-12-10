import assert from 'assert';
import * as THREE from 'three';

// Provide browser globals for headless test
const createMockParam = () => ({
  setValueAtTime: () => {},
  linearRampToValueAtTime: () => {},
  exponentialRampToValueAtTime: () => {},
});

globalThis.window = {
  AudioContext: class {
    createGain() { return { gain: createMockParam(), connect: () => {} }; }
    createOscillator() { return { type: '', frequency: createMockParam(), connect: () => {}, start: () => {}, stop: () => {} }; }
    createBiquadFilter() { return { type: '', frequency: createMockParam(), Q: createMockParam(), connect: () => {} }; }
    get destination() { return {}; }
    get currentTime() { return 0; }
    get state() { return 'running'; }
    resume() {}
  },
  innerWidth: 1920,
  innerHeight: 1080,
  location: { search: '' },
  addEventListener: () => {},
  removeEventListener: () => {},
};

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

import { AirHockeyPhysics } from '../src/physics/air_hockey_physics.js';
import { AirHockeyGame, AIR_HOCKEY_STATES } from '../src/game/air_hockey_game.js';
import { HandTracker, OneEuroFilter } from '../src/tracking/hand_tracker.js';
import { FaceTracker } from '../src/tracking/face_tracker.js';
import { CONTROL_ACTIONS, PACKET_TYPES } from '../src/network/multiplayer.js';

console.log('=== VERIFICATION TEST: MULTI-STEP CALIBRATION, LOW LATENCY & AIR HOCKEY SERVE ===\n');

// -----------------------------------------------------------------------------
// Test 1: Air Hockey Puck Starting Placement Towards Goal (Natural Serving Position)
// -----------------------------------------------------------------------------
console.log('--- Test 1: Air Hockey Puck Starting Position ---');
{
  const physics = new AirHockeyPhysics();
  const mockScene = {
    striker1: new THREE.Mesh(),
    striker2: new THREE.Mesh(),
    puck: new THREE.Mesh(),
    triggerImpact: () => {},
  };
  const game = new AirHockeyGame({
    scene: mockScene,
    physics,
    multiplayer: { role: 'host', isConnected: false },
  });

  game.restartMatch();

  const strikerZ = game.p1Pos.z;
  const puckState = physics.getPuckState();
  const puckZ = puckState.position.z;

  console.log(`  P1 Striker Pos Z: ${strikerZ.toFixed(3)} m (defensive serving zone near goal)`);
  console.log(`  Puck Pos Z:       ${puckZ.toFixed(3)} m`);

  // Goal is at -1.07m, midline is at 0.0m
  // Puck must be placed in defensive quarter towards the goal (Z <= -0.60m), not near midline (Z > -0.50m)
  assert(strikerZ <= -0.75, `Striker should start in natural defensive serving stance (Z <= -0.75m), got ${strikerZ}`);
  assert(puckZ <= -0.60, `Puck should start towards the goal in serving area (Z <= -0.60m), got ${puckZ}`);
  assert(puckZ > strikerZ, `Puck must be in front of striker towards opponent (+Z direction), got ${puckZ} vs ${strikerZ}`);
  assert.strictEqual(puckState.velocity.x, 0, 'Puck must be stationary at serve');
  assert.strictEqual(puckState.velocity.z, 0, 'Puck must be stationary at serve');

  // Test P2 serve placement
  game.resetPuckForServe(2);
  const p2StrikerZ = game.p2Pos.z;
  const p2PuckZ = physics.getPuckState().position.z;
  console.log(`  P2 Striker Pos Z: ${p2StrikerZ.toFixed(3)} m`);
  console.log(`  P2 Puck Pos Z:       ${p2PuckZ.toFixed(3)} m`);

  assert(p2StrikerZ >= 0.75, `P2 striker should start at Z >= 0.75m, got ${p2StrikerZ}`);
  assert(p2PuckZ >= 0.60, `P2 puck should start at Z >= 0.60m, got ${p2PuckZ}`);
  assert(p2PuckZ < p2StrikerZ, `P2 puck must be in front of P2 striker towards opponent (-Z direction), got ${p2PuckZ}`);

  console.log('✓ PASS: Air Hockey puck starts naturally towards the goal in proper serving position!\n');
}

// -----------------------------------------------------------------------------
// Test 2: Low-Latency Hand Tracking Response (Rapid Stroke Cutoff Scaling)
// -----------------------------------------------------------------------------
console.log('--- Test 2: Hand Tracking Latency & Velocity-Adaptive Response ---');
{
  const tracker = new HandTracker({
    onStatusChange: () => {},
    onCalibrationUpdate: () => {},
  });

  tracker.neutralHand = { x: 0.50, y: 0.50, depth: 0.20, yaw: 0 };
  tracker.isCalibrated = true;
  tracker.handDetected = true;
  tracker.lastDetectedTime = performance.now();

  // 1. At Rest: verify stationary hand does not jitter
  const initialX = tracker.xFilter.filter(0.50, 0.016);
  for (let i = 0; i < 20; i++) {
    tracker.xFilter.filter(0.50 + Math.sin(i) * 0.002, 0.016);
  }
  const restingFilteredX = tracker.xFilter.filter(0.50, 0.016);
  assert(Math.abs(restingFilteredX - 0.50) < 0.005, 'Resting hand filter must suppress sensor jitter');

  // 2. High-speed arm motion (moving from 0.50 to 0.85 in 5 camera frames = ~150ms)
  let lastFiltered = 0.50;
  for (let step = 1; step <= 5; step++) {
    const target = 0.50 + (step / 5) * 0.35;
    lastFiltered = tracker.xFilter.filter(target, 0.033);
  }
  const trackingLag = 0.85 - lastFiltered;
  console.log(`  Rapid Arm Swing Target: 0.850 | Filtered Result: ${lastFiltered.toFixed(3)} | Lag: ${(trackingLag * 100).toFixed(1)}%`);
  assert(trackingLag < 0.04, `Lag must be < 4% on fast arm swings with high beta OneEuroFilter, got ${(trackingLag * 100).toFixed(1)}%`);

  // 3. Velocity-adaptive getTransform smoothing response
  tracker.currentPosition.set(0, 0.82, -0.65);
  tracker.targetPosition.set(0.40, 0.82, -0.65); // Sudden target jump 40cm to the right
  tracker.velocity.set(2.0, 0, 0); // Fast arm speed

  const t1 = tracker.getTransform(0.016);
  const distanceMoved = t1.position.x;
  console.log(`  Display Frame 1 response to 0.40m jump: moved ${distanceMoved.toFixed(3)}m towards target`);
  assert(distanceMoved > 0.20, `Velocity-adaptive smoothing must close >50% of displacement in frame 1, got ${distanceMoved.toFixed(3)}m`);

  console.log('✓ PASS: Low-latency OneEuroFilter and velocity-adaptive smoothing eliminate movement sluggishness!\n');
}

// -----------------------------------------------------------------------------
// Test 3: Dynamic Reach Range Calibration & Court Limit Mapping
// -----------------------------------------------------------------------------
console.log('--- Test 3: Dynamic Reach Range Calibration & Proportional Mapping ---');
{
  const tracker = new HandTracker({
    onStatusChange: () => {},
    onCalibrationUpdate: () => {},
    gameMode: 'hockey',
  });

  tracker.neutralHand = { x: 0.50, y: 0.50, depth: 0.20, yaw: 0 };
  tracker.isCalibrated = true;
  tracker.controlMode = 'webcam';
  tracker.lastDetectedTime = performance.now();

  // Set calibrated comfortable reach limits:
  // e.g. player comfortably moves hand 18cm right (userX = 0.68) and 18cm left (userX = 0.32)
  tracker.setCustomReachLimits({
    left: -0.18,
    right: 0.18,
    forward: 0.15,
    backward: -0.10,
  });

  const customLimits = tracker.getCustomReachLimits();
  assert.strictEqual(customLimits.right, 0.18);
  assert.strictEqual(customLimits.left, -0.18);

  const courtLimits = tracker.courtLimits.p1;
  const courtHalfW = (courtLimits.maxX - courtLimits.minX) * 0.5;

  // Simulate hand at user's comfortable right extent (userX = 0.68, palmX = 0.32)
  const landmarksRight = Array.from({ length: 21 }, () => ({ x: 0.32, y: 0.50, z: 0 }));
  landmarksRight[0] = { x: 0.32, y: 0.50, z: 0 };
  landmarksRight[5] = { x: 0.32, y: 0.45, z: 0 };
  landmarksRight[9] = { x: 0.32, y: 0.44, z: 0 };
  landmarksRight[17] = { x: 0.32, y: 0.46, z: 0 };

  // Feed frame to tracker
  tracker.onMediaPipeResults({ multiHandLandmarks: [landmarksRight] });

  // In host view looking +Z, moving right moves to screen right (world negative X)
  console.log(`  Hand at calibrated comfortable Right: targetPosition.x = ${tracker.targetPosition.x.toFixed(3)} m (court limit = ${courtLimits.minX.toFixed(3)} m)`);
  assert(Math.abs(tracker.targetPosition.x - courtLimits.minX) < 0.05, 'Comfortable right hand reach must map directly to right court boundary');

  // Simulate hand at user's comfortable left extent (userX = 0.32, palmX = 0.68)
  const landmarksLeft = Array.from({ length: 21 }, () => ({ x: 0.68, y: 0.50, z: 0 }));
  landmarksLeft[0] = { x: 0.68, y: 0.50, z: 0 };
  landmarksLeft[5] = { x: 0.68, y: 0.45, z: 0 };
  landmarksLeft[9] = { x: 0.68, y: 0.44, z: 0 };
  landmarksLeft[17] = { x: 0.68, y: 0.46, z: 0 };

  tracker.onMediaPipeResults({ multiHandLandmarks: [landmarksLeft] });

  console.log(`  Hand at calibrated comfortable Left:  targetPosition.x = ${tracker.targetPosition.x.toFixed(3)} m (court limit = ${courtLimits.maxX.toFixed(3)} m)`);
  assert(Math.abs(tracker.targetPosition.x - courtLimits.maxX) < 0.05, 'Comfortable left hand reach must map directly to left court boundary');

  console.log('✓ PASS: Dynamic reach range successfully maps comfortable personal limits to full court bounds!\n');
}

// -----------------------------------------------------------------------------
// Test 4: Screen Gaze Calibration in FaceTracker
// -----------------------------------------------------------------------------
console.log('--- Test 4: Screen Gaze Calibration & Perspective Locking ---');
{
  const faceTracker = new FaceTracker();
  faceTracker.videoElement = { videoWidth: 1280, videoHeight: 720 };

  // Simulate player naturally looking down at the table on screen:
  // Head is pitched down / eye-nose triangle has slight natural offset
  const gazeBox = { xCenter: 0.50, yCenter: 0.56, width: 0.22, height: 0.22 };
  const gazeLandmarks = [
    { x: 0.44, y: 0.50 }, // right eye
    { x: 0.56, y: 0.50 }, // left eye
    { x: 0.50, y: 0.55 }, // nose
  ];

  for (let i = 0; i < 5; i++) {
    faceTracker.onDetectionResults({
      detections: [{
        boundingBox: gazeBox,
        landmarks: gazeLandmarks,
      }]
    }, 1000 + i * 33);
  }

  // Calibrate gaze center while looking at the screen focal point
  let gazeCalibratedFired = false;
  faceTracker.onGazeCalibrated = (data) => {
    gazeCalibratedFired = true;
    console.log(`  Locked Neutral Center: X=${data.neutralCenter.x.toFixed(3)}, Y=${data.neutralCenter.y.toFixed(3)}, Yaw=${data.neutralYaw.toFixed(4)} rad`);
  };

  const calibSuccess = faceTracker.calibrateGazeCenter();
  assert(calibSuccess, 'calibrateGazeCenter must return true');
  assert(gazeCalibratedFired, 'onGazeCalibrated callback must trigger');

  // With gaze center locked, continuing to look at table produces 0 yaw and 0 parallax offset
  const yaw = faceTracker.getYaw(0.016);
  const offset = faceTracker.getParallaxOffset(0.016);

  console.log(`  Resulting Parallax Offset while looking at table: (${offset.x.toFixed(4)}, ${offset.y.toFixed(4)}, ${offset.z.toFixed(4)})`);
  console.log(`  Resulting Head Yaw while looking at table: ${(yaw * 180 / Math.PI).toFixed(4)}°`);

  assert.strictEqual(offset.x, 0, 'Offset X must be exactly 0 at calibrated gaze baseline');
  assert.strictEqual(offset.y, 0, 'Offset Y must be exactly 0 at calibrated gaze baseline');
  assert.strictEqual(yaw, 0, 'Head yaw must be 0 when looking at the calibrated table area');

  console.log('✓ PASS: Screen gaze calibration locks table-viewing pose as the true neutral reference!\n');
}

// -----------------------------------------------------------------------------
// Test 5: Multiplayer Calibration Synchronization
// -----------------------------------------------------------------------------
console.log('--- Test 5: Multiplayer Calibration Synchronization Protocol ---');
{
  assert.strictEqual(CONTROL_ACTIONS.CALIB_STEP_DONE, 8.0, 'CALIB_STEP_DONE action code must be 8.0');
  assert.strictEqual(CONTROL_ACTIONS.CALIB_STEP_ADVANCE, 9.0, 'CALIB_STEP_ADVANCE action code must be 9.0');

  // Verify binary packing for control action
  const packet = new Float32Array(8);
  packet[0] = PACKET_TYPES.CONTROL;
  packet[1] = CONTROL_ACTIONS.CALIB_STEP_DONE;
  packet[2] = 2.0; // Step 2 (Screen Gaze) done

  assert.strictEqual(packet[0], 9.0);
  assert.strictEqual(packet[1], 8.0);
  assert.strictEqual(packet[2], 2.0);

  // Advance packet
  const advPacket = new Float32Array(8);
  advPacket[0] = PACKET_TYPES.CONTROL;
  advPacket[1] = CONTROL_ACTIONS.CALIB_STEP_ADVANCE;
  advPacket[2] = 3.0; // Advance to Step 3

  assert.strictEqual(advPacket[0], 9.0);
  assert.strictEqual(advPacket[1], 9.0);
  assert.strictEqual(advPacket[2], 3.0);

  console.log('✓ PASS: Multiplayer calibration control packets validated!\n');
}

// -----------------------------------------------------------------------------
// Test 6: StateController Multi-Step Calibration Wizard Lifecycle & Navigation
// -----------------------------------------------------------------------------
console.log('--- Test 6: StateController Multi-Step Wizard Lifecycle ---');
{
  // Minimal DOM mock for StateController
  const createMockElement = (id = '') => {
    const el = {
      id,
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {},
        contains: () => false,
      },
      style: {},
      textContent: '',
      className: '',
      setAttribute: () => {},
      getAttribute: () => '',
      addEventListener: () => {},
      querySelector: () => createMockElement(),
      querySelectorAll: () => [],
      getContext: () => ({
        clearRect: () => {},
        fillRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {},
        arc: () => {},
        fill: () => {},
        createRadialGradient: () => ({ addColorStop: () => {} }),
        fillText: () => {},
        setLineDash: () => {},
      }),
    };
    return el;
  };

  globalThis.document = {
    getElementById: (id) => createMockElement(id),
    querySelector: () => createMockElement(),
    querySelectorAll: () => [],
    body: createMockElement('body'),
  };

  const { StateController, APP_STATES } = await import('../src/ui/state_controller.js');

  let matchStarted = false;
  let sentControlPackets = [];

  const mockApp = {
    tracker: new HandTracker({ onStatusChange: () => {}, onCalibrationUpdate: () => {} }),
    faceTracker: new FaceTracker(),
    triggerFullCalibration: () => {},
    setGameMode: () => {},
    setBotDifficulty: () => {},
    multiplayer: {
      isConnected: true,
      role: 'host',
      sendControl: (action, p1, p2) => {
        sentControlPackets.push({ action, p1, p2 });
      },
    },
  };

  const sc = new StateController(mockApp);
  sc.matchMode = 'online';

  // Open multi-step calibration wizard
  sc.triggerCalibrationGate(() => {
    matchStarted = true;
  });

  assert.strictEqual(sc.currentCalibStep, 1, 'Wizard must start on Step 1 (Hand Alignment)');
  assert.strictEqual(sc.isCalibrating, true, 'isCalibrating must be true');

  // Complete Step 1 on local (Host)
  sc.localStepDone[1] = true;
  sc.advanceCalibrationStep(2);
  assert.strictEqual(sc.currentCalibStep, 2, 'Wizard must advance to Step 2 (Screen Gaze)');
  assert.strictEqual(sentControlPackets[0].action, CONTROL_ACTIONS.CALIB_STEP_ADVANCE);
  assert.strictEqual(sentControlPackets[0].p1, 2);

  // Opponent sends Step 2 Done
  sc.onRemoteCalibrationStepDone(2);
  assert.strictEqual(sc.remoteStepDone[2], true, 'Opponent Step 2 must be recorded done');

  // Local completes Step 2 and advances to Step 3
  sc.localStepDone[2] = true;
  sc.advanceCalibrationStep(3);
  assert.strictEqual(sc.currentCalibStep, 3, 'Wizard must advance to Step 3 (Reach Range Demo)');
  assert.strictEqual(sentControlPackets[1].action, CONTROL_ACTIONS.CALIB_STEP_ADVANCE);
  assert.strictEqual(sentControlPackets[1].p1, 3);

  // Both complete Step 3 -> Launch Arena
  sc.remoteStepDone[3] = true;
  sc.localStepDone[3] = true;
  sc.advanceCalibrationStep(4); // Advance beyond Step 3 triggers match start

  assert.strictEqual(sentControlPackets[2].action, CONTROL_ACTIONS.CALIB_STEP_ADVANCE);
  assert.strictEqual(sentControlPackets[2].p1, 4);
  assert.strictEqual(matchStarted, true, 'Match must successfully start when multi-step calibration completes');
  assert.strictEqual(sc.isCalibrating, false, 'isCalibrating must be false after match start');

  console.log('✓ PASS: StateController 3-step wizard progression & multiplayer sync verified!\n');
}

console.log('=== ALL MULTI-STEP CALIBRATION, LOW LATENCY & AIR HOCKEY SERVE TESTS PASSED! ===');
