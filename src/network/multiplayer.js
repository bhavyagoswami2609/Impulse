import peerPkg from 'peerjs';
const Peer = peerPkg?.Peer || peerPkg?.default?.Peer || peerPkg;

/**
 * Standard 32-byte Binary Packet Types (Float32Array with 8 floats)
 * [0]: Packet type
 *   1.0 = Position State / TT_SYNC
 *   2.0 = Score Update / TT_CLIENT_INPUT
 *   3.0 = Collision Event / HOCKEY_SYNC
 *   4.0 = HOCKEY_CLIENT_INPUT
 *   9.0 = Control Event (Party handshake, start match, sync, ping/pong)
 */
export const PACKET_TYPES = {
  POSITION_STATE: 1.0,
  SCORE_UPDATE: 2.0,
  COLLISION_EVENT: 3.0,
  CONTROL: 9.0,
};

/**
 * Control action codes for reliable party & lobby state synchronization
 */
export const CONTROL_ACTIONS = {
  PARTY_JOINED: 1.0,    // Client -> Host: I have joined the party
  PARTY_ACK: 2.0,       // Host -> Client: Acknowledge & sync party
  START_MATCH: 3.0,     // Host -> Client: Launch match immediately
  DISCIPLINE_SYNC: 4.0, // Host -> Client: Sync active discipline (1.0=tennis, 2.0=hockey)
  LEAVE_PARTY: 5.0,     // Either: Left party
  PING: 6.0,            // Keepalive / RTT measurement probe
  PONG: 7.0,            // Keepalive / RTT measurement reply
  CALIB_STEP_DONE: 8.0,    // Either: Player completed calibration step X
  CALIB_STEP_ADVANCE: 9.0, // Host -> Client: Advance to calibration step X
  MATCH_CLICK_READY: 10.0, // Either: Player clicked screen to start after loading
  MATCH_BEGIN: 11.0,       // Host -> Client: Both clicked, enter live PLAYING state
};

/**
 * Backwards-compatible aliases for unit tests
 */
export const PACKET_TAGS = {
  POSITION_STATE: 1.0,
  SCORE_UPDATE: 2.0,
  COLLISION_EVENT: 3.0,
  TT_SYNC: 1.0,
  TT_CLIENT_INPUT: 2.0,
  HOCKEY_SYNC: 3.0,
  HOCKEY_CLIENT_INPUT: 4.0,
  CONTROL: 9.0,
};

/**
 * Optimized STUN & ICE Configuration for fast NAT traversal and low handshake latency
 * Note: Dead PeerJS default TURN hostnames are omitted to avoid DNS timeout delays;
 * iceCandidatePoolSize pre-gathers NAT bindings immediately.
 */
export const PEER_ICE_CONFIG = {
  debug: 1,
  pingInterval: 5000,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.relay.metered.ca:80' },
    ],
    iceCandidatePoolSize: 4,
  },
};

function toTightArrayBuffer(viewOrBuf) {
  if (viewOrBuf instanceof ArrayBuffer) return viewOrBuf;
  if (ArrayBuffer.isView(viewOrBuf)) {
    if (viewOrBuf.byteOffset === 0 && viewOrBuf.byteLength === viewOrBuf.buffer.byteLength) {
      return viewOrBuf.buffer;
    }
    return viewOrBuf.buffer.slice(viewOrBuf.byteOffset, viewOrBuf.byteOffset + viewOrBuf.byteLength);
  }
  return viewOrBuf;
}

/**
 * MultiplayerManager coordinates serverless WebRTC peer-to-peer connections using PeerJS
 * with a dual-channel transport:
 *  - Primary Raw DataChannel (`serialization: 'raw'`, reliable) for zero-drop control & score events
 *  - Pre-negotiated Unordered Unreliable DataChannel (`id: 100`, `ordered: false`, `maxRetransmits: 0`)
 *    for minimum-latency, zero-HOL-blocking 60Hz position/state streaming.
 */
