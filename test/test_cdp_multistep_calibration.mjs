import assert from 'assert';

const DEBUG_PORT = 9222;
const TARGET_URL = 'http://localhost:5173';

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url) {
  const res = await fetch(url);
  return res.json();
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 1;
    this.callbacks = new Map();

    this.readyPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.callbacks.has(msg.id)) {
        const { resolve, reject } = this.callbacks.get(msg.id);
        this.callbacks.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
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
    return res.result.value;
  }
}

async function main() {
  console.log('=== CDP TEST: MULTI-STEP CALIBRATION WIZARD IN LIVE BROWSER ===\n');

  const targets = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
  const pageTarget = targets.find((t) => t.type === 'page' && t.url.includes('5173'));
  assert(pageTarget, 'No page target found for http://localhost:5173');

  const client = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await client.readyPromise;
  await client.send('Runtime.enable');
  await client.send('Page.enable');

  // Wait for gameApp to be ready
  let ready = false;
  for (let i = 0; i < 40; i++) {
    const val = await client.evaluate('Boolean(window.gameApp && window.gameApp.stateController)');
    if (val) {
      ready = true;
      break;
    }
    await wait(150);
  }
  assert(ready, 'window.gameApp failed to initialize in page');
  console.log('✓ Attached to live page with window.gameApp initialized!');

  // 1. Verify all multi-step DOM elements exist
  const elementsCheck = await client.evaluate(`({
    modal: Boolean(document.getElementById('calibration-modal')),
    subheading: Boolean(document.getElementById('calib-modal-subheading')),
    tab1: Boolean(document.getElementById('calib-tab-1')),
    tab2: Boolean(document.getElementById('calib-tab-2')),
    tab3: Boolean(document.getElementById('calib-tab-3')),
    step1Cont: Boolean(document.getElementById('calib-step-1-container')),
    step2Cont: Boolean(document.getElementById('calib-step-2-container')),
    step3Cont: Boolean(document.getElementById('calib-step-3-container')),
    mpSyncBar: Boolean(document.getElementById('calib-mp-sync-bar')),
    mpLocalChip: Boolean(document.getElementById('calib-mp-local-chip')),
    mpRemoteChip: Boolean(document.getElementById('calib-mp-remote-chip')),
    gazeDot: Boolean(document.getElementById('gaze-center-dot')),
    gazeRadar: Boolean(document.querySelector('.gaze-radar-ring.outer')),
    reachCanvas: Boolean(document.getElementById('calib-reach-canvas')),
    reachLeft: Boolean(document.getElementById('reach-badge-left')),
    reachRight: Boolean(document.getElementById('reach-badge-right')),
    reachForward: Boolean(document.getElementById('reach-badge-forward')),
    reachBack: Boolean(document.getElementById('reach-badge-backward')),
    btnBack: Boolean(document.getElementById('btn-calib-back')),
    btnNext: Boolean(document.getElementById('btn-calib-next')),
  })`);

  console.log('--- Checking Multi-Step Calibration DOM Architecture ---');
  for (const [k, v] of Object.entries(elementsCheck)) {
    assert(v, `Element ${k} must exist in DOM`);
    console.log(`  ✓ ${k}: present in DOM`);
  }

  // 2. Test Step Progression
  console.log('\n--- Testing Wizard Step Progression in Live App ---');
  await client.evaluate(`
    window.gameApp.stateController.triggerCalibrationGate(() => {
      window.__testCalibMatchStarted = true;
    });
  `);

  let stepState = await client.evaluate(`({
    isOpen: document.getElementById('calibration-modal').classList.contains('open'),
    step: window.gameApp.stateController.currentCalibStep,
    step1Visible: !document.getElementById('calib-step-1-container').classList.contains('hidden'),
    step2Visible: !document.getElementById('calib-step-2-container').classList.contains('hidden'),
    step3Visible: !document.getElementById('calib-step-3-container').classList.contains('hidden'),
  })`);

  assert(stepState.isOpen, 'Modal must open');
  assert.strictEqual(stepState.step, 1, 'Initial step must be 1');
  assert(stepState.step1Visible, 'Step 1 view must be visible');
  assert(!stepState.step2Visible, 'Step 2 view must be hidden');
  console.log('✓ Step 1 (Hand Alignment) initialized cleanly');

  // Advance to Step 2
  await client.evaluate(`window.gameApp.stateController.setCalibrationStep(2);`);
  stepState = await client.evaluate(`({
    step: window.gameApp.stateController.currentCalibStep,
    step1Visible: !document.getElementById('calib-step-1-container').classList.contains('hidden'),
    step2Visible: !document.getElementById('calib-step-2-container').classList.contains('hidden'),
    step3Visible: !document.getElementById('calib-step-3-container').classList.contains('hidden'),
  })`);

  assert.strictEqual(stepState.step, 2, 'Step must be 2');
  assert(!stepState.step1Visible, 'Step 1 view must be hidden');
  assert(stepState.step2Visible, 'Step 2 view (Screen Gaze) must be visible');
  console.log('✓ Step 2 (Screen Gaze Calibration) renders target reticle cleanly');

  // Advance to Step 3
  await client.evaluate(`window.gameApp.stateController.setCalibrationStep(3);`);
  stepState = await client.evaluate(`({
    step: window.gameApp.stateController.currentCalibStep,
    step1Visible: !document.getElementById('calib-step-1-container').classList.contains('hidden'),
    step2Visible: !document.getElementById('calib-step-2-container').classList.contains('hidden'),
    step3Visible: !document.getElementById('calib-step-3-container').classList.contains('hidden'),
  })`);

  assert.strictEqual(stepState.step, 3, 'Step must be 3');
  assert(stepState.step3Visible, 'Step 3 view (Reach Range Demo) must be visible');
  console.log('✓ Step 3 (Reach Range Demo) renders 2D canvas and badges cleanly');

  // Complete calibration
  await client.evaluate(`window.gameApp.stateController.closeCalibrationGate(true);`);
  const isClosed = await client.evaluate(`!document.getElementById('calibration-modal').classList.contains('open')`);
  assert(isClosed, 'Modal must close on completion');
  console.log('✓ Wizard completed and dismissed successfully');

  console.log('\n=== ALL BROWSER CDP MULTI-STEP CALIBRATION TESTS PASSED! ===');
  process.exit(0);
}

main().catch((err) => {
  console.error('❌ CDP TEST FAILED:', err);
  process.exit(1);
});
