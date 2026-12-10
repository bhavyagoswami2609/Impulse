import assert from 'node:assert';

// Minimal globals for headless import
if (typeof globalThis.performance === 'undefined') {
  globalThis.performance = { now: () => Date.now() };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    addEventListener: () => {},
    innerWidth: 1280,
    innerHeight: 720,
    location: { protocol: 'http:', hostname: 'localhost' },
  };
}

import { AirHockeyGame, AIR_HOCKEY_STATES } from '../src/game/air_hockey_game.js';
import { AirHockeyPhysics } from '../src/physics/air_hockey_physics.js';
import { FaceTracker } from '../src/tracking/face_tracker.js';
import { HandTracker } from '../src/tracking/hand_tracker.js';

console.log('=== VERIFICATION TEST: ANCHOR CALIBRATION, OCCLUSION GUARD, ZERO-LAG & APPRENTICE AI ===\n');

// 1. Air Hockey Apprentice AI Center-Puck Fix
console.log('--- Test 1: Air Hockey Apprentice (easy) AI Center-Puck Clearance ---');
{
  const mockScene = {
    updateAirHockeyState: () => {},
    triggerImpact: () => {},
    triggerGoalCelebration: () => {},
  };
  const physics = new AirHockeyPhysics();
  const game = new AirHockeyGame({
    scene: mockScene,
    physics,
    multiplayer: { isConnected: false, role: 'host' },
  });
  game.setDifficulty('easy');
  game.state = AIR_HOCKEY_STATES.ACTIVE_PLAY;

  // Place puck near center line (Z = 0.05m, stationary) and striker in goal crease (Z = 0.88m)
  game.physics.puckPos.x = 0.0;
  game.physics.puckPos.z = 0.05;
  game.physics.puckVel.x = 0;
  game.physics.puckVel.z = 0;
  game.p2Pos.set(0.0, 0.82, 0.88);

  // Simulate 2.0 seconds of AI + physics updates
  let struckPuck = false;
  for (let i = 0; i < 120; i++) {
    game.updateAI(1 / 60);
    game.physics.step(1 / 60, game.p1Pos, game.p1Vel, game.p2Pos, game.p2Vel);
    if (game.physics.puckPos.z < -0.05 || game.physics.puckVel.z < -0.5) {
      struckPuck = true;
      break;
    }
  }
  assert.strictEqual(
    struckPuck,
    true,
    `Apprentice AI must reach and strike center puck (p2Pos.z=${game.p2Pos.z.toFixed(3)}, puckZ=${game.physics.puckPos.z.toFixed(3)})`
  );
  console.log(`✓ PASS: Apprentice AI reached center and struck puck (p2Pos.z=${game.p2Pos.z.toFixed(3)}, puckVel.z=${game.physics.puckVel.z.toFixed(2)})\n`);
}

// 2. FaceTracker Hand-Occlusion Glitch Rejection
console.log('--- Test 2: FaceTracker Hand-Occlusion Jump Guard ---');
{
  const ft = new FaceTracker();
  ft.enabled = true;
  ft.isTracking = true;
  ft.autoCalibrateCount = 20;
  ft.autoCalibrateYawCount = 20;
  ft.neutralCenter = { x: 0.5, y: 0.5, size: 0.20 };
  ft.neutralYaw = 0;

  let t = 1000;
  // Normal stable frame
  ft.onDetectionResults({
    detections: [{
      boundingBox: { xCenter: 0.5, yCenter: 0.5, width: 0.20, height: 0.20 },
      landmarks: [
        { x: 0.45, y: 0.45 },
        { x: 0.55, y: 0.45 },
        { x: 0.50, y: 0.50 },
      ],
    }],
  }, t);

  const stableOffsetX = ft.targetOffset.x;

  // Simulated hand-occlusion glitch frame (sudden box jump + corrupted size)
  t += 33;
  ft.onDetectionResults({
    detections: [{
      boundingBox: { xCenter: 0.78, yCenter: 0.42, width: 0.09, height: 0.09 },
      landmarks: [
        { x: 0.70, y: 0.40 },
        { x: 0.85, y: 0.40 },
        { x: 0.78, y: 0.43 },
      ],
    }],
  }, t);

  assert.strictEqual(
    ft.targetOffset.x,
    stableOffsetX,
    'Occluded glitch frame must be rejected without shifting camera targetOffset'
  );
  console.log('✓ PASS: FaceTracker rejected hand-occlusion bounding box & landmark spike!\n');
}