export class MultiplayerManager {
  constructor(callbacks = {}) {
    this.callbacks = Object.assign(
      {
        onConnected: (role, peerId) => {},
        onDisconnected: () => {},
        onDataReceived: (packet) => {},
        onStatusChange: (status, message) => {},
        onPartyReady: (role, peerId, discipline) => {},
        onRemoteStartMatch: (discipline) => {},
        onPartyLeft: () => {},
        onRoomIdUpdated: (newRoomId) => {},
        onLatencyUpdate: (latencyMs) => {},
      },
      callbacks
    );

    this.peer = null;
    this.connection = null;
    this.fastChannel = null;
    this.role = null; // 'host' or 'client'
    this.roomId = null;
    this.isConnected = false;
    this.isPartyReady = false;
    this.latencyMs = null;

    this._manualDisconnect = false;
    this._connectAttempts = 0;
    this._maxConnectAttempts = 15;
    this._retryTimer = null;
    this._iceWatchdogTimer = null;
    this._signalingWatchdogTimer = null;
    this._handshakeTimer = null;
    this._pingTimer = null;
    this._peerReconnectTimer = null;
    this._hostOpenRetries = 0;
    this._pingSeq = 0;
    this._pingSentPerf = 0;
    this._openedFiredForConn = null;

    // Pre-allocated 32-byte (8-float) reusable buffers to prevent GC pauses
    this.posPacket = new Float32Array(8);
    this.scorePacket = new Float32Array(8);
    this.collisionPacket = new Float32Array(8);
  }

