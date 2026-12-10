import { spawn } from 'child_process';
import assert from 'assert';
import fs from 'fs';

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEBUG_PORT = 9225;
const PREVIEW_PORT = 3106;

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 1;
    this.callbacks = new Map();
    this.consoleErrors = [];

    this.readyPromise = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });

    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.callbacks.has(msg.id)) {
        const { resolve, reject } = this.callbacks.get(msg.id);
        this.callbacks.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        if (msg.method === 'Runtime.exceptionThrown') {
          const desc = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text;
          this.consoleErrors.push(desc);
        }
      }
    };
  }

  async send(method, params = {}) {
    await this.readyPromise;
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.callbacks.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      console.error('Exception in evaluate:', JSON.stringify(res.exceptionDetails, null, 2));
      throw new Error(`Eval failed: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function run() {
  console.log('=== VERIFYING LOADING SCREEN & OFF-CENTER CALIBRATION ===');

  const viteProc = spawn('npx', ['vite', '--port', String(PREVIEW_PORT), '--strictPort'], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });

  const tempProfile = `/tmp/test-chrome-profile-calib-load-${Date.now()}`;
  let chromeProc;
  let client;

  try {
    let serverReady = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://localhost:${PREVIEW_PORT}/`);
        if (res.ok) {
          serverReady = true;
          break;
        }
      } catch (e) {}
      await wait(100);
    }
    assert(serverReady, 'Vite dev server failed to start');

    chromeProc = spawn(CHROME_PATH, [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${tempProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      `http://localhost:${PREVIEW_PORT}/`,
    ]);

    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const listRes = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
        const pages = await listRes.json();
        const appPage = pages.find((p) => p.type === 'page');
        if (appPage?.webSocketDebuggerUrl) {
          wsUrl = appPage.webSocketDebuggerUrl;
          break;
        }
      } catch (e) {}
      await wait(100);
    }
    assert(wsUrl, 'Failed to connect to Chrome CDP WebSocket');

    client = new CDPClient(wsUrl);
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    console.log('Waiting for application to load...');
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const val = await client.evaluate('Boolean((window.gameApp || window.app) && (window.gameApp || window.app).stateController)');
        if (val) {
          ready = true;
          break;
        }
      } catch (e) {}
      await wait(250);
    }
    assert(ready, 'Game app failed to initialize');
    console.log('✓ Application initialized successfully');

    // 1. Verify Instructional Guide: confirms no center requirement
    console.log('\n--- Test 1: Instructional Guide Text ---');
    const instructions = await client.evaluate(`
      Array.from(document.querySelectorAll('.calib-step .step-content')).map(el => el.textContent.trim())
    `);
    console.log('Instructions on page:', instructions);
    assert(instructions[0].includes('Flexible Position') && instructions[0].includes('center is not required'),
      'Step 1 must explicitly state center is not required');
    console.log('✓ PASS: Step 1 explicitly clarifies that hand center is not required!');

    // 2. Test Psychological Loader Fast Progress Behavior
    console.log('\n--- Test 2: Psychological Loader Curve & Status Triggers ---');
    // Start loader standalone to inspect curve
    const loaderResult = await client.evaluate(`(() => {
      const stateCtrl = window.app.stateController;
      const loader = stateCtrl.psychLoader;
      loader.start();
      return {
        overlayVisible: !loader.overlay.classList.contains('hidden'),
        initialPct: loader.currentPercent,
        title: loader.overlay.querySelector('.loading-title').textContent
      };
    })()`);

    console.log('Loader started:', loaderResult);
    assert(loaderResult.overlayVisible, 'Psychological loading overlay must be visible on start');

    // Wait 280ms: fast psychological curve should jump to ~85%+
    await wait(280);
    const jumpedPct = await client.evaluate(`window.app.stateController.psychLoader.currentPercent`);
    const statusText = await client.evaluate(`document.getElementById('calib-loading-status').textContent`);
    console.log(`Psychological progress at 280ms: ${jumpedPct.toFixed(1)}% | Status: "${statusText}"`);
    assert(jumpedPct >= 80, `Psychological loader must rapidly jump to 80%+ (got ${jumpedPct})`);
    console.log('✓ PASS: Fast psychological acceleration curve rushes to 80%+ within 280ms!');

    // Capture screenshot of psychological loading overlay
    const ssLoad = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/impulse-psychological-loading-screen.png', Buffer.from(ssLoad.data, 'base64'));
    console.log('✓ Saved screenshot to /tmp/impulse-psychological-loading-screen.png');

    // Test finish(): snaps to 100% and fades out
    await client.evaluate(`window.app.stateController.psychLoader.finish()`);
    const finalPct = await client.evaluate(`window.app.stateController.psychLoader.currentPercent`);
    const finalStatus = await client.evaluate(`document.getElementById('calib-loading-status').textContent`);
    console.log(`Finished state: ${finalPct}% | Status: "${finalStatus}"`);
    assert.strictEqual(finalPct, 100, 'Finish must snap progress to 100%');
    assert(finalStatus.includes('Ready') || finalStatus.includes('Active'), 'Status must indicate active/ready');

    await wait(350);
    const isHiddenAfterFinish = await client.evaluate(`
      window.app.stateController.psychLoader.overlay.classList.contains('hidden')
    `);
    assert(isHiddenAfterFinish, 'Loading overlay must be hidden after finish completes');
    console.log('✓ PASS: Psychological loader snaps to 100% and smoothly fades out!');

    // 3. Test Calibration Anywhere in Frame (Off-Center Left and Off-Center Right)
    console.log('\n--- Test 3: Off-Center Calibration (Left and Right) ---');

    // Helper to generate landmarks at any arbitrary position (x, y)
    const testOffCenterHand = async (handCenterX, handCenterY, sign = 'open') => {
      return await client.evaluate(`((cx, cy, signType) => {
        const app = window.app;
        const tracker = app.tracker;
        const stateCtrl = app.stateController;

        // Reset calibration state and ensure tracking is active
        tracker.isTracking = true;
        tracker.hasReceivedFirstFrame = true;
        tracker.isCalibrated = false;
        stateCtrl.calibrationStableDuration = 0;
        stateCtrl.calibrationCompleted = false;

        // Base centered around (0.5, 0.7) - shifted by (cx - 0.5, cy - 0.7)
        const shiftX = (1.0 - cx) - 0.5;
        const shiftY = cy - 0.65;

        const isSpiderman = signType === 'spiderman';
        const thumbExtended = true;
        const indexExtended = true;
        const middleExtended = !isSpiderman;
        const ringExtended = !isSpiderman;
        const pinkyExtended = true;

        const landmarks = [];
        const wrist = { x: 0.5 + shiftX, y: 0.8 + shiftY, z: 0 };
        landmarks[0] = wrist;

        // Thumb
        landmarks[1] = { x: 0.46 + shiftX, y: 0.74 + shiftY, z: -0.01 };
        landmarks[2] = { x: 0.43 + shiftX, y: 0.70 + shiftY, z: -0.015 };
        landmarks[3] = { x: 0.38 + shiftX, y: 0.67 + shiftY, z: -0.02 };
        landmarks[4] = { x: 0.32 + shiftX, y: 0.65 + shiftY, z: -0.025 };

        function addFinger(mcpIdx, rootX, rootY, isExt) {
          landmarks[mcpIdx] = { x: rootX + shiftX, y: rootY + shiftY, z: 0 };
          if (isExt) {
            landmarks[mcpIdx + 1] = { x: rootX + shiftX, y: rootY - 0.08 + shiftY, z: 0 };
            landmarks[mcpIdx + 2] = { x: rootX + shiftX, y: rootY - 0.14 + shiftY, z: 0 };
            landmarks[mcpIdx + 3] = { x: rootX + shiftX, y: rootY - 0.20 + shiftY, z: 0 };
          } else {
            landmarks[mcpIdx + 1] = { x: rootX + shiftX, y: rootY - 0.05 + shiftY, z: -0.02 };
            landmarks[mcpIdx + 2] = { x: rootX + shiftX, y: rootY - 0.02 + shiftY, z: -0.03 };
            landmarks[mcpIdx + 3] = { x: rootX + shiftX, y: rootY + 0.02 + shiftY, z: -0.02 };
          }
        }

        addFinger(5, 0.46, 0.65, indexExtended);
        addFinger(9, 0.50, 0.63, middleExtended);
        addFinger(13, 0.54, 0.65, ringExtended);
        addFinger(17, 0.58, 0.68, pinkyExtended);

        // Feed results into tracker
        tracker.onMediaPipeResults({ multiHandLandmarks: [landmarks], image: {} });

        // Update calibration progress for 0.6s to lock
        for (let step = 0; step < 18; step++) {
          stateCtrl.updateCalibrationProgress(0.04);
        }

        return {
          isCalibrated: tracker.isCalibrated,
          neutralHand: tracker.neutralHand,
          reticlePos: stateCtrl.reticlePos
        };
      })(${handCenterX}, ${handCenterY}, "${sign}")`);
    };

    // Open calibration modal
    await client.evaluate(`window.app.stateController.triggerCalibrationGate(() => {})`);

    // A) Hand positioned on FAR LEFT (X = 0.22)
    console.log('Testing Far Left Hand Position (X = 0.22, Y = 0.45)...');
    const leftResult = await testOffCenterHand(0.22, 0.45, 'open');
    console.log('Far Left result:', leftResult);
    assert(leftResult.isCalibrated, 'Calibration must succeed for hand placed on the left side of camera');
    assert(Math.abs(leftResult.neutralHand.x - 0.22) < 0.08, `Neutral reference X must match hand X (got ${leftResult.neutralHand.x})`);
    assert(Math.abs(leftResult.reticlePos.x - (0.22 * 480)) < 40, `Reticle must track hand on left side (reticleX: ${leftResult.reticlePos.x})`);
    console.log('✓ PASS: Left-side hand calibrated successfully without needing center!');

    // B) Hand positioned on FAR RIGHT (X = 0.78)
    console.log('Testing Far Right Hand Position (X = 0.78, Y = 0.45)...');
    const rightResult = await testOffCenterHand(0.78, 0.45, 'spiderman');
    console.log('Far Right result:', rightResult);
    assert(rightResult.isCalibrated, 'Calibration must succeed for hand placed on the right side of camera');
    assert(Math.abs(rightResult.neutralHand.x - 0.78) < 0.08, `Neutral reference X must match hand X (got ${rightResult.neutralHand.x})`);
    assert(Math.abs(rightResult.reticlePos.x - (0.78 * 480)) < 40, `Reticle must track hand on right side (reticleX: ${rightResult.reticlePos.x})`);
    console.log('✓ PASS: Right-side hand calibrated successfully without needing center!');

    // Capture screenshot of active calibration with tracked reticle
    const ssCalib = await client.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/impulse-calibration-offcenter-tracked.png', Buffer.from(ssCalib.data, 'base64'));
    console.log('✓ Saved screenshot to /tmp/impulse-calibration-offcenter-tracked.png');

    console.log('\n=== ALL TESTS PASSED PERFECTLY! ===');
  } finally {
    if (client) client.close();
    if (chromeProc) chromeProc.kill('SIGKILL');
    if (viteProc) viteProc.kill('SIGKILL');
  }
}

run().catch((err) => {
  console.error('\n❌ Test failed:', err);
  process.exit(1);
});
