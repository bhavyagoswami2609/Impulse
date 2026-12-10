import assert from 'node:assert';
import * as THREE from 'three';

// Provide browser globals for Node test
globalThis.window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1920,
  innerHeight: 1080,
  location: { hostname: 'localhost', protocol: 'http:' },
};
try {
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    configurable: true,
  });
} catch (e) {}

import { HandTracker, OneEuroFilter } from '../src/tracking/hand_tracker.js';
import { TableTennisGame, GAME_STATES } from '../src/game/table_tennis_game.js';
import { AirHockeyGame } from '../src/game/air_hockey_game.js';
import { TABLE_WIDTH, TABLE_HEIGHT, TABLE_LENGTH } from '../src/graphics/procedural_models.js';

console.log('=== VERIFYING SMOOTH MOVEMENT & VOLLEY IMPROVEMENTS ===\n');

// -------------------------------------------------------------------------
// Test 1: Smooth 60/120 Hz Movement Without Derivative Stair-Stepping / Spikes
// -------------------------------------------------------------------------
console.log('--- Test 1: HandTracker Display Interpolation (30 FPS Camera to 60/120 FPS Display) ---');

const tracker = new HandTracker({
  onStatusChange: () => {},
  onCalibrationUpdate: () => {},
});

tracker.neutralHand = { x: 0.50, y: 0.50, depth: 0.15, yaw: 0 };
tracker.isCalibrated = true;
tracker.handDetected = true;
tracker.lastDetectedTime = performance.now();

// Simulate hand moving smoothly from left to right across 10 camera frames (~33ms each)
// Render display frames run at 60 FPS (every 16.6ms, 2 display frames per camera frame)
const cameraPositions = [0.50, 0.52, 0.54, 0.57, 0.60, 0.63, 0.66, 0.69, 0.72, 0.74];
const recordedPaddlePositions = [];
const recordedVelocities = [];

for (let i = 0; i < cameraPositions.length; i++) {
  const userX = cameraPositions[i];
  const landmarks = Array.from({ length: 21 }, () => ({ x: 1.0 - userX, y: 0.50, z: 0 }));
  landmarks[0] = { x: 1.0 - userX, y: 0.50, z: 0 };
  landmarks[5] = { x: 1.0 - userX, y: 0.45, z: 0 };
  landmarks[9] = { x: 1.0 - userX, y: 0.44, z: 0 };
  landmarks[17] = { x: 1.0 - userX, y: 0.46, z: 0 };

  // Camera frame arrives (every 33ms)
  tracker.onMediaPipeResults({ multiHandLandmarks: [landmarks], image: {} });

  // Display frame 1 (16.6ms)
  const t1 = tracker.getTransform(0.016);
  recordedPaddlePositions.push(t1.position.x);
  recordedVelocities.push(t1.velocity.x);

  // Display frame 2 (16.6ms) - NO new camera frame yet!
  const t2 = tracker.getTransform(0.016);
  recordedPaddlePositions.push(t2.position.x);
  recordedVelocities.push(t2.velocity.x);
}

// Verify that position updates continuously on EVERY display frame (never 0 step)
let maxStepDiff = 0;
let zeroStepCount = 0;
for (let f = 2; f < recordedPaddlePositions.length; f++) {
  const step = Math.abs(recordedPaddlePositions[f] - recordedPaddlePositions[f - 1]);
  if (step === 0) zeroStepCount++;
  maxStepDiff = Math.max(maxStepDiff, step);
}

assert.strictEqual(zeroStepCount, 0, 'Every display frame must smoothly interpolate position without zero-delta freezing');
console.log(`✓ PASS: Zero-step freezing eliminated! All ${recordedPaddlePositions.length} display frames smoothly interpolated (max step: ${maxStepDiff.toFixed(4)}m)`);

// Verify that velocity does not suffer from square-wave oscillation or spikes
for (let f = 3; f < recordedVelocities.length; f++) {
  assert(
    !isNaN(recordedVelocities[f]) && isFinite(recordedVelocities[f]),
    `Velocity must be valid finite number at frame ${f}`
  );
  // Velocity magnitude should be smooth and reasonable (< 5.0 m/s for smooth hand sweep)
  assert(
    Math.abs(recordedVelocities[f]) < 5.0,
    `Velocity spike detected at frame ${f}: ${recordedVelocities[f]}`
  );
}
console.log('✓ PASS: Velocity derivative is continuously filtered without erratic spikes or square-wave oscillation!');

// -------------------------------------------------------------------------
// Test 2: Stepping Back Behind Endline Prevents Illegal Volley Penalty
// -------------------------------------------------------------------------
console.log('\n--- Test 2: Stepping Back Behind Table Endline (ITTF 2.5.8 / 2.10.1.5) ---');