  /**
   * Generates a clean 5-letter uppercase room code (e.g. "KPNRX")
   */
  static generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return code;
  }

  static getHostPeerId(roomId) {
    return `tt-${roomId.trim().toLowerCase()}-host`;
  }

  /**
   * Creates a compact 32-byte (8 float) Position State Packet
   * [0]: 1.0 (POSITION_STATE)
   * [1..3]: Paddle / Striker X, Y, Z
   * [4..6]: Ball / Puck X, Y, Z
   * [7]: Flags / Velocity / Hand State
   */
  encodePositionState(paddleX, paddleY, paddleZ, objX, objY, objZ, flags = 0.0) {
    this.posPacket[0] = PACKET_TYPES.POSITION_STATE;
    this.posPacket[1] = paddleX;
    this.posPacket[2] = paddleY;
    this.posPacket[3] = paddleZ;
    this.posPacket[4] = objX;
    this.posPacket[5] = objY;
    this.posPacket[6] = objZ;
    this.posPacket[7] = flags;
    return this.posPacket;
  }

  /**
   * Creates a compact 32-byte (8 float) Score Update Packet
   */
  encodeScoreUpdate(p1Score, p2Score, server = 1.0, state = 1.0, p1Power = 0.0, p2Power = 0.0) {
    this.scorePacket[0] = PACKET_TYPES.SCORE_UPDATE;
    this.scorePacket[1] = p1Score;
    this.scorePacket[2] = p2Score;
    this.scorePacket[3] = server;
    this.scorePacket[4] = state;
    this.scorePacket[5] = p1Power;
    this.scorePacket[6] = p2Power;
    this.scorePacket[7] = (Date.now() % 1000000) / 1000.0;
    return this.scorePacket;
  }

  /**
   * Creates a compact 32-byte (8 float) Collision Event Packet
   */
  encodeCollisionEvent(collisionType, posX, posY, posZ, velX, velY, velZ) {
    this.collisionPacket[0] = PACKET_TYPES.COLLISION_EVENT;
    this.collisionPacket[1] = collisionType;
    this.collisionPacket[2] = posX;
    this.collisionPacket[3] = posY;
    this.collisionPacket[4] = posZ;
    this.collisionPacket[5] = velX;
    this.collisionPacket[6] = velY;
    this.collisionPacket[7] = velZ;
    return this.collisionPacket;
  }

  _clearConnectionTimers() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
    if (this._iceWatchdogTimer) {
      clearTimeout(this._iceWatchdogTimer);
      this._iceWatchdogTimer = null;
    }
    if (this._handshakeTimer) {
      clearInterval(this._handshakeTimer);
      this._handshakeTimer = null;
    }
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _clearAllTimers() {
    this._clearConnectionTimers();
    if (this._peerReconnectTimer) {
      clearTimeout(this._peerReconnectTimer);
      this._peerReconnectTimer = null;
    }
    if (this._signalingWatchdogTimer) {
      clearTimeout(this._signalingWatchdogTimer);
      this._signalingWatchdogTimer = null;
    }
  }

  _destroyCurrentPeer() {
    this._clearAllTimers();
    if (this.fastChannel) {
      try {
        this.fastChannel.onmessage = null;
        this.fastChannel.close();
      } catch {}
      this.fastChannel = null;
    }
    if (this.connection) {
      const prevConn = this.connection;
      this.connection = null;
      try {
        prevConn.close();
      } catch {}
    }
    if (this.peer) {
      const prevPeer = this.peer;
      this.peer = null;
      try {
        prevPeer.destroy();
      } catch {}
    }
    this.isConnected = false;
    this.isPartyReady = false;
    this.latencyMs = null;
    this._openedFiredForConn = null;
  }

  /**
   * Attach a pre-negotiated unordered + unreliable WebRTC DataChannel (stream ID 100)
   * on the existing RTCPeerConnection for sub-frame latency without HOL blocking.
   */
  _setupFastChannel(conn) {
    if (!conn || !conn.peerConnection || typeof conn.peerConnection.createDataChannel !== 'function') {
      return;
    }
    if (this.fastChannel && this.fastChannel.readyState !== 'closed') {
      return;
    }

    try {
      const fc = conn.peerConnection.createDataChannel('impulse-fast-state', {
        negotiated: true,
        id: 100,
        ordered: false,
        maxRetransmits: 0,
      });
      fc.binaryType = 'arraybuffer';
      this.fastChannel = fc;

      fc.onmessage = (evt) => {
        if (this.connection !== conn) return;
        this._dispatchInboundData(evt.data);
      };
      fc.onclose = () => {
        if (this.fastChannel === fc) {
          this.fastChannel = null;
        }
      };
      fc.onerror = () => {};
    } catch (e) {
      // Fallback gracefully to primary reliable Raw DataChannel if negotiated channel unsupported
      this.fastChannel = null;
    }
  }

  _bindPeerReconnect(peerInstance) {
    peerInstance.on('disconnected', () => {
      if (this.peer !== peerInstance || this._manualDisconnect || peerInstance.destroyed) return;
      this._peerReconnectTimer = setTimeout(() => {
        if (this.peer === peerInstance && !this._manualDisconnect && !peerInstance.destroyed && peerInstance.disconnected) {
          try {
            peerInstance.reconnect();
          } catch (e) {
            console.warn('Peer reconnect attempt error:', e);
          }
        }
      }, 600);
    });
  }

  /**
   * Initialize Host Peer
   */
  createRoom(roomId) {
    this._destroyCurrentPeer();
    this._manualDisconnect = false;
    this._connectAttempts = 0;

    this.roomId = (roomId || MultiplayerManager.generateRoomId()).trim().toUpperCase();
    this.role = 'host';
    this.isPartyReady = false;
    const peerId = MultiplayerManager.getHostPeerId(this.roomId);

    this.callbacks.onStatusChange('connecting', `Creating Room ${this.roomId}...`);

    try {
      const peerInstance = new Peer(peerId, PEER_ICE_CONFIG);
      this.peer = peerInstance;

      // Signaling open watchdog: recovers automatically if 0.peerjs.com WebSocket hangs during handshake
      this._signalingWatchdogTimer = setTimeout(() => {
        if (this.peer === peerInstance && !peerInstance.open && !peerInstance.destroyed && !this._manualDisconnect) {
          if (this._hostOpenRetries < 3) {
            this._hostOpenRetries++;
            this.createRoom(this.roomId);
          } else {
            this.callbacks.onStatusChange('error', 'Signaling server timed out. Check internet connection.');
          }
        }
      }, 5000);

      peerInstance.on('open', () => {
        if (this.peer !== peerInstance) return;
        this._hostOpenRetries = 0;
        if (this._signalingWatchdogTimer) {
          clearTimeout(this._signalingWatchdogTimer);
          this._signalingWatchdogTimer = null;
        }
        this.callbacks.onStatusChange('waiting', `Room ${this.roomId} ready! Waiting for Player 2...`);
      });

      peerInstance.on('connection', (conn) => {
        if (this.peer !== peerInstance || this._manualDisconnect) {
          try { conn.close(); } catch {}
          return;
        }

        // Cleanly close any stale/half-open prior connection before accepting the active guest
        if (this.connection && this.connection !== conn) {
          const staleConn = this.connection;
          this.connection = null;
          if (this.fastChannel) {
            try { this.fastChannel.close(); } catch {}
            this.fastChannel = null;
          }
          try { staleConn.close(); } catch {}
        }

        this._clearConnectionTimers();
        this.isConnected = false;
        this.isPartyReady = false;
        this._openedFiredForConn = null;
        this.connection = conn;
        this.setupConnectionHandlers(conn);
      });

      this._bindPeerReconnect(peerInstance);

      peerInstance.on('error', (err) => {
        if (this.peer !== peerInstance) return;
        console.warn('Peer error (host):', err);
        if (err.type === 'unavailable-id') {
          const freshId = MultiplayerManager.generateRoomId();
          this.createRoom(freshId);
          if (this.callbacks.onRoomIdUpdated) {
            this.callbacks.onRoomIdUpdated(freshId);
          }
        } else if (err.type === 'network' || err.type === 'socket-error' || err.type === 'server-error') {
          this.callbacks.onStatusChange('connecting', 'Reconnecting signaling server...');
        } else {
          this.callbacks.onStatusChange('error', `Connection error: ${err.type}`);
        }
      });
    } catch (e) {
      this.callbacks.onStatusChange('error', `Failed to initialize PeerJS: ${e.message}`);
    }

    return this.roomId;
  }

  /**
   * Initialize Client Peer and connect to Host using zero-overhead Raw binary DataChannel
   * with automatic retry on host-not-ready / ICE timeout.
   */
  joinRoom(roomId, _signalingAttempt = 0) {
    this._destroyCurrentPeer();
    this._manualDisconnect = false;
    this._connectAttempts = 0;

    this.roomId = roomId.trim().toUpperCase();
    this.role = 'client';
    this.isPartyReady = false;
    const randomSuffix = Math.random().toString(36).substring(2, 7);
    const clientId = `tt-${this.roomId.toLowerCase()}-client-${randomSuffix}`;
    const hostPeerId = MultiplayerManager.getHostPeerId(this.roomId);

    this.callbacks.onStatusChange('connecting', `Connecting to Room ${this.roomId}...`);

    try {
      const peerInstance = new Peer(clientId, PEER_ICE_CONFIG);
      this.peer = peerInstance;

      // Signaling open watchdog: recovers if 0.peerjs.com WebSocket stalls during initial open
      this._signalingWatchdogTimer = setTimeout(() => {
        if (this.peer === peerInstance && !peerInstance.open && !peerInstance.destroyed && !this._manualDisconnect) {
          if (_signalingAttempt < 3) {
            this.joinRoom(this.roomId, _signalingAttempt + 1);
          } else {
            this.callbacks.onStatusChange('error', 'Signaling server timed out. Check internet connection.');
          }
        }
      }, 5000);

      peerInstance.on('open', () => {
        if (this.peer !== peerInstance || this._manualDisconnect) return;
        if (this._signalingWatchdogTimer) {
          clearTimeout(this._signalingWatchdogTimer);
          this._signalingWatchdogTimer = null;
        }
        this._attemptHostConnect(hostPeerId);
      });

      this._bindPeerReconnect(peerInstance);

      peerInstance.on('error', (err) => {
        if (this.peer !== peerInstance || this._manualDisconnect) return;
        console.warn('Peer error (client):', err);

        if (err.type === 'peer-unavailable') {
          this._scheduleClientRetry(`Waiting for Room ${this.roomId}...`);
        } else if (err.type === 'network' || err.type === 'socket-error' || err.type === 'server-error') {
          this._scheduleClientRetry(`Reconnecting to Room ${this.roomId}...`);
        } else {
          this.callbacks.onStatusChange('error', `Failed to reach Room ${this.roomId}: ${err.type}`);
        }
      });
    } catch (e) {
      this.callbacks.onStatusChange('error', `Client error: ${e.message}`);
    }

    return this.roomId;
  }

  _attemptHostConnect(hostPeerId) {
    if (!this.peer || this.peer.destroyed || this._manualDisconnect || this.role !== 'client') return;
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {}
      return;
    }

    if (this._iceWatchdogTimer) {
      clearTimeout(this._iceWatchdogTimer);
      this._iceWatchdogTimer = null;
    }

    if (this.fastChannel) {
      try { this.fastChannel.close(); } catch {}
      this.fastChannel = null;
    }
    if (this.connection) {
      const stale = this.connection;
      this.connection = null;
      try { stale.close(); } catch {}
    }

    this._openedFiredForConn = null;

    try {
      // PeerJS v1.5+ requires 'raw' for zero-overhead raw binary ArrayBuffer transport
      // ('none' is a TypeScript enum alias only and throws a runtime constructor TypeError)
      const conn = this.peer.connect(hostPeerId, {
        reliable: true,
        serialization: 'raw',
      });

      if (!conn) {
        this._scheduleClientRetry(`Retrying connection to ${this.roomId}...`);
        return;
      }

      this.connection = conn;
      this.setupConnectionHandlers(conn);

      // Watchdog: if ICE checks stall behind strict NAT or race conditions, recover automatically
      this._iceWatchdogTimer = setTimeout(() => {
        if (this.connection === conn && !this.isConnected && !this._manualDisconnect) {
          const iceState = conn.peerConnection?.iceConnectionState;
          if (iceState === 'checking' && typeof conn.peerConnection?.restartIce === 'function' && this._connectAttempts < 2) {
            try {
              conn.peerConnection.restartIce();
            } catch {}
          }
          this._scheduleClientRetry(`Searching route to Room ${this.roomId}...`);
        }
      }, 4500);
    } catch (e) {
      console.warn('Client connect attempt failed:', e);
      this._scheduleClientRetry(`Retrying Room ${this.roomId}...`);
    }
  }

  _scheduleClientRetry(statusMessage) {
    if (this.role !== 'client' || this._manualDisconnect || this.isConnected || !this.roomId) return;
    if (this._retryTimer) return; // Already scheduled

    if (this._connectAttempts >= this._maxConnectAttempts) {
      this._clearConnectionTimers();
      this.callbacks.onStatusChange('error', `Could not reach Room ${this.roomId}. Check code or network.`);
      return;
    }

    this._connectAttempts++;
    const delayMs = Math.min(2000, 500 + this._connectAttempts * 250);
    this.callbacks.onStatusChange('connecting', `${statusMessage} (attempt ${this._connectAttempts})`);

    const hostPeerId = MultiplayerManager.getHostPeerId(this.roomId);
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      this._attemptHostConnect(hostPeerId);
    }, delayMs);
  }

  _dispatchInboundData(data) {
    if (data instanceof ArrayBuffer) {
      if (data.byteLength % 4 !== 0) return;
      const arr = new Float32Array(data);
      if (!this._handleInternalPingPong(arr)) {
        this.callbacks.onDataReceived(arr);
      }
    } else if (ArrayBuffer.isView(data)) {
      let arr;
      if (data instanceof Float32Array) {
        arr = data;
      } else {
        if (data.byteLength % 4 !== 0) return;
        arr = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
      }
      if (!this._handleInternalPingPong(arr)) {
        this.callbacks.onDataReceived(arr);
      }
    } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      data.arrayBuffer().then((buf) => {
        if (buf.byteLength % 4 !== 0) return;
        const arr = new Float32Array(buf);
        if (!this._handleInternalPingPong(arr)) {
          this.callbacks.onDataReceived(arr);
        }
      }).catch((err) => console.warn('Blob unpack error:', err));
    } else {
      this.callbacks.onDataReceived(data);
    }
  }

  _handleInternalPingPong(arr) {
    if (!(arr instanceof Float32Array) || arr[0] !== PACKET_TYPES.CONTROL) {
      return false;
    }
    const action = arr[1];
    if (action === CONTROL_ACTIONS.PING) {
      this.sendControl(CONTROL_ACTIONS.PONG, arr[2]);
      return true;
    }
    if (action === CONTROL_ACTIONS.PONG) {
      const seq = arr[2];
      if (seq === this._pingSeq && this._pingSentPerf > 0) {
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.latencyMs = Math.max(1, Math.round(nowPerf - this._pingSentPerf));
        if (this.callbacks.onLatencyUpdate) {
          this.callbacks.onLatencyUpdate(this.latencyMs);
        }
        this.callbacks.onStatusChange(
          'connected',
          `Direct P2P connected · ${this.latencyMs} ms RTT`
        );
      }
      return true;
    }
    return false;
  }

  _startPingLoop() {
    if (this._pingTimer) clearInterval(this._pingTimer);
    const sendPing = () => {
      if (!this.isConnected || !this.connection || !this.connection.open) return;
      this._pingSeq = (this._pingSeq + 1) % 65535;
      this._pingSentPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.sendControl(CONTROL_ACTIONS.PING, this._pingSeq);
    };
    setTimeout(sendPing, 200);
    this._pingTimer = setInterval(sendPing, 2000);
  }

  setupConnectionHandlers(conn = null) {
    const activeConn = conn || this.connection;
    if (!activeConn) return;

    this._setupFastChannel(activeConn);

    const handleOpen = () => {
      if (this.connection !== activeConn) return;
      if (this._openedFiredForConn === activeConn) return;
      this._openedFiredForConn = activeConn;

      if (this._retryTimer) {
        clearTimeout(this._retryTimer);
        this._retryTimer = null;
      }
      if (this._iceWatchdogTimer) {
        clearTimeout(this._iceWatchdogTimer);
        this._iceWatchdogTimer = null;
      }

      this._setupFastChannel(activeConn);

      this.isConnected = true;
      this._connectAttempts = 0;
      this.callbacks.onStatusChange('connected', `Connected to peer in Room ${this.roomId}!`);
      this.callbacks.onConnected(this.role, activeConn.peer);
      this._startPingLoop();

      // Client immediately sends PARTY_JOINED and repeats gently until PARTY_ACK is received
      if (this.role === 'client') {
        this.sendControl(CONTROL_ACTIONS.PARTY_JOINED);
        let handshakeTries = 0;
        if (this._handshakeTimer) clearInterval(this._handshakeTimer);
        this._handshakeTimer = setInterval(() => {
          handshakeTries++;
          if (
            this.connection !== activeConn ||
            !this.isConnected ||
            this.isPartyReady ||
            handshakeTries >= 30
          ) {
            clearInterval(this._handshakeTimer);
            this._handshakeTimer = null;
            return;
          }
          this.sendControl(CONTROL_ACTIONS.PARTY_JOINED);
        }, 250);
      }
    };

    activeConn.on('open', handleOpen);

    activeConn.on('data', (data) => {
      if (this.connection !== activeConn) return;
      this._dispatchInboundData(data);
    });

    activeConn.on('iceStateChanged', (iceState) => {
      if (this.connection !== activeConn) return;
      if (iceState === 'connected' || iceState === 'completed') {
        if (this._iceWatchdogTimer) {
          clearTimeout(this._iceWatchdogTimer);
          this._iceWatchdogTimer = null;
        }
      } else if (iceState === 'failed') {
        if (!this.isConnected && this.role === 'client' && !this._manualDisconnect) {
          this._scheduleClientRetry(`NAT traversal retry for Room ${this.roomId}...`);
        } else if (typeof activeConn.peerConnection?.restartIce === 'function') {
          try {
            activeConn.peerConnection.restartIce();
          } catch {}
        }
      }
    });

    activeConn.on('close', () => {
      if (this.connection !== activeConn) return;

      const wasConnected = this.isConnected;
      this._clearConnectionTimers();
      if (this.fastChannel) {
        try { this.fastChannel.close(); } catch {}
        this.fastChannel = null;
      }

      // If client closed BEFORE opening (e.g. host briefly busy), attempt auto-retry
      if (!wasConnected && this.role === 'client' && !this._manualDisconnect) {
        this.isConnected = false;
        this.isPartyReady = false;
        this._scheduleClientRetry(`Reconnecting to Room ${this.roomId}...`);
        return;
      }

      this.isConnected = false;
      this.isPartyReady = false;
      this.latencyMs = null;
      this.callbacks.onStatusChange('disconnected', 'Peer disconnected.');
      this.callbacks.onDisconnected();
      if (this.callbacks.onPartyLeft) {
        this.callbacks.onPartyLeft();
      }
    });

    activeConn.on('error', (err) => {
      if (this.connection !== activeConn) return;
      console.warn('DataChannel error:', err);
      if (!this.isConnected && this.role === 'client' && !this._manualDisconnect) {
        this._scheduleClientRetry(`Retrying connection to Room ${this.roomId}...`);
      } else {
        this.callbacks.onStatusChange('error', `DataChannel error: ${err}`);
      }
    });

    // Catch already-open DataConnections synchronously
    if (activeConn.open) {
      handleOpen();
    }
  }

  /**
   * Broadcast compact 32-byte binary control packet (reliable ordered channel)
   */
  sendControl(action, param1 = 0, param2 = 0) {
    const packet = new Float32Array(8);
    packet[0] = PACKET_TYPES.CONTROL;
    packet[1] = action;
    packet[2] = param1;
    packet[3] = param2;
    packet[4] = (Date.now() % 1000000) / 1000.0;
    this.send(packet);
  }

  /**
   * Broadcast continuous 60Hz game physics / position state over the unordered/unreliable
   * UDP-mode fastChannel for minimal latency with zero HOL blocking.
   * Automatically falls back to the primary Raw DataChannel when fastChannel is not open.
   */
  sendFast(payload) {
    if (this.fastChannel && this.fastChannel.readyState === 'open') {
      // Backpressure guard: drop stale state frame instead of queueing bufferbloat latency
      if (this.fastChannel.bufferedAmount > 32768) return;
      try {
        this.fastChannel.send(toTightArrayBuffer(payload));
        return;
      } catch {}
    }
    this.send(payload);
  }

  /**
   * Broadcast binary packet over the reliable PeerJS Raw DataChannel
   * Transmits raw ArrayBuffer directly (zero JSON.stringify / MsgPack overhead)
   */
  send(payload) {
    if (!this.connection || !this.connection.open) return;

    if (payload instanceof Float32Array || ArrayBuffer.isView(payload) || payload instanceof ArrayBuffer) {
      this.connection.send(toTightArrayBuffer(payload));
    } else if (typeof payload === 'object') {
      const packet = new Float32Array(8);
      packet[0] = PACKET_TYPES.POSITION_STATE;
      if (payload.scores) {
        packet[0] = PACKET_TYPES.SCORE_UPDATE;
        packet[1] = payload.scores[0] || 0;
        packet[2] = payload.scores[1] || 0;
        packet[3] = payload.server || 1;
      }
      this.connection.send(packet.buffer);
    }
  }

  disconnect() {
    this._manualDisconnect = true;
    if (this.isConnected && this.connection && this.connection.open) {
      try {
        this.sendControl(CONTROL_ACTIONS.LEAVE_PARTY);
      } catch (e) {}
    }
    this._destroyCurrentPeer();
    this.role = null;
    this.roomId = null;
  }
}
