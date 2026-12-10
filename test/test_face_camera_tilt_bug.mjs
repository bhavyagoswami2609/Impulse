import assert from 'node:assert';
import * as THREE from 'three';
import { FaceTracker } from '../src/tracking/face_tracker.js';

console.log('=== TEST SUITE: FACE CAMERA BUG FIX (PREVENTING FALSE TILT WHEN STARING INTO CAMERA) ===\n');

// 1. Aspect Ratio Distortion Test on 16:9 Webcams with Natural Head Tilt
console.log('--- Test 1: Zero False Yaw on 16:9 Webcam with Natural Head Roll Tilts ---');
{
  const aspect = 16 / 9;
  const tracker = new FaceTracker({ aspectRatio: aspect });
  tracker.enabled = true;

  const neutralBox = { xCenter: 0.50, yCenter: 0.50, width: 0.22, height: 0.28 };

  // For various natural head tilt angles (ear-to-shoulder, ±2° to ±15°) while staring straight at camera:
  for (const tiltDeg of [0, 2, 5, 8, 12, 15, -2, -5, -8, -12, -15]) {
    const tiltRad = tiltDeg * Math.PI / 180;
    const cos = Math.cos(tiltRad);
    const sin = Math.sin(tiltRad);

    // Isotropic coords centered at (0.50 * aspect, 0.45)
    const cX = 0.50 * aspect, cY = 0.45;
    const rIso = { x: cX - 0.05 * cos, y: cY - 0.05 * sin };
    const lIso = { x: cX + 0.05 * cos, y: cY + 0.05 * sin };
    const nIso = { x: cX - 0.07 * sin, y: cY + 0.07 * cos }; // Rigidly perpendicular nose

    // Normalized webcam coords
    const landmarks = [
      { x: rIso.x / aspect, y: rIso.y },
      { x: lIso.x / aspect, y: lIso.y },
      { x: nIso.x / aspect, y: nIso.y },
    ];

    const rawYaw = tracker.calculateRawYaw(landmarks[0], landmarks[1], landmarks[2], aspect);
    assert(Math.abs(rawYaw) < 0.001, `Head tilt ${tiltDeg}° on 16:9 webcam must produce ~0 raw yaw, got ${rawYaw}`);
  }
  console.log('✓ PASS: All head roll tilt angles from -15° to +15° produce 0.0000° false yaw in 16:9 aspect ratio!');
}

// 2. Auto-Calibration Convergence Test with Natural Resting Asymmetry
console.log('\n--- Test 2: Auto-Calibration Fully Absorbs Resting Pose Without Undershoot ---');
{
  const tracker = new FaceTracker({ aspectRatio: 16 / 9 });
  tracker.enabled = true;

  const neutralBox = { xCenter: 0.50, yCenter: 0.50, width: 0.22, height: 0.28 };
  // User staring straight with slight natural landmark resting offset: nose at 0.49
  const restingLandmarks = [
    { x: 0.45, y: 0.45 },
    { x: 0.55, y: 0.45 },
    { x: 0.49, y: 0.52 },
  ];

  let simTime = 1000;
  for (let i = 0; i < 25; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{ boundingBox: neutralBox, landmarks: restingLandmarks }],
    }, simTime);
    tracker.getYaw(0.016);
  }

  const finalYaw = tracker.getYaw(0.016);
  assert.strictEqual(tracker.targetYaw, 0, `Target yaw must be 0 when staring into camera at resting pose, got ${tracker.targetYaw}`);
  assert(Math.abs(finalYaw) < 0.005, `Current yaw must be ~0 when staring into camera (got ${finalYaw} rad)`);
  console.log(`✓ PASS: Staring into camera converges to targetYaw = 0.0000 and currentYaw = ${(finalYaw * 180 / Math.PI).toFixed(2)}°`);
}