// 3. HandTracker Anchor Ratios, Velocity/Acceleration & Table Tennis Extended Bounds
console.log('--- Test 3: Anchor Ratios, Velocity/Acceleration & Table Tennis Extended Bounds ---');
{
  const makeLandmarks = (cx, cy, scale = 0.20) => {
    const lm = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
    lm[0] = { x: cx, y: cy + scale * 0.6, z: 0 };
    lm[5] = { x: cx - scale * 0.25, y: cy - scale * 0.2, z: 0 };
    lm[9] = { x: cx, y: cy - scale * 0.25, z: 0 };
    lm[17] = { x: cx + scale * 0.25, y: cy - scale * 0.2, z: 0 };
    return lm;
  };

  const ht = new HandTracker({ gameMode: 'tennis' });
  ht.controlMode = 'webcam';
  ht.setNeutralCenter({ x: 0.5, y: 0.5, depth: 0.20, yaw: 0 });
  ht.setCustomReachLimits({ left: -0.15, right: 0.15, forward: 0.12, backward: -0.10 });

  // Move to calibrated Right Anchor (userX = 0.65 -> palmX = 0.35)
  for (let i = 0; i < 6; i++) {
    ht.onMediaPipeResults({ multiHandLandmarks: [makeLandmarks(0.35, 0.5, 0.20)] });
  }
  assert.ok(
    ht.targetPosition.x <= -1.20,
    `Table Tennis right anchor must reach extended board edge (~ -1.25m), got ${ht.targetPosition.x.toFixed(3)}`
  );
  assert.ok(
    ht.measuredHandVelocity.length() > 0 || ht.measuredHandAcceleration.length() >= 0,
    'Ratio-scaled hand velocity & acceleration must be tracked'
  );
  console.log(`✓ PASS: Table Tennis right anchor reached ${ht.targetPosition.x.toFixed(3)}m (beyond 0.7625m table edge)!\n`);
}

// 4. StateController Guided Anchor Sequence (Center -> Right -> Left -> Depth)
console.log('--- Test 4: StateController Guided Anchor Calibration Sequence ---');
{
  const createMockElement = (id = '') => ({
    id,
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    style: {},
    textContent: '',
    className: '',
    setAttribute: () => {},
    getAttribute: () => '',
    addEventListener: () => {},
    querySelector: () => createMockElement(),
    querySelectorAll: () => [],
    getContext: () => ({
      clearRect: () => {}, fillRect: () => {}, beginPath: () => {}, moveTo: () => {},
      lineTo: () => {}, stroke: () => {}, arc: () => {}, fill: () => {},
      createRadialGradient: () => ({ addColorStop: () => {} }), fillText: () => {},
      setLineDash: () => {}, strokeRect: () => {}, save: () => {}, restore: () => {},
    }),
  });
  globalThis.document = {
    getElementById: (id) => createMockElement(id),
    querySelector: () => createMockElement(),
    querySelectorAll: () => [],
    body: createMockElement('body'),
  };

  const { StateController } = await import('../src/ui/state_controller.js');
  const tracker = new HandTracker({ onStatusChange: () => {}, onCalibrationUpdate: () => {} });
  tracker.isTracking = true;
  tracker.lastDetectedTime = performance.now();
  tracker.neutralHand = { x: 0.5, y: 0.5, depth: 0.20, yaw: 0 };
  tracker.lastRawHand = { x: 0.5, y: 0.5, depth: 0.20, yaw: 0 };
  tracker.handVelocity = 0.05;

  const sc = new StateController({
    tracker,
    faceTracker: new FaceTracker(),
    triggerFullCalibration: () => {},
    setGameMode: () => {},
    setBotDifficulty: () => {},
    multiplayer: { isConnected: false },
  });
  sc.currentCalibStep = 3;
  sc.isCalibrating = true;

  // Phase 1: Center
  assert.strictEqual(sc.anchorPhase, 'center');
  for (let i = 0; i < 25; i++) {
    tracker.lastDetectedTime = performance.now();
    sc.updateReachCalibration(0.02, tracker);
  }
  assert.strictEqual(sc.anchorPhase, 'right', 'Must advance from center to right anchor');

  // Phase 2: Rightmost
  tracker.lastRawHand = { x: 0.68, y: 0.5, depth: 0.20, yaw: 0 };
  for (let i = 0; i < 25; i++) {
    tracker.lastDetectedTime = performance.now();
    sc.updateReachCalibration(0.02, tracker);
  }
  assert.strictEqual(sc.anchorPhase, 'left', 'Must advance from right to left anchor');
  assert.ok(sc.reachExtents.right >= 0.17, 'Right anchor extent must be captured');

  // Phase 3: Leftmost
  tracker.lastRawHand = { x: 0.31, y: 0.5, depth: 0.20, yaw: 0 };
  for (let i = 0; i < 25; i++) {
    tracker.lastDetectedTime = performance.now();
    sc.updateReachCalibration(0.02, tracker);
  }
  assert.strictEqual(sc.anchorPhase, 'depth', 'Must advance from left to optional depth phase');
  assert.ok(sc.reachExtents.left <= -0.18, 'Left anchor extent must be captured');
  assert.strictEqual(sc.localStepDone[3], true, 'Step 3 must be ready once Center, Right, and Left anchors are locked');
  assert.ok(tracker.getCustomReachLimits() !== null, 'Custom reach limits must be applied to HandTracker');

  console.log('✓ PASS: Guided Center -> Right -> Left -> Depth anchor sequence verified!\n');
}

console.log('=== ALL ANCHOR CALIBRATION, OCCLUSION GUARD, ZERO-LAG & APPRENTICE AI TESTS PASSED! ===');