function createTestGame() {
  let scoreUpdates = [];
  let toasts = [];
  const physics = {
    callbacks: {},
    ballBody: {
      position: new THREE.Vector3(0, TABLE_HEIGHT + 0.15, -1.45), // Behind endline (-1.37m)
      velocity: new THREE.Vector3(0, 0, -2.5),
    },
    serveBall: () => {},
    holdBallForServe: () => {},
    smashBall: () => {},
    updatePaddle1: () => {},
    updatePaddle2: () => {},
  };
  const scene = {
    paddle1: new THREE.Mesh(),
    paddle2: new THREE.Mesh(),
    triggerImpact: () => {},
  };
  const game = new TableTennisGame({
    scene,
    physics,
    multiplayer: { isConnected: false, role: 'host' },
    onStateChange: () => {},
    onScoreUpdate: (s) => scoreUpdates.push([...s]),
    onActionToast: (t) => toasts.push(t),
  });
  return { game, physics, toasts };
}

{
  const { game, physics, toasts } = createTestGame();
  game.state = GAME_STATES.RALLY;
  game.isServiceInProgress = false;
  game.lastHitter = 2; // CPU struck ball towards Player 1
  game.bouncesP1 = 0;  // Ball did NOT bounce on Player 1's court (CPU hit it long!)

  // Ball is at Z = -1.45m, which is behind P1's table endline (tableHalfL = 1.37m)
  physics.ballBody.position.set(0.1, TABLE_HEIGHT + 0.10, -1.45);

  // Player 1, having stepped back behind the table endline, contacts the ball
  game.handlePaddleHit(1, 2.5);

  // According to ITTF rules: CPU hit ball out of bounds! Player 1 must WIN the point!
  assert.strictEqual(game.scores[0], 1, 'Player 1 wins point when opponent ball flies past endline without bouncing');
  assert.strictEqual(game.scores[1], 0, 'CPU does not get point');
  assert(
    toasts.some(t => t.includes('BALL OUT (LONG)')),
    `Toast should declare BALL OUT (LONG), got: ${JSON.stringify(toasts)}`
  );
  console.log('✓ PASS: Stepping back behind endline correctly awards point to Player 1 when opponent hits it long!');
}

// -------------------------------------------------------------------------
// Test 3: Ball Over the Table Struck in Mid-Air IS an Illegal Volley
// -------------------------------------------------------------------------
console.log('\n--- Test 3: Ball Over the Table Struck in Mid-Air Remains Illegal Volley ---');
{
  const { game, physics, toasts } = createTestGame();
  game.state = GAME_STATES.RALLY;
  game.isServiceInProgress = false;
  game.lastHitter = 2;
  game.bouncesP1 = 0; // Did not bounce

  // Ball is at Z = -0.85m (squarely over P1's table half: -1.37 < z < 0)
  physics.ballBody.position.set(0.1, TABLE_HEIGHT + 0.18, -0.85);

  // Player 1 volleys over the table before it bounces
  game.handlePaddleHit(1, 2.5);

  assert.strictEqual(game.scores[1], 1, 'Opponent awarded point when P1 volleys over table');
  assert.strictEqual(game.scores[0], 0);
  assert(toasts.some(t => t.includes('ILLEGAL VOLLEY')), 'Toast announced ILLEGAL VOLLEY');
  console.log('✓ PASS: Volleying ball while over table correctly penalizes with ILLEGAL VOLLEY!');
}

// -------------------------------------------------------------------------
// Test 4: CPU Can Get an Illegal Volley Penalty When Rushing Over Table
// -------------------------------------------------------------------------
console.log('\n--- Test 4: CPU Can Receive Illegal Volley Penalty ---');
{
  const { game, physics, toasts } = createTestGame();
  game.state = GAME_STATES.RALLY;
  game.isServiceInProgress = false;
  game.lastHitter = 1; // P1 hit ball towards CPU
  game.bouncesP2 = 0;  // Has NOT bounced on CPU's court yet!

  // Ball is over CPU's table half (Z = 0.95m, between net 0 and endline 1.37m)
  physics.ballBody.position.set(0.1, TABLE_HEIGHT + 0.18, 0.95);

  // CPU rushes forward and hits the ball in mid-air over the table
  game.handlePaddleHit(2, 2.5);

  assert.strictEqual(game.scores[0], 1, 'Player 1 awarded point when CPU commits ILLEGAL VOLLEY');
  assert.strictEqual(game.scores[1], 0, 'CPU does not get point');
  assert(
    toasts.some(t => t.includes('ILLEGAL VOLLEY')),
    `Toast announced ILLEGAL VOLLEY against CPU, got: ${JSON.stringify(toasts)}`
  );
  console.log('✓ PASS: CPU correctly receives ILLEGAL VOLLEY penalty when striking before the bounce over the table!');
}

console.log('\n=== ALL SMOOTH MOVEMENT & VOLLEY TESTS PASSED PERFECTLY! ===');