// 3. Look-Away on Initial Startup Recovery Test
console.log('\n--- Test 3: Recovery When User Looks at Button During First 3 Frames ---');
{
  const tracker = new FaceTracker({ aspectRatio: 16 / 9 });
  tracker.enabled = true;

  const neutralBox = { xCenter: 0.50, yCenter: 0.50, width: 0.22, height: 0.28 };

  let simTime = 2000;
  // First 3 frames: user glancing at button on screen (nose at 0.49, ~8° glance)
  for (let i = 0; i < 3; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{
        boundingBox: neutralBox,
        landmarks: [{ x: 0.45, y: 0.45 }, { x: 0.55, y: 0.45 }, { x: 0.49, y: 0.52 }],
      }],
    }, simTime);
    tracker.getYaw(0.016);
  }

  // Frame 3 onwards: user looks straight into camera
  for (let i = 3; i < 40; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{
        boundingBox: neutralBox,
        landmarks: [{ x: 0.45, y: 0.45 }, { x: 0.55, y: 0.45 }, { x: 0.50, y: 0.52 }],
      }],
    }, simTime);
    tracker.getYaw(0.016);
  }

  const settledYaw = tracker.getYaw(0.016);
  assert.strictEqual(tracker.targetYaw, 0, `Target yaw must settle to 0 when user looks into camera, got ${tracker.targetYaw}`);
  assert(Math.abs(settledYaw) < 0.005, `Current yaw must return to neutral 0, got ${settledYaw}`);
  console.log('✓ PASS: System does not permanently lock the transient glance from the first fraction of a second!');
}

// 4. Intentional Head Turns Remain Fully Responsive
console.log('\n--- Test 4: Active Head Turns (Looking Left/Right) Remain Dynamic and Responsive ---');
{
  const tracker = new FaceTracker({ aspectRatio: 16 / 9 });
  tracker.enabled = true;

  const neutralBox = { xCenter: 0.50, yCenter: 0.50, width: 0.22, height: 0.28 };
  const centerLandmarks = [{ x: 0.45, y: 0.45 }, { x: 0.55, y: 0.45 }, { x: 0.50, y: 0.52 }];

  let simTime = 3000;
  // Settle at center
  for (let i = 0; i < 20; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{ boundingBox: neutralBox, landmarks: centerLandmarks }],
    }, simTime);
    tracker.getYaw(0.016);
  }

  // Turn head to look RIGHT: nose moves towards camera left (e.g. 0.46)
  const lookRightLandmarks = [{ x: 0.45, y: 0.45 }, { x: 0.55, y: 0.45 }, { x: 0.46, y: 0.52 }];
  let rightYaw = 0;
  for (let i = 0; i < 25; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{ boundingBox: neutralBox, landmarks: lookRightLandmarks }],
    }, simTime);
    rightYaw = tracker.getYaw(0.016);
  }
  assert(rightYaw > 0.08, `Active head turn right must produce positive yaw (got ${rightYaw})`);
  console.log(`✓ PASS: Looking right is fully responsive (+${(rightYaw * 180 / Math.PI).toFixed(2)}°)`);

  // Turn head to look LEFT: nose moves towards camera right (e.g. 0.54)
  const lookLeftLandmarks = [{ x: 0.45, y: 0.45 }, { x: 0.55, y: 0.45 }, { x: 0.54, y: 0.52 }];
  let leftYaw = 0;
  for (let i = 0; i < 30; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{ boundingBox: neutralBox, landmarks: lookLeftLandmarks }],
    }, simTime);
    leftYaw = tracker.getYaw(0.016);
  }
  assert(leftYaw < -0.08, `Active head turn left must produce negative yaw (got ${leftYaw})`);
  console.log(`✓ PASS: Looking left is fully responsive (${(leftYaw * 180 / Math.PI).toFixed(2)}°)`);

  // Return to center: must cleanly return to 0
  for (let i = 0; i < 45; i++) {
    simTime += 60;
    tracker.onDetectionResults({
      detections: [{ boundingBox: neutralBox, landmarks: centerLandmarks }],
    }, simTime);
    tracker.getYaw(0.016);
  }
  const returnedYaw = tracker.getYaw(0.016);
  assert(Math.abs(returnedYaw) < 0.01, `Returning head to center must restore yaw ~0 (got ${returnedYaw})`);
  console.log('✓ PASS: Returning head to center smoothly restores 0.00° neutral gaze!');
}

console.log('\n=== ALL FACE CAMERA BUG FIX TESTS PASSED PERFECTLY! ===');
