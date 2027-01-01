import { ADDRESS_PREFIX, IS_TESTNET } from "./network.js";
import { loadKaspaModule } from "./wasm-loader.js";
import { maxFeerate } from "./kachat-names/codec.js";
import { borshEndpoint, clearNodeRegistry, connectRpc, createStandbyRpc, disconnectRpc, forgetEndpoint, getNodeRegistrySnapshot, isRpcConnectionError, markBadNode, probeRpc, recordFailover } from "./rpc.js";
import { keepaliveIntervalMs, keepaliveProbeDue, browserOffline, blockAddedSuspended, BLOCK_ADDED_HIDDEN_GRACE_MS } from "./node-keepalive.js";
import { QUANTUM_CHANGE_UNAVAILABLE } from "./quantum.js";
import { generateWallet, generateMnemonicWallet, generateMnemonicPhrase, importMnemonic, importMnemonicWithFamily, deriveIdentityAddressRange, importPrivateKey, deriveSpendingWallet, deriveSpendingAddressRange, spendingDerivationPath, normalizeSourceFamily, sourceFamilyPathDescription, WALLET_SOURCE_FAMILIES } from "./wallet.js";
import { tellOwnChange, sendPayloadToSelf, getBalance, sendKaspa, sendMaxKaspa, estimateMaxSend, sweepAllToSelf, estimateOnchainFee, estimateSendFeeDetail, sendPayloadTransaction , estimateOnchainFeeDetail, submitConfirmingAcceptance, excludeJustSpentUtxos, transactionSpends, SEND_OUTCOME_UNKNOWN, planMultiSend, buildMultiSendTx, multiSendLeaving, sanitizeUtxoEntries, excludeCovenantUtxos, isCovenantUtxo, excludeReservedUtxos, checkFeeAgainstReview, sendFeeChangedError, noteSubmittedTransaction, submittedTransactionSnapshot, isTransactionKnown, quantumCoinsLeftBehind } from "./transactions.js";
import { coinAddressFinder } from "./coin-address.js";
import { buildRaisedSlowSend, slowSendOutputAddress, slowSendFailure } from "./slow-sends.js";
import { kasToSompi, checkedUtxoAnswer, clampMessageFeeKas } from "./amounts.js";
import { makeQrPayload, drawKaspaQr } from "./qr.js";
import { createMessageEnvelope, createEncryptedMessageEnvelope, createEncryptedHandshakeEnvelope, createSelfStashEnvelope, sendMessagePreview, sendMessageOnchain, sendHandshakeOnchain, sendSelfStashOnchain, SELF_STASH_ACCOUNT_CHANGED, SEND_ACCOUNT_CHANGED, sendAccountMismatch } from "./messages.js";
import { verifyIncomingPayment, buildConversationSyncPlan, syncConversationPreview, syncConversationFromIndexerWithLegacyAliases, syncIncomingHandshakesFromIndexer, syncOutgoingHandshakesFromIndexer, syncSentMessagesFromIndexer, sentPaymentMemoFromPayload, syncIncomingPaymentsFromRest, checkIncomingRestPayment, syncSelfStashFromChain, fetchSavedHandshakeNotes, testKasiaIndexer, probeInboxSupport, fetchInboxMessages, DEFAULT_KASIA_INDEXER_URL } from "./sync.js";
import { KASIA_PROTOCOL, KASIA_INTEGRATION_STATUS, buildCommMessage, buildEncryptedCommMessage, makeKasiaCommPayload, parseKasiaPayloadHex, decodePayload, inboxTagFor, buildEncryptedPaymentPayload, sealPaymentRecord } from "./kasia-protocol.js";
import { loadKasiaCipher, isKasiaCipherLoaded, encryptKasiaMessage, encryptKasiaContextualMessage, decryptKasiaMessage, decryptSentKasiaMessage, deriveKasiaAliases } from "./kasia-cipher.js";
import { openQuantumSafe, sealQuantumSafe, sealSelf, boxTo, quantumSafeKind, bytesToHex as qsHex, hexToBytes as qsBytes } from "./quantum-safe.js";
import { mediaEnvelopeFromFrame, mediaFrameForEnvelope } from "./media-frame.js";
import { requireKaspa, NETWORK_ID } from "./utils.js";
import { getEndpoint } from "./endpoints.js";
import { queryGroupMessages, queryGroupMessagesSince, queryGroupControlByRecipient, queryGroupControlByRecipientPage, queryGroupControlBySender } from "./group-indexer.js";
import { chainHistory } from "./chain-history.js";
import { shouldSkipIndexer, isIndexerDown } from "./indexer-health.js";
import { createInboxBlockScan, groupRowsFromBlock, provenTxSender, PROOF_RETRY_DELAYS_MS } from "./outage-scan.js";
import { blockFromBlockAddedEvent, extractBroadcastHitsFromBlock, normalizeBroadcastChannel, BroadcastSenderVerifier, BROADCAST_SENDER } from "./broadcasts.js";
import { looksLikeName as nsLooksLikeName, resolveEverywhere as nsResolveEverywhere, primary as nsPrimary } from "./name-services.js";
import { resumePendingKnsReveals, resumePendingKnsTransfers } from "./kns-reveal-recovery.js";

// A displayed total fee in KAS (a string or a number) as exact sompi; null = "the network floor".
// An unreadable one is an error, never a silently different fee (iOS IOS-010).
function totalFeeSompiFrom(totalFeeKas) {
  if (totalFeeKas == null) return null;
  const sompi = kasToSompi(totalFeeKas);
  if (sompi == null) throw new Error("The network fee is not a valid amount.");
  return sompi;
}

// The address a spending send was shown for must be the one its index derives to now (K 5d9bb760
// sendFromSpendingAddress(expectedAddress:), audit 2026-12-01 L1): an index acted on after an
// account change would sign from another address. Null skips the check.
export const SPENDING_ADDRESS_CHANGED = "This address isn't part of the account you're signed in to.";
function requireSpendingAddress(spending, expectedAddress) {
  if (expectedAddress == null) return;
  if (String(expectedAddress).trim().toLowerCase() !== String(spending?.address || "").toLowerCase()) throw new Error(SPENDING_ADDRESS_CHANGED);
}

// The optional Max-send settings a caller may pass (see sendMax), and nothing else.
function maxSendOptions({ extraFeeSompi = 0, manualUtxos = null, payload = null, expectedAmountSompi = null, expectedOutpoints = null } = {}) {
  return { extraFeeSompi, manualUtxos, payload, expectedAmountSompi, expectedOutpoints };
}

/** A node UTXO entry (the WASM SDK's UtxoEntryReference, or a plain IUtxoEntry) as a plain object
 *  with its covenant id (hex or null); see KaspaEngine.getUtxosWithCovenants. */
function plainUtxo(e) {
  const inner = e?.entry ?? e?.utxoEntry ?? null;
  const pick = (k) => e?.[k] ?? inner?.[k];
  const outpoint = pick("outpoint") || {};
  const spk = pick("scriptPublicKey");
  let script = "";
  let scriptVersion = 0;
  if (spk && typeof spk === "object") {
    script = String(spk.script ?? spk.scriptPublicKey ?? "");
    scriptVersion = Number(spk.version ?? 0);
  } else if (typeof spk === "string") {
    // the SDK's string form is the 2-byte version (4 hex digits) followed by the script
    scriptVersion = parseInt(spk.slice(0, 4), 16) || 0;
    script = spk.slice(4);
  }
  const cov = inner?.covenantId ?? e?.covenantId ?? null;
  const covenantId = cov == null ? null : String(typeof cov === "string" ? cov : cov.toString()).toLowerCase();
  return {
    outpoint: { transactionId: String(outpoint.transactionId ?? "").toLowerCase(), index: Number(outpoint.index ?? 0) },
    amount: BigInt(pick("amount") ?? 0),
    scriptPublicKey: script.toLowerCase(),
    scriptVersion,
    blockDaaScore: BigInt(pick("blockDaaScore") ?? 0),
    isCoinbase: Boolean(pick("isCoinbase")),
    covenantId: covenantId || null,
  };
}

/** How long a node's last answer stands for "it's up" before connect() asks it again (audit 2026-12-07 M15). */
const RPC_FRESH_MS = 10_000;
export class KaspaEngine {
  constructor({ log = () => {} } = {}) {
    this.log = log;
    this.kaspa = null;
    this.rpc = null;
    this.standbyRpc = null;
    this.privateKey = null;
    this.privateKeyHex = null;
    this.address = null;
    this.currentUtxos = [];
    this.cipher = null;
    this.rpcConnectPromise = null;
    this.standbyConnectPromise = null;
    this.failoverPromise = null;
    // The wallet subscription start running now, and which processor's events count (iOS
    // 410ee4b, IOS-071): starts run one at a time, and a replaced processor is never heard again.
    this.walletSubscriptionInFlight = null;
    this.walletSubscriptionGeneration = 0;
    this.rpcHeartbeatTimer = null;
    // Backstop poll that catches a silently-wedged node. The primary "node dropped"
    // signal is now the subscription disconnect event (see scheduleImmediateFailover),
    // so this can be relatively relaxed without hurting recovery speed. Its interval is K's
    // keepalive (15 s, 45 s on an expensive connection: rpcHeartbeatIntervalMs, K 961fc05a).
    this.lastNodeNotificationAt = 0;
    this.heartbeatTickRunning = false;
    // The block stream held off while the page is hidden (installPageLifecycleHooks).
    this.pageLifecycleHooked = false;
    this.pageHiddenSince = 0;
    this.blockScanHiddenTimer = null;
    this.blockScanSuspended = false;
    this.immediateFailoverTimer = null;
    this.connectionListeners = new Set();
    this.subscriptionListeners = new Set();
    this.walletActivityListeners = new Set();
    /** the running coin watch: { rpc, handlers } (performStartWalletSubscription) */
    this.utxoWatch = null;
    this.utxoSubscriptionRpc = null;
    /** the addresses it asked the node for (widened in place, iOS 2a99afc) */
    this.utxoTrackedAddresses = [];
    this.subscriptionAddresses = [];
    this.subscriptionState = {
      status: "idle",
      address: "",
      addresses: [],
      contactCount: 0,
      endpoint: "",
      lastEventType: "",
      lastEventAt: 0,
      lastError: "",
      updatedAt: Date.now(),
    };
    this.connectionState = {
      primary: "idle",
      standby: "idle",
      failover: "idle",
      primaryEndpoint: "",
      standbyEndpoint: "",
      lastError: "",
      updatedAt: Date.now(),
    };
    // Live broadcast block scanning (see the block-scan section below). Empty wanted set =
    // no subscription at all, so an idle app does zero block work.
    this.blockScanChannels = new Set();
    this.blockScanListeners = new Set();
    this.blockScanRpc = null;
    this.blockScanHandler = null;
    this.blockScanReconnectHandler = null;
    this.blockScanStartPromise = null;
    this.blockScanUnusableLogged = false;
    // Other readers of the same block stream, for while the indexer is down (see the outage
    // section below). Public rooms and these share the one node subscription.
    this.blockScanClients = new Set();
    this.inboxBlockScan = null;
    this.groupBlockScan = null;
    this.outageProofRetryDelaysMs = PROOF_RETRY_DELAYS_MS;
    // Who really sent a public-chat post (audit DSK-045): input 0's address, accepted only when
    // output 0 pays it back. Shared by the block stream and indexer-row verification.
    this.broadcastSenderVerifier = new BroadcastSenderVerifier({ log: (message) => this.log(message) });
    this.blockScanState = {
      status: "idle",   // idle | starting | scanning | error | unsupported
      channels: [],
      endpoint: "",
      lastBlockAt: 0,
      lastHitAt: 0,
      lastError: "",
      updatedAt: Date.now(),
    };
  }

  // -------------------------------------------------------------------------
  // Live broadcast block scanning
  //
  // The broadcast indexer only serves the curated rooms. A user-created room has no
  // history service anywhere, so its only delivery path is the chain itself: subscribe to
  // the node's block-added notifications and pick broadcast payloads out of the blocks as
  // they land (iOS BroadcastService does exactly this). LIVE ONLY by construction - the
  // stream carries what is being mined now, never history.
  //
  // Gated by a wanted set the UI owns (`setBroadcastScanChannels`): rooms whose screen is
  // open plus rooms with always-listen on. Empty set => unsubscribed and detached.
  // -------------------------------------------------------------------------

  /** Subscribe to live broadcast hits. The listener gets an array of rows shaped exactly
   *  like the indexer's (`{ txId, channel, senderAddress, content, blockTime }`), already
   *  filtered to the wanted channels, with `senderAddress` VERIFIED from input 0 (DSK-045;
   *  forged or unverifiable posts never arrive). Returns an unsubscribe function. */
  onBroadcastBlockHits(listener) {
    if (typeof listener !== "function") return () => {};
    this.blockScanListeners.add(listener);
    return () => this.blockScanListeners.delete(listener);
  }

  broadcastScanSnapshot() {
    return { ...this.blockScanState, active: Boolean(this.blockScanHandler && this.blockScanRpc) };
  }

  setBroadcastScanState(patch = {}) {
    this.blockScanState = { ...this.blockScanState, ...patch, updatedAt: Date.now() };
  }

  /** True when this WASM build can stream blocks at all. Checked before promising the UI
   *  anything: a build without block-added notifications simply cannot do live rooms. */
  supportsBroadcastBlockScan() {
    const rpc = this.rpc;
    if (!rpc) return typeof this.kaspa?.RpcClient?.prototype?.subscribeBlockAdded === "function";
    return typeof rpc.subscribeBlockAdded === "function" && typeof rpc.addEventListener === "function";
  }

  /** Replaces the wanted set. Starts the subscription when it becomes non-empty and tears it
   *  down when it becomes empty. Idempotent - safe to call on every UI state change. */
  setBroadcastScanChannels(channels = []) {
    const next = new Set((Array.isArray(channels) ? channels : [])
      .map((name) => normalizeBroadcastChannel(name))
      .filter(Boolean));
    const same = next.size === this.blockScanChannels.size
      && [...next].every((name) => this.blockScanChannels.has(name));
    this.blockScanChannels = next;
    this.setBroadcastScanState({ channels: [...next] });
    if (same) return this.broadcastScanSnapshot();
    if (!this.blockScanWanted()) {
      queueMicrotask(() => { this.detachBroadcastBlockScan().catch(() => {}); });
    } else if (!this.blockScanHandler || this.blockScanRpc !== this.rpc) {
      queueMicrotask(() => { this.startBroadcastBlockScan().catch(() => {}); });
    }
    return this.broadcastScanSnapshot();
  }

  /** A block carried a broadcast payload we could not turn into a message row. That is the
   *  one way live rooms can fail silently, so say it out loud - once per session, since it
   *  would otherwise repeat on every block. */
  reportUnusableBroadcastPayload(reason) {
    if (this.blockScanUnusableLogged) return;
    this.blockScanUnusableLogged = true;
    const message = `Live broadcast scan read a broadcast payload it could not use: ${reason}.`;
    this.log(message);
    this.setBroadcastScanState({ lastError: message });
  }

  /** Off the hot path: one block in, zero or more hits out, fanned out to the listeners.
   *  Almost every block has no broadcast payload, so this returns after a cheap prefix scan.
   *
   *  Only posts whose sender is VERIFIED reach the listeners (DSK-045): input 0 spends from
   *  the same address output 0 pays, and that address is the sender. A forged post (output 0
   *  pays someone else) is dropped and logged with its txid; one whose input address is not
   *  known yet is looked up (REST, with retries) and delivered later only if it verifies -
   *  it is never shown under output 0's address. */
  handleBlockAddedEvent(event) {
    if (this.blockScanRpc && this.blockScanRpc === this.rpc) this.noteNodeSpoke();
    if (this.blockScanClients.size) {
      const block = blockFromBlockAddedEvent(event);
      if (block) for (const client of [...this.blockScanClients]) { try { client(block); } catch { /* the others still read it */ } }
    }
    if (this.blockScanChannels.size === 0) return;
    this.blockScanState.lastBlockAt = Date.now();
    const verifier = this.broadcastSenderVerifier;
    let hits = [];
    try {
      hits = extractBroadcastHitsFromBlock(this.kaspa, event, {
        networkId: NETWORK_ID,
        onUnusable: (reason) => this.reportUnusableBroadcastPayload(reason),
        resolveOutpointAddress: (transactionId, index) => verifier.outpointAddress(transactionId, index),
      });
    } catch (error) {
      this.setBroadcastScanState({ lastError: error?.message || String(error) });
      return;
    }
    if (hits.length === 0) return;
    // Every broadcast's outputs, wanted room or not: the poster's next post usually spends one.
    for (const hit of hits) verifier.rememberOutputs(hit.txId, hit.outputAddresses);
    const wanted = hits.filter((hit) => this.blockScanChannels.has(hit.channel));
    if (wanted.length === 0) return;
    this.setBroadcastScanState({ status: "scanning", lastHitAt: Date.now(), lastError: "" });
    const ready = [];
    for (const hit of wanted) {
      const judged = verifier.settleHit(hit);
      if (judged.verdict === BROADCAST_SENDER.VERIFIED) ready.push(this.verifiedBroadcastRow(hit, judged));
      else if (judged.verdict === BROADCAST_SENDER.FORGED) verifier.logDropped(hit.txId, hit.channel, BroadcastSenderVerifier.dropReason(judged));
      else this.verifyBroadcastHitLater(hit);
    }
    if (ready.length) this.emitBroadcastHits(ready);
  }

  /** The row listeners get: the indexer's shape, with the verified sender. */
  verifiedBroadcastRow(hit, judged) {
    return { txId: hit.txId, channel: hit.channel, senderAddress: judged.senderAddress, content: hit.content, blockTime: hit.blockTime };
  }

  emitBroadcastHits(rows) {
    for (const listener of this.blockScanListeners) {
      try { listener(rows); } catch { /* a bad listener must not kill the stream */ }
    }
  }

  /** A live post whose input address is not known locally: ask the REST API (with retries),
   *  deliver it if it verifies, drop + log it otherwise. */
  verifyBroadcastHitLater(hit) {
    const verifier = this.broadcastSenderVerifier;
    verifier.verifyHit(hit).then((judged) => {
      if (judged.verdict === BROADCAST_SENDER.VERIFIED) this.emitBroadcastHits([this.verifiedBroadcastRow(hit, judged)]);
      else verifier.logDropped(hit.txId, hit.channel, BroadcastSenderVerifier.dropReason(judged));
    }).catch(() => verifier.logDropped(hit.txId, hit.channel, BroadcastSenderVerifier.dropReason(null)));
  }

  /** Final sender verdict for a public-chat txid, if this engine has one:
   *  `{ verdict: "verified" | "forged", senderAddress }` or null. */
  broadcastSenderVerdict(txId) {
    return this.broadcastSenderVerifier.verdictFor(txId);
  }

  /** Verifies public-chat rows read from an indexer against the chain (REST): resolves
   *  `{ accepted, forged, unknown }`, `accepted` carrying the verified `senderAddress`. */
  verifyBroadcastRows(rows, options = {}) {
    return this.broadcastSenderVerifier.verifyRows(rows, options);
  }

  async startBroadcastBlockScan() {
    if (!this.blockScanWanted()) return null;
    if (!this.kaspa) return null;
    if (this.blockScanStartPromise) return this.blockScanStartPromise;

    this.blockScanStartPromise = (async () => {
      // Never reject: this runs from microtasks and lifecycle hooks, and the node being
      // momentarily unreachable is normal (the heartbeat backstop retries).
      let rpc = null;
      try { rpc = await this.connect(); }
      catch (error) {
        this.setBroadcastScanState({ status: "error", lastError: error?.message || String(error) });
        return null;
      }
      // Every room closed while the node was being reached: nothing to start.
      if (!this.blockScanWanted()) return null;
      if (typeof rpc?.subscribeBlockAdded !== "function" || typeof rpc?.addEventListener !== "function") {
        this.setBroadcastScanState({
          status: "unsupported",
          lastError: "This Rusty Kaspa WASM build has no block-added notifications, so live-only rooms cannot receive messages.",
        });
        this.log("Broadcast live scan unavailable: this WASM build exposes no block-added subscription.");
        return null;
      }
      // Same node, listeners still attached: just make sure the node-side subscription is
      // live (re-sending it is harmless and covers a socket that reconnected under us).
      if (this.blockScanRpc === rpc && this.blockScanHandler) {
        try { await rpc.subscribeBlockAdded(); this.setBroadcastScanState({ status: "scanning", lastError: "" }); }
        catch (error) { this.setBroadcastScanState({ status: "error", lastError: error?.message || String(error) }); }
        return rpc;
      }

      await this.detachBroadcastBlockScan({ keepStatus: true });
      this.setBroadcastScanState({ status: "starting", endpoint: rpc.url || "", lastError: "" });
      const handler = (event) => this.handleBlockAddedEvent(event);
      // The WASM client can reconnect its own socket without this.rpc ever changing, which
      // silently drops the node-side subscription. Re-send it whenever the socket comes up.
      const reconnectHandler = () => {
        if (!this.blockScanWanted()) return;
        Promise.resolve()
          .then(() => rpc.subscribeBlockAdded())
          .then(() => this.setBroadcastScanState({ status: "scanning", lastError: "" }))
          .catch((error) => this.setBroadcastScanState({ status: "error", lastError: error?.message || String(error) }));
      };
      try {
        rpc.addEventListener("block-added", handler);
        rpc.addEventListener("connect", reconnectHandler);
        this.blockScanRpc = rpc;
        this.blockScanHandler = handler;
        this.blockScanReconnectHandler = reconnectHandler;
        await rpc.subscribeBlockAdded();
        // Every room closed while the subscription was on its way: the stop that ran meanwhile may
        // have found nothing to undo yet, or unsubscribed before this subscribe landed. Undone
        // here, or the node would stream every block to an app watching no room.
        if (!this.blockScanWanted()) {
          const stillAttached = this.blockScanRpc === rpc;
          await this.detachBroadcastBlockScan();
          if (!stillAttached) { try { await rpc.unsubscribeBlockAdded(); } catch { /* node already gone */ } }
          return null;
        }
        this.setBroadcastScanState({ status: "scanning", endpoint: rpc.url || "", lastError: "" });
        this.log(`Live broadcast scan on for ${this.blockScanChannels.size} room(s) via ${rpc.url || "the connected node"}`);
        return rpc;
      } catch (error) {
        await this.detachBroadcastBlockScan({ keepStatus: true });
        this.setBroadcastScanState({ status: "error", lastError: error?.message || String(error) });
        this.log("Live broadcast scan failed to start:", error?.message || error);
        return null;
      }
    })();

    try { return await this.blockScanStartPromise; }
    finally { this.blockScanStartPromise = null; }
  }

  /** Removes the listeners and unsubscribes on the node. Keeps the wanted set, so a
   *  reconnect can bring the scan straight back. */
  async detachBroadcastBlockScan({ keepStatus = false } = {}) {
    const rpc = this.blockScanRpc;
    const handler = this.blockScanHandler;
    const reconnectHandler = this.blockScanReconnectHandler;
    this.blockScanRpc = null;
    this.blockScanHandler = null;
    this.blockScanReconnectHandler = null;
    if (rpc && handler) {
      try { rpc.removeEventListener("block-added", handler); } catch { /* rpc already freed */ }
      try { if (reconnectHandler) rpc.removeEventListener("connect", reconnectHandler); } catch { /* ignore */ }
      try { await rpc.unsubscribeBlockAdded(); } catch { /* node already gone */ }
    }
    if (!keepStatus) this.setBroadcastScanState({ status: "idle", endpoint: "" });
  }

  /** Re-attaches the scan to whatever node is primary now. Called after every reconnect and
   *  failover, plus as a heartbeat backstop. */
  async rebuildBroadcastBlockScan() {
    if (!this.blockScanWanted()) {
      await this.detachBroadcastBlockScan();
      return null;
    }
    if (this.blockScanRpc && this.blockScanRpc !== this.rpc) {
      await this.detachBroadcastBlockScan({ keepStatus: true });
    }
    try { return await this.startBroadcastBlockScan(); }
    catch (error) { this.log("Live broadcast scan rebuild failed:", error?.message || error); return null; }
  }

  /** Clears the wanted set and tears the subscription down. */
  async stopBroadcastBlockScan() {
    this.blockScanChannels = new Set();
    this.setBroadcastScanState({ channels: [] });
    if (!this.blockScanWanted()) await this.detachBroadcastBlockScan();
  }

  // -------------------------------------------------------------------------
  // Indexer outage (iOS 4f8e14bb)
  //
  // Clients of the block stream that public rooms already use, kept apart from the rooms' wanted
  // set. All of them belong to one account: setWallet and clearSession stop them.
  // -------------------------------------------------------------------------

  blockScanWanted() {
    // An outage scan (the indexer is down) keeps the stream even in a hidden page: it is the
    // only source then, and a hidden tab still sweeps for notifications.
    if (this.blockScanClients.size > 0) return true;
    // Rooms alone: held off while the page has been hidden a while (K 961fc05a stops block-added
    // in the background; the rooms' wish is kept, so showing the page brings the stream back).
    return this.blockScanChannels.size > 0 && !this.blockScanSuspended;
  }

  /** The page was hidden for the grace period, or shown again: stops or restarts the block stream
   *  on the node to match (K 961fc05a, audit 2026-11-25 B1/B3). */
  applyBlockScanSuspension() {
    const suspended = blockAddedSuspended({ hiddenSince: this.pageHiddenSince, now: Date.now(), outageClients: this.blockScanClients.size });
    if (suspended === this.blockScanSuspended) return;
    this.blockScanSuspended = suspended;
    if (!this.blockScanWanted()) {
      if (this.blockScanHandler) {
        this.log("Page hidden: stopped block-added notifications until it shows again.");
        this.detachBroadcastBlockScan().catch(() => {});
      }
    } else if (!this.blockScanHandler || this.blockScanRpc !== this.rpc) {
      this.startBroadcastBlockScan().catch(() => {});
    }
  }

  /** `client(block)` for every block until the returned function is called. */
  addBlockScanClient(client) {
    this.blockScanClients.add(client);
    if (!this.blockScanHandler || this.blockScanRpc !== this.rpc) {
      queueMicrotask(() => { this.startBroadcastBlockScan().catch(() => {}); });
    }
    return () => {
      if (!this.blockScanClients.delete(client)) return;
      // the last outage scan gone from a hidden page: the rooms' stream is held off now too
      if (this.pageHiddenSince) this.applyBlockScanSuspension();
      if (this.blockScanWanted()) return;
      queueMicrotask(() => { this.detachBroadcastBlockScan().catch(() => {}); });
    };
  }

  /** One REST transaction with its inputs resolved, or null when it isn't listed (yet). */
  async fetchChainTransaction(txId) {
    const base = String(getEndpoint("kaspaApi") || "").replace(/\/+$/, "");
    const response = await fetch(`${base}/transactions/${encodeURIComponent(txId)}?inputs=true&outputs=true&resolve_previous_outpoints=light`, { headers: { Accept: "application/json" }, cache: "no-store" });
    return response.ok ? response.json() : null;
  }

  verifyChainTransaction(raw, txId) {
    return verifyIncomingPayment(raw, txId, "");
  }

  /** "proven" | "forged" | "unknown": whether `expected` signed the inputs of `txId`. Pass `raw`
   *  when the REST transaction is already in hand. */
  provenChainSender({ txId, expected, raw = null }) {
    return provenTxSender({ txId, expected, raw, fetchTx: (id) => this.fetchChainTransaction(id), verify: (tx, id) => this.verifyChainTransaction(tx, id) });
  }

  /** Whether the indexer is confirmed down; the next outage check may also probe for its return. */
  shouldSkipGroupIndexer() {
    return shouldSkipIndexer(getEndpoint("kasiaIndexer"));
  }

  isGroupIndexerDown() {
    return isIndexerDown(getEndpoint("kasiaIndexer"));
  }

  /** An address's accepted transactions since `since` (ms), oldest first, from the REST API. */
  groupChainTransactions(address, since) {
    return chainHistory.chainTransactions(address, since);
  }

  /** The block-stream side of the group outage path: `onRows(rows)` gets each block's group rows
   *  (`groupRowsFromBlock`). The group store starts and stops this itself. */
  startGroupBlockScan({ wallet = this.address, onRows } = {}) {
    if (!wallet || wallet !== this.address || typeof onRows !== "function") return false;
    if (this.groupBlockScan?.wallet === wallet) { this.groupBlockScan.onRows = onRows; return true; }
    this.stopGroupBlockScan();
    const scan = { wallet, onRows, remove: null };
    scan.remove = this.addBlockScanClient((block) => {
      if (this.address !== wallet || this.groupBlockScan !== scan) return;
      const rows = groupRowsFromBlock(this.kaspa, block, { networkId: NETWORK_ID });
      if (rows.length) scan.onRows(rows);
    });
    this.groupBlockScan = scan;
    return true;
  }

  stopGroupBlockScan() {
    const scan = this.groupBlockScan;
    this.groupBlockScan = null;
    scan?.remove?.();
  }

  /** While the indexer is down, watches every block for first-contact messages tagged for this
   *  wallet (iOS refreshInboxBlockScan). `onHit({ sender, txid, blockTime, payloadHex })`:
   *  `sender`, `txid` and `blockTime` are a `fetchInboxMessages` row with `sender` proven by the
   *  input's signature; `payloadHex` is the whole `kchat:1:dm:<tag>:<alias>:<sealed>`. Calling it
   *  again for the same wallet and tag only swaps `onHit`. Returns whether a scan is running. */
  startInboxBlockScan({ wallet = this.address, tag = null, onHit } = {}) {
    if (!wallet || wallet !== this.address || typeof onHit !== "function") return false;
    const inboxTag = tag || inboxTagFor(wallet);
    if (this.inboxBlockScan?.wallet === wallet && this.inboxBlockScan.tag === inboxTag) {
      this.inboxBlockScan.onHit = onHit;
      return true;
    }
    this.stopInboxBlockScan();
    const scan = createInboxBlockScan({
      kaspa: this.kaspa,
      networkId: NETWORK_ID,
      wallet,
      tag: inboxTag,
      onHit,
      prove: (txId, expected) => this.provenChainSender({ txId, expected }),
      isCurrent: () => this.address === wallet && this.inboxBlockScan === scan,
      retryDelays: this.outageProofRetryDelaysMs,
    });
    this.inboxBlockScan = scan;
    scan.remove = this.addBlockScanClient(scan.handleBlock);
    return true;
  }

  stopInboxBlockScan() {
    const scan = this.inboxBlockScan;
    this.inboxBlockScan = null;
    if (!scan) return;
    scan.stop();
    scan.remove?.();
  }

  /** An account change: nothing read for the old account may arrive after it. */
  stopOutageBlockScans() {
    this.stopInboxBlockScan();
    this.stopGroupBlockScan();
  }


  onSubscriptionState(listener) {
    if (typeof listener !== "function") return () => {};
    this.subscriptionListeners.add(listener);
    try { listener(this.subscriptionSnapshot()); } catch {}
    return () => this.subscriptionListeners.delete(listener);
  }

  onWalletActivity(listener) {
    if (typeof listener !== "function") return () => {};
    this.walletActivityListeners.add(listener);
    return () => this.walletActivityListeners.delete(listener);
  }

  setSubscriptionState(patch = {}) {
    this.subscriptionState = { ...this.subscriptionState, ...patch, updatedAt: Date.now() };
    for (const listener of this.subscriptionListeners) {
      try { listener(this.subscriptionSnapshot()); } catch {}
    }
  }

  subscriptionSnapshot() {
    return {
      ...this.subscriptionState,
      active: Boolean(this.utxoWatch && this.subscriptionState.status === "ready"),
    };
  }

  emitWalletActivity(event) {
    const type = String(event?.type || "activity");
    if (this.utxoSubscriptionRpc && this.utxoSubscriptionRpc === this.rpc) this.noteNodeSpoke();
    this.setSubscriptionState({ status: "ready", lastEventType: type, lastEventAt: Date.now(), lastError: "" });
    for (const listener of this.walletActivityListeners) {
      try { listener(event); } catch {}
    }
  }

  setSubscriptionAddresses(addresses = [], { restart = true } = {}) {
    const normalized = [...new Set((Array.isArray(addresses) ? addresses : [])
      .map((address) => String(address || "").trim())
      .filter((address) => address.startsWith(ADDRESS_PREFIX) && address !== this.address))];
    const changed = normalized.length !== this.subscriptionAddresses.length
      || normalized.some((address, index) => address !== this.subscriptionAddresses[index]);
    this.subscriptionAddresses = normalized;
    this.setSubscriptionState({
      addresses: this.address ? [this.address, ...normalized] : [...normalized],
      contactCount: normalized.length,
    });
    if (changed && restart && this.rpc && this.address) queueMicrotask(() => this.updateWalletSubscriptionAddresses());
    return this.subscriptionSnapshot();
  }

  /** A changed address list (a new chat, a watched address). Only adding goes on the live
   *  subscription: the node is asked for the new addresses as well. The full rebuild
   *  stopped the subscription and started another, so utxosChanged went unheard for the gap (iOS
   *  2a99afc). Removing addresses, a subscription that isn't up or one on another node go the
   *  full way. In line with subscription starts (walletSubscriptionInFlight). */
  async updateWalletSubscriptionAddresses() {
    if (!this.address || !this.rpc) return null;
    while (this.walletSubscriptionInFlight) {
      try { await this.walletSubscriptionInFlight; } catch { /* its own caller sees the error */ }
    }
    const run = (async () => {
      if (await this.widenWalletSubscription()) return this.subscriptionSnapshot();
      return this.performStartWalletSubscription({ force: true });
    })();
    this.walletSubscriptionInFlight = run;
    try { return await run; }
    catch (error) { this.log("Wallet subscription rebuild failed:", error?.message || error); return null; }
    finally { if (this.walletSubscriptionInFlight === run) this.walletSubscriptionInFlight = null; }
  }

  /** True when the wanted list only adds to the live subscription and the new addresses are now
   *  tracked on it; false when it didn't apply or tracking failed (the caller rebuilds). */
  async widenWalletSubscription() {
    const watch = this.utxoWatch;
    const tracked = this.utxoTrackedAddresses || [];
    if (!watch || this.subscriptionState.status !== "ready" || !this.rpc
      || this.utxoSubscriptionRpc !== this.rpc || this.subscriptionState.address !== this.address) return false;
    const wanted = this.trackedSubscriptionAddresses();
    const wantedSet = new Set(wanted);
    if (!tracked.every((address) => wantedSet.has(address))) return false; // removing: full way
    const trackedSet = new Set(tracked);
    const added = wanted.filter((address) => !trackedSet.has(address));
    if (!added.length) return true;
    const generation = this.walletSubscriptionGeneration;
    try {
      await watch.rpc.subscribeUtxosChanged(added);
    } catch (error) {
      this.log("Widening the UTXO subscription failed; resubscribing:", error?.message || error);
      return false;
    }
    if (generation !== this.walletSubscriptionGeneration) { // stopped meanwhile: the stop wins
      await this.endUtxoWatch(watch, added);
      return true;
    }
    this.utxoTrackedAddresses = [...tracked, ...added];
    this.setSubscriptionState({ status: "ready", address: this.address, addresses: wanted, contactCount: Math.max(0, wanted.length - 1), lastError: "" });
    this.log(`Live UTXO subscription widened to ${wanted.length} address(es)`);
    this.emitWalletActivity({ type: "subscription-widened" }); // what moved before it was listening
    return true;
  }

  trackedSubscriptionAddresses() {
    return [...new Set([this.address, ...this.subscriptionAddresses].filter(Boolean))];
  }

  async stopWalletSubscription({ preserveState = false } = {}) {
    // whatever the stopped subscription still says is dropped (iOS 410ee4b)
    this.walletSubscriptionGeneration += 1;
    const watch = this.utxoWatch;
    const tracked = this.utxoTrackedAddresses || [];
    this.utxoWatch = null;
    this.utxoSubscriptionRpc = null;
    this.utxoTrackedAddresses = [];
    if (watch) await this.endUtxoWatch(watch, tracked);
    if (!preserveState) this.setSubscriptionState({ status: "idle", endpoint: "", lastError: "" });
  }

  async endUtxoWatch(watch, addresses) {
    for (const [type, handler] of Object.entries(watch.handlers)) {
      try { watch.rpc.removeEventListener(type, handler); } catch { /* node already gone */ }
    }
    // A node that was replaced is being closed, and a dead one never answers: the next subscription doesn't wait for it.
    if (watch.rpc !== this.rpc || !addresses.length) return;
    try {
      await Promise.race([watch.rpc.unsubscribeUtxosChanged(addresses), new Promise((done) => setTimeout(done, 3_000))]);
    } catch { /* node already gone */ }
  }

  /** Starts run one at a time (iOS 410ee4b, IOS-071): two interleaving at the stop `await` each
   *  started a processor and only the last was kept, so the other kept delivering every change
   *  (and its disconnects) from then on. A later caller finds the first one's subscription. */
  async startWalletSubscription(options = {}) {
    while (this.walletSubscriptionInFlight) {
      try { await this.walletSubscriptionInFlight; } catch { /* its own caller sees the error */ }
    }
    const run = this.performStartWalletSubscription(options);
    this.walletSubscriptionInFlight = run;
    try { return await run; }
    finally { if (this.walletSubscriptionInFlight === run) this.walletSubscriptionInFlight = null; }
  }

  async performStartWalletSubscription({ force = false } = {}) {
    this.requireWallet();
    const rpc = await this.connect();
    const endpoint = rpc?.url || "";
    if (!force && this.subscriptionState.status === "ready" && this.utxoSubscriptionRpc === rpc && this.subscriptionState.address === this.address) {
      return this.subscriptionSnapshot();
    }
    if (typeof rpc?.subscribeUtxosChanged !== "function" || typeof rpc?.addEventListener !== "function") {
      const error = new Error("Rusty Kaspa UTXO notifications are unavailable in this WASM build.");
      this.setSubscriptionState({ status: "error", address: this.address || "", endpoint, lastError: error.message });
      throw error;
    }

    await this.stopWalletSubscription({ preserveState: true });
    // one handler per subscription (iOS 410ee4b): only this one's events count until the next stop
    const generation = this.walletSubscriptionGeneration;
    const current = () => generation === this.walletSubscriptionGeneration;
    this.setSubscriptionState({ status: "connecting", address: this.address, endpoint, lastError: "" });
    // The node's own "these addresses' coins changed", with no wallet kept on top: the library's UtxoContext adds up
    // every address it tracks, which a chat with a very large wallet broke, and read all of their coins to do it.
    const watch = { rpc, handlers: {
      "utxos-changed": (event) => { if (current()) this.emitWalletActivity(event); },
      // The client can bring its own socket back without this.rpc ever changing; the node has forgotten the
      // addresses by then. What moved meanwhile is read once.
      connect: () => {
        if (!current() || this.utxoWatch !== watch) return;
        Promise.resolve()
          .then(() => rpc.subscribeUtxosChanged(this.utxoTrackedAddresses))
          .then(() => { if (current()) this.emitWalletActivity({ type: "resubscribed" }); })
          .catch((error) => { if (current()) this.setSubscriptionState({ status: "error", lastError: error?.message || String(error) }); });
      },
      disconnect: () => {
        if (!current() || rpc !== this.rpc) return;
        this.setSubscriptionState({ status: "error", lastEventType: "disconnect", lastEventAt: Date.now(), lastError: "disconnect" });
        // A dropped subscription socket is the earliest signal the node died, well
        // before the periodic heartbeat would notice. Hop to the warm standby (or
        // re-resolve a fresh node) right away instead of waiting up to a full poll.
        this.scheduleImmediateFailover("Wallet subscription disconnect");
      },
    } };
    const trackedAddresses = this.trackedSubscriptionAddresses();
    try {
      for (const [type, handler] of Object.entries(watch.handlers)) rpc.addEventListener(type, handler);
      await rpc.subscribeUtxosChanged(trackedAddresses);
      if (!current()) {
        // stopped while it started (sign-out, account switch): the stop wins
        await this.endUtxoWatch(watch, trackedAddresses);
        return this.subscriptionSnapshot();
      }
      this.utxoWatch = watch;
      this.utxoSubscriptionRpc = rpc;
      this.utxoTrackedAddresses = trackedAddresses;
      this.setSubscriptionState({ status: "ready", address: this.address, addresses: trackedAddresses, contactCount: Math.max(0, trackedAddresses.length - 1), endpoint, lastEventType: "subscription-ready", lastEventAt: Date.now(), lastError: "" });
      this.log(`Live UTXO subscription ready for ${trackedAddresses.length} address(es) via ${endpoint}`);
      // what moved before it was listening (a failover, a reconnect) is read once
      this.emitWalletActivity({ type: "subscription-ready" });
      return this.subscriptionSnapshot();
    } catch (error) {
      await this.endUtxoWatch(watch, trackedAddresses);
      if (!current()) return this.subscriptionSnapshot();
      await this.stopWalletSubscription({ preserveState: true });
      this.setSubscriptionState({ status: "error", address: this.address || "", endpoint, lastError: error?.message || String(error) });
      throw error;
    }
  }

  async rebuildWalletSubscription() {
    if (!this.address || !this.rpc) return null;
    try { return await this.startWalletSubscription({ force: true }); }
    catch (error) { this.log("Wallet subscription rebuild failed:", error?.message || error); return null; }
  }

  onConnectionState(listener) {
    if (typeof listener !== "function") return () => {};
    this.connectionListeners.add(listener);
    try { listener(this.connectionSnapshot()); } catch {}
    return () => this.connectionListeners.delete(listener);
  }

  setConnectionState(patch = {}) {
    this.connectionState = { ...this.connectionState, ...patch, updatedAt: Date.now() };
    for (const listener of this.connectionListeners) {
      try { listener(this.connectionSnapshot()); } catch {}
    }
  }

  connectionSnapshot() {
    return {
      ...this.connectionState,
      primaryEndpoint: this.rpc?.url || this.connectionState.primaryEndpoint || "",
      standbyEndpoint: this.standbyRpc?.url || this.connectionState.standbyEndpoint || "",
      hasPrimary: Boolean(this.rpc),
      hasStandby: Boolean(this.standbyRpc),
    };
  }

  async ensureStandby() {
    if (!this.kaspa || !this.rpc) return null;
    // In strict custom-node mode there is no public backup by design: a warm standby
    // would be a public node, which contradicts "use only my node". Failover in this
    // mode just retries the custom node.
    if (getEndpoint("trustedNode")) {
      if (this.standbyRpc) { await disconnectRpc(this.standbyRpc); this.standbyRpc = null; }
      this.setConnectionState({ standby: "unavailable", standbyEndpoint: "" });
      return null;
    }
    if (this.standbyRpc && await probeRpc(this.standbyRpc)) {
      this.setConnectionState({ standby: "ready", standbyEndpoint: this.standbyRpc.url || "", lastError: "" });
      return this.standbyRpc;
    }
    if (this.standbyConnectPromise) return this.standbyConnectPromise;

    const primaryEndpoint = this.rpc?.url || "";
    this.setConnectionState({ standby: "connecting", standbyEndpoint: "" });
    this.standbyConnectPromise = (async () => {
      if (this.standbyRpc) await disconnectRpc(this.standbyRpc);
      this.standbyRpc = await createStandbyRpc(this.kaspa, primaryEndpoint, this.log);
      if (this.standbyRpc) {
        this.setConnectionState({ standby: "ready", standbyEndpoint: this.standbyRpc.url || "", lastError: "" });
      } else {
        this.setConnectionState({ standby: "unavailable", standbyEndpoint: "" });
      }
      return this.standbyRpc;
    })();

    try {
      return await this.standbyConnectPromise;
    } catch (error) {
      this.setConnectionState({ standby: "error", standbyEndpoint: "", lastError: error?.message || String(error) });
      return null;
    } finally {
      this.standbyConnectPromise = null;
    }
  }

  /** `failing`: the connection whose failure this is (K 46bde0ad, audit 2026-12-01-2 M7: passed
   *  down rather than read again). A failure seen on a primary a failover has replaced meanwhile
   *  never fails the healthy new one over: the current primary is returned as it is. */
  async handlePrimaryFailure(reason = "Primary RPC unavailable", { failing = null } = {}) {
    if (failing && this.rpc && this.rpc !== failing) return this.rpc;
    if (this.failoverPromise) return this.failoverPromise;
    this.failoverPromise = (async () => {
      const failedPrimary = this.rpc;
      const failedEndpoint = failedPrimary?.url || this.connectionState.primaryEndpoint || "";
      this.setConnectionState({ primary: "error", failover: "checking-standby", lastError: String(reason || "Primary RPC unavailable") });

      const standbyHealthy = this.standbyRpc ? await probeRpc(this.standbyRpc) : false;
      if (standbyHealthy) {
        const promoted = this.standbyRpc;
        const promotedEndpoint = promoted?.url || this.connectionState.standbyEndpoint || "";
        this.standbyRpc = null;
        this.rpc = promoted;
        await disconnectRpc(failedPrimary);
        recordFailover({ from: failedEndpoint, to: promotedEndpoint, success: true });
        this.log(`Standby promoted to primary: ${promotedEndpoint}`);
        this.setConnectionState({
          primary: "ready",
          standby: "connecting",
          failover: "promoted",
          primaryEndpoint: promotedEndpoint,
          standbyEndpoint: "",
          lastError: "",
        });
        queueMicrotask(() => this.ensureStandby());
        queueMicrotask(() => this.rebuildWalletSubscription());
        queueMicrotask(() => { this.rebuildBroadcastBlockScan().catch(() => {}); });
        return this.rpc;
      }

      await disconnectRpc(this.standbyRpc);
      this.standbyRpc = null;
      await disconnectRpc(failedPrimary);
      this.rpc = null;
      this.setConnectionState({ primary: "connecting", standby: "unavailable", failover: "reconnecting", primaryEndpoint: "", standbyEndpoint: "" });
      try {
        const rpc = await this.connect({ force: false });
        await this.rebuildWalletSubscription();
        await this.rebuildBroadcastBlockScan();
        recordFailover({ from: failedEndpoint, to: rpc?.url || "", success: true });
        return rpc;
      } catch (error) {
        recordFailover({ from: failedEndpoint, to: "", success: false, error: error?.message || error });
        this.setConnectionState({ primary: "error", failover: "failed", lastError: error?.message || String(error) });
        throw error;
      }
    })();

    try {
      return await this.failoverPromise;
    } finally {
      this.failoverPromise = null;
      if (this.rpc) this.setConnectionState({ failover: "idle" });
    }
  }

  requireSdk() { requireKaspa(this.kaspa); }
  requireWallet() {
    this.requireSdk();
    if (!this.privateKey || !this.address) throw new Error("Generate or import a private key first.");
  }

  async loadWasm() {
    this.kaspa = await loadKaspaModule();
    this.kaspa.initConsolePanicHook?.();
    return this.kaspa;
  }

  // Strict reachability check for a user-supplied wRPC endpoint. Connects DIRECTLY to
  // the given URL (no resolver, no last-good, no fallback), confirms the node answers
  // and is a synced mainnet node, then disconnects. Throws a clear error if the node
  // can't be used, so the UI can tell the user their own node is down instead of
  // silently connecting them to a public one.
  async verifyNode(url, { timeoutMs = 8000 } = {}) {
    this.requireSdk();
    const endpoint = String(url || "").trim();
    if (!/^wss?:\/\/.+/i.test(endpoint)) throw new Error("Enter a valid wRPC URL that starts with wss:// or ws://.");
    const { RpcClient, Encoding, ConnectStrategy } = this.kaspa;
    // a resolver's /wrpc/json path is tried as its /wrpc/borsh sibling (K 961fc05a)
    const rpc = new RpcClient({ url: borshEndpoint(endpoint), encoding: Encoding?.Borsh, networkId: NETWORK_ID });
    const withTimeout = (promise, ms, label) => {
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out.`)), ms); });
      return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    };
    try {
      // Single-shot connect: ConnectStrategy.Fallback returns on the FIRST failed attempt
      // instead of retrying the socket forever, so a bad URL fails fast and cleanly (one
      // WebSocket error in the console, not a storm).
      await withTimeout(
        rpc.connect({ blockAsyncConnect: true, strategy: ConnectStrategy?.Fallback ?? 1, timeoutDuration: timeoutMs }),
        timeoutMs + 1500,
        "Node connection",
      );
      const info = await withTimeout(rpc.getServerInfo(), 6000, "Node verification");
      if (info?.isSynced === false) throw new Error("That node is reachable but not fully synced yet.");
      const net = String(info?.networkId ?? "").toLowerCase();
      // The node must serve the running network: testnet means testnet-10.
      const wanted = IS_TESTNET ? "testnet-10" : "mainnet";
      if (net && !net.includes(wanted)) throw new Error(`That node is on ${info.networkId}, not ${IS_TESTNET ? "testnet-10" : "mainnet"}.`);
      return { ok: true, url: rpc.url || endpoint };
    } catch (error) {
      // A missing wRPC port is the most common cause of a timeout: a bare wss://host
      // resolves to :443, but Borsh wRPC usually listens on :17110. Add a hint when the
      // URL carries no explicit port.
      const message = String(error?.message || error || "");
      const hasPort = /:\d{2,5}(\/|$)/.test(endpoint);
      if (!hasPort && /timed out|failed|refused|closed|unreachable|connect/i.test(message)) {
        throw new Error(`${message} If your node uses a specific wRPC port, include it, for example wss://host:17110.`);
      }
      throw new Error(message || "Could not reach that node.");
    } finally {
      try { await rpc.disconnect(); } catch {}
    }
  }

  /** `restart`: the person chose a node (or Reconnect) - a connect under way starts over with that choice. */
  async connect({ force = false, restart = false } = {}) {
    this.requireSdk();
    const probed = this.rpc;
    // The node answered a moment ago: no GetServerInfo before every call (balance, coins, fees, submit asked it two or
    // three times over). A call that fails still fails over as before (audit 2026-12-07 M15).
    if (!force && probed && this.rpcAnsweredAt && Date.now() - this.rpcAnsweredAt < RPC_FRESH_MS) return probed;
    if (!force && probed && await probeRpc(probed)) {
      this.rpcAnsweredAt = Date.now();
      this.setConnectionState({ primary: "ready", primaryEndpoint: this.rpc?.url || probed.url || "", lastError: "" });
      this.startRpcHeartbeat();
      queueMicrotask(() => this.ensureStandby());
      return this.rpc || probed;
    }
    // A second connect joins the one under way (iOS 54aaa87), and one that finished while this
    // probe ran counts too: connecting again would replace the fresh connection.
    if (this.rpcConnectPromise) {
      if (restart) this.rpcConnectAgain = true;
      return this.rpcConnectPromise;
    }
    if (!force && this.rpc && this.rpc !== probed) return this.rpc;

    this.rpcConnectPromise = (async () => {
      if (force) {
        await disconnectRpc(this.rpc);
        await disconnectRpc(this.standbyRpc);
        this.rpc = null;
        this.standbyRpc = null;
        this.setConnectionState({ primary: "connecting", standby: "idle", failover: "idle", primaryEndpoint: "", standbyEndpoint: "" });
      } else {
        this.setConnectionState({ primary: "connecting", failover: this.connectionState.failover === "reconnecting" ? "reconnecting" : "idle" });
      }
      try {
        this.rpc = await this.connectToChosenNode();
        this.setConnectionState({ primary: "ready", primaryEndpoint: this.rpc?.url || "", lastError: "" });
        this.startRpcHeartbeat();
        queueMicrotask(() => this.ensureStandby());
        return this.rpc;
      } catch (error) {
        this.rpc = null;
        this.setConnectionState({ primary: "error", failover: "failed", primaryEndpoint: "", lastError: error?.message || String(error) });
        // Keep the heartbeat running even though this attempt failed, so its
        // reconnect loop keeps retrying and recovers automatically once a healthy
        // node is reachable (matters most for a strict custom node that is down).
        this.startRpcHeartbeat();
        throw error;
      }
    })();

    try {
      return await this.rpcConnectPromise;
    } finally {
      this.rpcConnectPromise = null;
    }
  }

  /** The node chosen in Connection Settings. One picked while an earlier choice was still connecting
   *  (`connect({ restart: true })`): that answer is let go and the new choice dialled, for everyone who waits. */
  async connectToChosenNode() {
    for (;;) {
      this.rpcConnectAgain = false;
      let rpc = null, failure = null;
      try { rpc = await connectRpc(this.kaspa, this.rpc, this.log); } catch (error) { failure = error; }
      if (!this.rpcConnectAgain) { if (failure) throw failure; return rpc; }
      if (rpc) await disconnectRpc(rpc);
      this.rpc = null;
    }
  }

  // Fast-path failover triggered by a subscription drop event. Debounced (coalesces
  // a burst of disconnect/error events) and probe-confirmed (so a transient blip
  // while the node is actually fine doesn't needlessly switch nodes). This is what
  // makes a dropped node reconnect to a healthy one right away rather than after the
  // next heartbeat tick.
  scheduleImmediateFailover(reason = "Node connection dropped") {
    if (typeof window === "undefined") return;
    if (this.failoverPromise || this.immediateFailoverTimer) return;
    this.immediateFailoverTimer = window.setTimeout(async () => {
      this.immediateFailoverTimer = null;
      if (!this.rpc || this.failoverPromise) return;
      // Confirm the primary is genuinely unreachable before switching.
      const primary = this.rpc;
      let healthy = false;
      try { healthy = await probeRpc(primary); } catch { healthy = false; }
      // replaced while the probe ran (another failover): its answer is the old node's (M7)
      if (this.rpc !== primary) return;
      if (healthy) {
        this.setConnectionState({ primary: "ready", primaryEndpoint: this.rpc?.url || "", lastError: "" });
        return;
      }
      this.log(`Immediate failover: ${reason}`);
      try { await this.handlePrimaryFailure(reason, { failing: primary }); }
      catch (error) { this.log("Immediate failover failed:", error?.message || error); }
    }, 400);
  }

  // The heartbeat is the keepalive too (K 961fc05a, audit 2026-11-25 B4): every 15 s, 45 s on an
  // expensive connection (read on every tick), and the ask is spared when the node pushed a
  // notification within that time. Offline it waits for the `online` event (B7) instead of
  // dialling nodes it can't reach.
  startRpcHeartbeat() {
    if (this.rpcHeartbeatTimer || typeof window === "undefined") return;
    this.installPageLifecycleHooks();
    // a stop (and a later start) ends this chain: only the chain started last reschedules
    const chain = {};
    this.rpcHeartbeatChain = chain;
    const schedule = () => {
      this.rpcHeartbeatTimer = window.setTimeout(async () => {
        try { await this.rpcHeartbeatTick(); }
        finally { if (this.rpcHeartbeatChain === chain && this.rpcHeartbeatTimer) schedule(); }
      }, this.rpcHeartbeatIntervalMs());
    };
    schedule();
  }

  rpcHeartbeatIntervalMs() {
    return keepaliveIntervalMs(globalThis.navigator);
  }

  /** The node pushed something (a block, a wallet event): as good as an answered ping. */
  noteNodeSpoke() {
    this.lastNodeNotificationAt = Date.now();
  }

  /** Once per page: the `online` event reconnects at once, and the page being hidden for a while
   *  stops the block stream on the node (K 961fc05a, audit 2026-11-25 B1/B3). */
  installPageLifecycleHooks() {
    if (this.pageLifecycleHooked || typeof window === "undefined") return;
    this.pageLifecycleHooked = true;
    window.addEventListener?.("online", () => {
      if (!this.rpcHeartbeatTimer || this.rpc || !this.address) return;
      this.rpcHeartbeatTick().catch(() => {});
    });
    if (typeof document === "undefined" || !document.addEventListener) return;
    const sync = () => {
      if (document.hidden) {
        if (!this.pageHiddenSince) this.pageHiddenSince = Date.now();
        if (!this.blockScanHiddenTimer) {
          this.blockScanHiddenTimer = window.setTimeout(() => {
            this.blockScanHiddenTimer = null;
            this.applyBlockScanSuspension();
          }, BLOCK_ADDED_HIDDEN_GRACE_MS + 50);
        }
      } else {
        this.pageHiddenSince = 0;
        if (this.blockScanHiddenTimer) { window.clearTimeout(this.blockScanHiddenTimer); this.blockScanHiddenTimer = null; }
        this.applyBlockScanSuspension();
      }
    };
    document.addEventListener("visibilitychange", sync);
    sync();
  }

  /** One heartbeat; one at a time (the `online` event can call it between scheduled ones). */
  async rpcHeartbeatTick() {
    if (this.heartbeatTickRunning) return;
    this.heartbeatTickRunning = true;
    try { await this.rpcHeartbeatStep(); }
    finally { this.heartbeatTickRunning = false; }
  }

  async rpcHeartbeatStep() {
    {
      if (this.failoverPromise) return; // a failover is already working the problem
      if (!this.rpc) {
        // Fully disconnected (e.g. a strict custom node that went down and had no public
        // backup to promote). Keep trying to reconnect so we recover automatically the
        // moment a healthy node is reachable again, instead of staying dark.
        if (!this.address) return;
        // Offline: every attempt would fail; the `online` event tries at once (B7).
        if (browserOffline(globalThis.navigator)) return;
        // Backing off, to about two minutes: a node that stays down (a user's own) was dialled every 15 seconds for
        // good, hidden tab included (audit 2026-12-07 L14).
        if (this.reconnectAfter && Date.now() < this.reconnectAfter) return;
        try {
          await this.connect({ force: true });
          await this.rebuildWalletSubscription();
          await this.rebuildBroadcastBlockScan();
          this.reconnectFailures = 0;
          this.reconnectAfter = 0;
        } catch {
          this.reconnectFailures = (this.reconnectFailures || 0) + 1;
          this.reconnectAfter = Date.now() + Math.min(15_000 * 2 ** Math.min(this.reconnectFailures, 4), 120_000);
        }
        return;
      }
      // Backstop for the live broadcast scan: any path that swapped the primary out from
      // under us (or a start that failed while the node was down) is caught here, so a
      // wanted room can never be left silently unwatched.
      if (this.blockScanWanted() && this.blockScanRpc !== this.rpc && !this.blockScanStartPromise) {
        queueMicrotask(() => { this.rebuildBroadcastBlockScan().catch(() => {}); });
      }
      // and for the coin watch: a connect that replaced a dead node by itself leaves it on the old one
      if (this.address && !this.walletSubscriptionInFlight && this.utxoSubscriptionRpc !== this.rpc
        && ["ready", "error"].includes(this.subscriptionState.status)) {
        queueMicrotask(() => this.rebuildWalletSubscription());
      }
      // A hidden tab keeps the primary probed (the wallet subscription rides on it) and leaves
      // the standby alone until the page is looked at again.
      const hiddenTab = typeof document !== "undefined" && document.hidden;
      // The primary pushed something within the interval: it's alive, so the ask is spared
      // (K 961fc05a checkPrimaryHealth). A quiet connection is still asked every tick.
      const spoke = !keepaliveProbeDue({ now: Date.now(), lastNotificationAt: this.lastNodeNotificationAt, intervalMs: this.rpcHeartbeatIntervalMs() });
      // The connections this tick asks: a failover (a dropped subscription's, a send's) can run
      // during the probes, and a tick that carried on would fail the healthy new primary over or
      // drop the standby it just picked (K 46bde0ad, audit 2026-12-01-2 M7). The next tick asks again.
      const primary = this.rpc;
      const standby = this.standbyRpc;
      const [primaryHealthy, standbyHealthy] = await Promise.all([
        spoke ? Promise.resolve(true) : probeRpc(primary),
        standby && !hiddenTab ? probeRpc(standby) : Promise.resolve(false),
      ]);
      if (this.rpc !== primary || this.standbyRpc !== standby || this.failoverPromise) return;

      if (!primaryHealthy) {
        this.log("RPC heartbeat detected a stale primary; starting failover...");
        try { await this.handlePrimaryFailure("Primary RPC heartbeat failed", { failing: primary }); }
        catch (error) { this.log("RPC failover failed:", error?.message || error); }
        return;
      }

      this.setConnectionState({ primary: "ready", primaryEndpoint: this.rpc?.url || "", lastError: "" });
      if (this.standbyRpc && standbyHealthy) {
        this.setConnectionState({ standby: "ready", standbyEndpoint: this.standbyRpc.url || "" });
      } else {
        if (this.standbyRpc) await disconnectRpc(this.standbyRpc);
        this.standbyRpc = null;
        this.setConnectionState({ standby: "unavailable", standbyEndpoint: "" });
        await this.ensureStandby();
      }
    }
  }

  stopRpcHeartbeat() {
    if (this.rpcHeartbeatTimer && typeof window !== "undefined") {
      window.clearTimeout(this.rpcHeartbeatTimer);
    }
    this.rpcHeartbeatTimer = null;
    this.rpcHeartbeatChain = null;
  }

  async withRpc(operation, { retries = 1, label = "RPC operation" } = {}) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      // the connection this attempt used: its failure fails over only that one (M7)
      let rpc = null;
      try {
        rpc = await this.connect();
        const answer = await operation(rpc);
        if (rpc === this.rpc) this.rpcAnsweredAt = Date.now();
        return answer;
      } catch (error) {
        lastError = error;
        // a failed call is no proof the node is up: the next one asks it again
        this.rpcAnsweredAt = 0;
        const badNode = error?.badNode === true;
        if (attempt >= retries || !(badNode || isRpcConnectionError(error))) throw error;
        if (badNode) {
          // Up but answering the impossible (DSK-046): Automatic mode must not pick it again.
          // the node that answered, not whichever is primary by now (M7)
          const endpoint = rpc?.url || this.rpc?.url || this.connectionState.primaryEndpoint || "";
          this.log(`${label}: ${error.message} from ${endpoint || "the node"}; switching nodes...`);
          // Out of the registry AND of Automatic's races for this session (DSK-046 run 7): the
          // registry alone is not what Automatic picks from, so the retry could land on it again.
          if (endpoint) { forgetEndpoint(endpoint); markBadNode(endpoint); }
        } else {
          this.log(`${label} lost RPC connection; attempting standby failover...`);
        }
        await this.handlePrimaryFailure(error?.message || `${label} connection failed`, { failing: rpc });
      }
    }
    throw lastError;
  }

  nodeRegistrySnapshot() {
    return getNodeRegistrySnapshot();
  }

  clearNodeRegistry() {
    return clearNodeRegistry();
  }

  // Drop a specific node from the registry so Automatic mode won't reconnect to it.
  forgetNode(endpoint) {
    return forgetEndpoint(endpoint);
  }

  async disconnect() {
    this.stopRpcHeartbeat();
    if (this.immediateFailoverTimer && typeof window !== "undefined") {
      window.clearTimeout(this.immediateFailoverTimer);
      this.immediateFailoverTimer = null;
    }
    await this.stopWalletSubscription();
    // Detach only: the wanted set survives so a later reconnect brings the scan back
    // without the UI having to re-declare it.
    await this.detachBroadcastBlockScan();
    await disconnectRpc(this.rpc);
    await disconnectRpc(this.standbyRpc);
    this.rpc = null;
    this.standbyRpc = null;
    this.setConnectionState({ primary: "idle", standby: "idle", failover: "idle", primaryEndpoint: "", standbyEndpoint: "", lastError: "" });
  }

  generateWallet() {
    this.requireSdk();
    return this.setWallet(generateWallet(this.kaspa));
  }

  generateMnemonicWallet(wordCount = 24, passphrase = "") {
    this.requireSdk();
    return this.setWallet(generateMnemonicWallet(this.kaspa, wordCount, passphrase));
  }

  // Fresh phrase without deriving/setting a wallet — used by the creation flow to
  // show the seed for backup before applying an (optional) passphrase.
  generateMnemonicPhrase(wordCount = 24) {
    this.requireSdk();
    return generateMnemonicPhrase(this.kaspa, wordCount);
  }

  // `passphraseForm`: "nfkd" (default, BIP39 - audit EXT-010) or "raw" (an account saved before
  // EXT-010 whose passphrase NFKD changes; see wallet.js passphraseFormForRecord).
  importMnemonic(phrase, passphrase = "", { passphraseForm = "nfkd" } = {}) {
    this.requireSdk();
    return this.setWallet(importMnemonic(this.kaspa, phrase, passphrase, { passphraseForm }));
  }

  // Family-aware identity import (iOS WalletSourceFamily port): derives the
  // chatting identity where the seed's source wallet actually kept it
  // (standard / legacy-972 / OneKey-tweaked), optionally at a nonzero index
  // (the import-time chatting-address picker). Async — OneKey needs WebCrypto.
  async importMnemonicWithFamily(phrase, passphrase = "", { family = "kaspaStandard", index = 0, passphraseForm = "nfkd" } = {}) {
    this.requireSdk();
    const wallet = await importMnemonicWithFamily(this.kaspa, phrase, passphrase, { family, index, passphraseForm });
    return this.setWallet(wallet);
  }

  // Derives one family identity address WITHOUT touching the engine's active
  // wallet — the chatting-address picker's batch scanner.
  async deriveIdentityCandidate(phrase, passphrase = "", { family = "kaspaStandard", index = 0, passphraseForm = "nfkd" } = {}) {
    this.requireSdk();
    return importMnemonicWithFamily(this.kaspa, phrase, passphrase, { family, index, passphraseForm });
  }

  // One batch of identity addresses for the chatting-address picker, derived
  // off a single master key — never touches the engine's active wallet. `options`:
  // { family, start, count, passphraseForm }.
  async deriveIdentityAddressRange(phrase, passphrase = "", options = {}) {
    this.requireSdk();
    return deriveIdentityAddressRange(this.kaspa, phrase, passphrase, options);
  }

  importPrivateKey(hex) {
    this.requireSdk();
    return this.setWallet(importPrivateKey(this.kaspa, hex));
  }

  /**
   * The signing key, guaranteed usable by the SDK. wasm-bindgen objects can die under the app:
   * a freed one has __wbg_ptr 0, and one minted by another module instance is not an instance
   * of this SDK's class - either way the SDK answers "Invalid PrivateKey (must be a string or an
   * instance of PrivateKey)" at signing time. The hex survives both, so a dead object is rebuilt
   * from it here rather than surfacing as a failed send.
   */
  get privateKey() {
    const key = this._privateKey;
    if (!key) return null;
    const sdk = this.kaspa;
    const dead = sdk && (!(key instanceof sdk.PrivateKey) || !key.__wbg_ptr);
    if (dead && this.privateKeyHex) {
      this.log?.("Signing key object was stale; rebuilt from hex.");
      this._privateKey = new sdk.PrivateKey(this.privateKeyHex);
      return this._privateKey;
    }
    return key;
  }

  set privateKey(value) {
    this._privateKey = value || null;
  }

  setWallet(wallet) {
    const previousAddress = this.address;
    this.privateKey = wallet.privateKey;
    this.privateKeyHex = wallet.privateKeyHex;
    this.address = wallet.address;
    this.currentUtxos = [];
    if (previousAddress && previousAddress !== this.address) this.stopOutageBlockScans();
    if (previousAddress && previousAddress !== this.address) queueMicrotask(() => this.stopWalletSubscription());
    if (this.rpc) queueMicrotask(() => this.rebuildWalletSubscription());
    return wallet;
  }

  clearSession() {
    this.stopOutageBlockScans();
    queueMicrotask(() => this.stopWalletSubscription());
    this.privateKey = null;
    this.privateKeyHex = null;
    this.address = null;
    this.currentUtxos = [];
  }

  async balance() {
    this.requireWallet();
    const balance = await this.withRpc(
      (rpc) => getBalance(this.kaspa, rpc, this.address),
      { retries: 1, label: "Balance refresh" },
    );
    this.currentUtxos = balance.entries;
    return balance;
  }

  // .kachat names (engine/kachat-names/service.js): the node reads and the submit the service
  // needs, on the engine's own connection and failover (withRpc).

  /** The node's DAG point: `{ networkId, virtualDaaScore: bigint, pastMedianTime: bigint }`
   *  (unix ms), from getBlockDagInfo (network id from getServerInfo when the DAG info has none). */
  async currentDagPoint() {
    this.requireSdk();
    return this.withRpc(async (rpc) => {
      const dag = await rpc.getBlockDagInfo();
      let networkId = String(dag?.network ?? dag?.networkId ?? "");
      if (!networkId) networkId = String((await rpc.getServerInfo())?.networkId ?? "");
      const point = {
        networkId,
        virtualDaaScore: BigInt(dag?.virtualDaaScore ?? 0),
        pastMedianTime: BigInt(dag?.pastMedianTime ?? 0),
      };
      return point;
    }, { retries: 1, label: "DAG info" });
  }

  /** The virtual DAA score, or null when no node answers. */
  async currentVirtualDaaScore() {
    try { return (await this.currentDagPoint()).virtualDaaScore; } catch { return null; }
  }

  /** The node's mempool entry for `txId` (orphan pool included), or null when the node doesn't
   *  have it or can't be asked. The .kachat claim driver uses it to tell a commit still waiting
   *  for a block from one a busy network dropped (iOS b219bb0). */
  async getMempoolEntry(txId) {
    this.requireSdk();
    const id = String(txId || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(id)) return null;
    try {
      const response = await this.withRpc(async (rpc) => {
        if (typeof rpc?.getMempoolEntry !== "function") return null;
        return rpc.getMempoolEntry({ transactionId: id, includeOrphanPool: true, filterTransactionPool: false });
      }, { retries: 0, label: "Mempool lookup" });
      return response?.mempoolEntry || response?.entry || null;
    } catch {
      return null;
    }
  }

  /** The node's own fee estimate (GetFeeEstimate; iOS NodePoolService.feeEstimate, e426432):
   *  `{ priority: { feerate, seconds }, normal: { feerate, seconds } }` - sompi per gram, and how
   *  long a transaction paying that is expected to wait - the priority bucket and the first normal
   *  bucket (the priority one when the node lists none). Throws when no node answers or the answer
   *  has no estimate; the .kachat actions then fall back to the REST API. */
  async getFeeEstimate() {
    this.requireSdk();
    const response = await this.withRpc(async (rpc) => {
      if (typeof rpc?.getFeeEstimate !== "function") throw new Error("This node client has no GetFeeEstimate.");
      return rpc.getFeeEstimate({});
    }, { retries: 1, label: "Fee estimate" });
    const estimate = response?.estimate ?? response;
    const bucket = (b) => {
      const feerate = Number(b?.feerate);
      const seconds = Number(b?.estimatedSeconds ?? b?.estimated_seconds ?? 0);
      return Number.isFinite(feerate) && feerate > 0 && feerate <= maxFeerate ? { feerate, seconds: Number.isFinite(seconds) ? seconds : 0 } : null;
    };
    const priority = bucket(estimate?.priorityBucket ?? estimate?.priority_bucket);
    if (!priority) throw new Error("The node sent no fee estimate.");
    const normalList = estimate?.normalBuckets ?? estimate?.normal_buckets;
    const normal = (Array.isArray(normalList) ? bucket(normalList[0]) : null) ?? priority;
    return { priority, normal };
  }

  /** UTXOs of `addresses` WITH their covenant ids, as plain objects:
   *  `{ outpoint: { transactionId, index }, amount: bigint, scriptPublicKey: hex (script only),
   *  scriptVersion, blockDaaScore: bigint, isCoinbase, covenantId: hex | null }`. 50 addresses
   *  per request. Coins a send from here has just spent are left out (noteSpentOutpoints): the
   *  node lists them until that spend is in a block, and a .kachat name transaction built on one
   *  would be refused (iOS 3942a5b7). `includeJustSpent`: every coin the node lists, held ones too
   *  (Swap's kUSDT trade hold, engine/kusdt-trade.js, ends once a coin it had is really gone). */
  async getUtxosWithCovenants(addresses, { includeJustSpent = false } = {}) {
    this.requireSdk();
    const list = [...new Set((addresses || []).map(String).filter(Boolean))];
    const out = [];
    for (let start = 0; start < list.length; start += 50) {
      const chunk = list.slice(start, start + 50);
      const response = await this.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses(chunk)), { retries: 1, label: "UTXO read" });
      for (const e of response?.entries || []) out.push(plainUtxo(e));
    }
    return includeJustSpent ? out : excludeJustSpentUtxos(out);
  }

  /** Several addresses' coins as the node lists them, for a build that signs for them itself (engine/other-wallet.js):
   *  `[{ address, sompi, entry, isCovenant, isCoinbase, blockDaaScore }]`. Throws when no node answers. Coins a send from here
   *  just spent are left out; `spendable` also leaves out what a scheduled post holds, a covenant's and unripe mined ones. */
  async coinsOn(addresses, { spendable = false } = {}) {
    this.requireSdk();
    await this.connect();
    const list = [...new Set((addresses || []).map(String).filter(Boolean))];
    if (!list.length) return [];
    const response = await this.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses(list)), { retries: 1, label: "Coins" });
    const addressOf = coinAddressFinder(this.kaspa, list), asked = new Set(list);
    let entries = excludeJustSpentUtxos(sanitizeUtxoEntries(response?.entries));
    if (spendable) entries = excludeReservedUtxos(excludeCovenantUtxos(entries));
    const coins = entries.map((entry) => {
      const pick = (key) => entry?.[key] ?? entry?.entry?.[key] ?? entry?.utxoEntry?.[key];
      return { address: addressOf(entry), sompi: BigInt(pick("amount")), entry, isCovenant: isCovenantUtxo(entry), isCoinbase: Boolean(pick("isCoinbase")), blockDaaScore: BigInt(pick("blockDaaScore") ?? 0) };
    }).filter((coin) => asked.has(coin.address));
    if (!spendable || !coins.some((coin) => coin.isCoinbase)) return coins;
    const score = await this.currentVirtualDaaScore();
    return coins.filter((coin) => !coin.isCoinbase || (score != null && coin.blockDaaScore + 1000n < score));
  }

  /** How many of a quantum-protected address's coins one send from it would leave behind the key it puts on chain. */
  async quantumCoinsLeftBehindAt(address) {
    return quantumCoinsLeftBehind((await this.getUtxosWithCovenants([address])).filter((coin) => !coin.covenantId));
  }

  /** The registry's injected `getUtxosByAddresses` (engine/kachat-names/registry.js). */
  async utxosForRegistry(addresses) {
    return this.getUtxosWithCovenants(addresses);
  }

  /** Submits a Kaspa WASM SDK Transaction as is; returns the node's transaction id.
   *  `expectedTxId`: the id computed locally (the .kachat core's), looked up when the submit fails;
   *  else the SDK transaction's own id (iOS 9139e88 `submitRpcTransaction(_:expectedTxId:)`).
   *  `spends`: the "txid:index" coins it spends; by default read from its inputs. Once it went out,
   *  they stay out of the next build for a while (iOS 3942a5b7). */
  async submitRpcTransaction(transaction, { expectedTxId = null, spends = null, marksUnknownOutcome = true } = {}) {
    this.requireSdk();
    // A submit whose answer was lost but whose transaction the network has is a send that went
    // out (iOS IOS-014), not a failure to retry.
    let localId = expectedTxId ? String(expectedTxId) : null;
    if (!localId) {
      try { localId = transaction?.id ? String(transaction.id) : null; } catch { localId = null; }
    }
    return submitConfirmingAcceptance({
      withRpc: this.withRpc.bind(this),
      submit: (rpc, { allowOrphan = false } = {}) => rpc.submitTransaction({ transaction, allowOrphan }),
      txid: localId,
      spends: Array.isArray(spends) ? spends : transactionSpends(transaction),
      label: "Transaction submit",
      log: this.log,
      marksUnknownOutcome,
    });
  }

  // options.manualUtxos: coin control (outpoints the build may pick from; null = automatic).
  // options.extraFeeSompi: a priority fee in sompi on top of the minimum (Fast / Priority / custom).

  async send(destinationAddress, amountKas, feeKas = "0", options = {}) {
    if (options.ownerAddress && options.ownerAddress !== this.address) throw new Error("The account changed before this could be sent.");
    this.requireWallet();
    await this.connect();
    return sendKaspa({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: this.privateKey,
      sourceAddress: this.address,
      destinationAddress,
      amountKas,
      feeKas,
      selectedOutpoints: options.selectedOutpoints || null,
      manualUtxos: options.manualUtxos || null,
      extraFeeSompi: options.extraFeeSompi || 0,
      payload: options.payload || null,
      exactAmount: Boolean(options.exactAmount),
      // the fee the Review showed: a send rebuilt here that would pay more sends nothing
      expectedFeeSompi: options.expectedFeeSompi ?? null,
      escalateOrphan: false,
      log: this.log,
    });
  }

  // True "Max" send from the chatting address: exact-fee single-output sweep to the
  // recipient (see sendMaxKaspa — near-max amounts with change get rejected by KIP-9).
  // `options` (audits DSK-042 / DSK-043, all optional): `extraFeeSompi` (on top of the network
  // floor when `totalFeeKas` is null), `manualUtxos` (coin control), `payload` (a chat payment's
  // kchat:1:pay:, built for `expectedAmountSompi`), and the pin `expectedAmountSompi` /
  // `expectedOutpoints` (from estimateMaxSend): a changed coin set or fee throws
  // MAX_AMOUNT_CHANGED instead of sending a different amount. Returns { txids, amountSompi,
  // feeSompi, outpoints }.
  async sendMax(destinationAddress, totalFeeKas = null, selectedOutpoints = null, options = {}) {
    this.requireWallet();
    await this.connect();
    return sendMaxKaspa({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: this.privateKey,
      sourceAddress: this.address,
      destinationAddress,
      totalFeeSompi: totalFeeSompiFrom(totalFeeKas),
      selectedOutpoints,
      ...maxSendOptions(options),
      log: this.log,
    });
  }

  // True "Max" send from a spending address (same exact-fee, single-output build and options).
  // `owner` (here and in sendFromSpending / compoundSpending): the account the send started on,
  // whose quantum spent mark it is (noteSpendingSpent); the active address at the call by default.
  async sendMaxFromSpending({ mnemonic, index, passphrase = "", passphraseForm = "nfkd", destinationAddress, totalFeeKas = null, selectedOutpoints = null, owner = this.address, expectedAddress = null, ...options }) {
    this.requireSdk();
    await this.connect();
    const spending = deriveSpendingWallet(this.kaspa, mnemonic, index, passphrase, { passphraseForm });
    requireSpendingAddress(spending, expectedAddress);
    const result = await sendMaxKaspa({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: spending.privateKey,
      sourceAddress: spending.address,
      destinationAddress,
      totalFeeSompi: totalFeeSompiFrom(totalFeeKas),
      selectedOutpoints,
      ...maxSendOptions(options),
      redeemScript: spending.redeemScript || null,
      log: this.log,
    }).catch((error) => this.noteSpendingOutcomeUnknown(error, spending, owner));
    this.noteSpendingSpent(spending, owner);
    return result;
  }

  // What Max would send, without sending (DSK-042 / DSK-043): the coins at `sourceAddress` (default
  // the chatting address) fetched now, the same choice and fee as sendMax / sendMaxFromSpending.
  // `payloadBytes` sizes a payload not built yet, or `payloadFor(totalSompi)` builds the one to price
  // with (async, BigInt total of the chosen coins; a chat payment's). Returns { amountSompi, feeSompi, floorFeeSompi,
  // totalSompi, outpoints, inputCount, availableSompi } (BigInt sompi; availableSompi = every
  // coin no scheduled KaPost reserves). Throws when Max is impossible (too low, too many coins).
  async estimateMaxSend({ sourceAddress = null, destinationAddress = null, totalFeeKas = null, selectedOutpoints = null, ...options } = {}) {
    this.requireSdk();
    await this.connect();
    const from = sourceAddress || this.address;
    if (!from) throw new Error("No address to send from.");
    return estimateMaxSend({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      sourceAddress: from,
      destinationAddress,
      totalFeeSompi: totalFeeSompiFrom(totalFeeKas),
      selectedOutpoints,
      ...maxSendOptions(options),
      payloadBytes: Math.max(0, Number(options.payloadBytes) || 0),
      payloadFor: typeof options.payloadFor === "function" ? options.payloadFor : null,
    });
  }

  // Compound: sweep every UTXO at the chatting address into one (self-send, no change).
  async compoundUtxos({ totalFeeKas = null, feeMultiplier = 1, selectedOutpoints = null } = {}) {
    this.requireWallet();
    await this.connect();
    return sweepAllToSelf({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: this.privateKey,
      sourceAddress: this.address,
      totalFeeSompi: totalFeeSompiFrom(totalFeeKas),
      feeMultiplier,
      selectedOutpoints,
      log: this.log,
    });
  }

  // A quantum-safe (KIP-22) address that spent has its key on chain for good: the app marks it the
  // moment the node accepted the spend (iOS markQuantumAddressSpent), through this hook (set by
  // ui/app.js). Self-sends (Compound) count too. Never lets a bookkeeping slip fail the send.
  // `owner`: the account the send started on (taken when the send was called, before its awaits):
  // the mark is that account's even if another is active by the time the node accepts (iOS
  // ca09dd0 markQuantumAddressSpent(_:owner:), IOS-109).
  noteSpendingSpent(spending, owner = this.address) {
    if (!spending?.quantum) return;
    try { this.onQuantumAddressSpent?.(spending.address, spending.index, owner || null); } catch (error) { this.log?.(`Quantum spent mark failed: ${error?.message || error}`); }
  }

  // A send that may have landed (iOS fdb32549): its key may be on chain, so it counts as spent.
  noteSpendingOutcomeUnknown(error, spending, owner) {
    if (error?.code === SEND_OUTCOME_UNKNOWN) this.noteSpendingSpent(spending, owner);
    throw error;
  }

  // --- Spending-address chain (m/44'/111111'/1'/0/<index>; quantum-safe m/22'/111111'/0'/0/<n> at
  // public index 1,000,000 + n, engine/quantum.js) ---
  // Derive a spending address/key from the account's recovery phrase. Does NOT
  // change the active (chatting) wallet. `passphrase` must match what the seed
  // was created with ("" for the common no-passphrase case), and `passphraseForm` the account's
  // form ("nfkd" default; "raw" for an account saved before EXT-010).
  deriveSpendingWallet(mnemonic, index, passphrase = "", { passphraseForm = "nfkd" } = {}) {
    this.requireSdk();
    return deriveSpendingWallet(this.kaspa, mnemonic, index, passphrase, { passphraseForm });
  }
  /** Spending addresses start..<start+count through one seed derivation (Discover Addresses). */
  deriveSpendingAddressRange(mnemonic, start, count, passphrase = "", { passphraseForm = "nfkd" } = {}) {
    this.requireSdk();
    return deriveSpendingAddressRange(this.kaspa, mnemonic, passphrase, { start, count, passphraseForm });
  }
  spendingDerivationPath(index) { return spendingDerivationPath(index); }

  async balanceForAddress(address) {
    this.requireSdk();
    await this.connect();
    return this.withRpc((rpc) => getBalance(this.kaspa, rpc, address), { retries: 1, label: "Spending balance" });
  }

  // Send from a spending address, signing with its derived key.
  // `manualUtxos` / `extraFeeSompi`: coin control and a priority fee on top, as for send().
  // `expectedAddress` (here and in sendMaxFromSpending / compoundSpending; K 5d9bb760
  // sendFromSpendingAddress(expectedAddress:), audit 2026-12-01 L1): the address the screen shows
  // for `index`. The send is acted on by index, so it refuses when that index is now another
  // address. Null skips the check.
  // `changeIfEmptied` (K 46bde0ad): change back on the source unless the send empties it, then on the
  // fresh slot this returns (transactions.js sendKaspa).
  async sendFromSpending({ mnemonic, index, passphrase = "", passphraseForm = "nfkd", destinationAddress, amountKas, feeKas = "0", selectedOutpoints = null, manualUtxos = null, extraFeeSompi = 0, changeAddress = null, changeIfEmptied = null, payload = null, exactAmount = false, expectedFeeSompi = null, owner = this.address, expectedAddress = null }) {
    this.requireSdk();
    await this.connect();
    const spending = deriveSpendingWallet(this.kaspa, mnemonic, index, passphrase, { passphraseForm });
    requireSpendingAddress(spending, expectedAddress);
    const result = await sendKaspa({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: spending.privateKey,
      sourceAddress: spending.address,
      destinationAddress,
      amountKas,
      feeKas,
      selectedOutpoints,
      manualUtxos,
      extraFeeSompi,
      changeAddress,
      changeIfEmptied: typeof changeIfEmptied === "function" ? changeIfEmptied : null,
      payload,
      exactAmount: Boolean(exactAmount),
      redeemScript: spending.redeemScript || null,
      expectedFeeSompi,
      escalateOrphan: false,
      log: this.log,
    }).catch((error) => this.noteSpendingOutcomeUnknown(error, spending, owner));
    this.noteSpendingSpent(spending, owner);
    return result;
  }

  // --- Multi Send (K 5.6 ChatService+MultiSend): several of the account's own addresses to one place, in one transaction.
  // `picks`: `[{ index }]`, index null for the Chatting Address. The picked addresses' coins come from one node read.
  async multiSendSources({ mnemonic, passphrase = "", passphraseForm = "nfkd", picks }) {
    this.requireSdk();
    await this.connect();
    const wallets = (picks || []).map((pick) => (pick.index == null
      ? { index: null, address: this.address, isChatting: true, isQuantum: false }
      : (() => { const w = deriveSpendingWallet(this.kaspa, mnemonic, pick.index, passphrase, { passphraseForm }); return { index: pick.index, address: w.address, isChatting: false, isQuantum: Boolean(w.quantum), wallet: w }; })()));
    if (!wallets.length || wallets.some((w) => !w.address)) throw new Error("Could not derive this spending address");
    const addresses = wallets.map((w) => w.address);
    const response = await this.withRpc(async (rpc) => checkedUtxoAnswer(await rpc.getUtxosByAddresses(addresses)), { retries: 1, label: "Multi send coins" });
    const listed = excludeJustSpentUtxos(sanitizeUtxoEntries(response?.entries));
    const usable = excludeReservedUtxos(excludeCovenantUtxos(listed));
    const sources = wallets.map((w) => ({ ...w, entries: usable.filter((entry) => String(entry.address ?? entry.entry?.address ?? "") === w.address) }));
    return { sources, listed };
  }

  /** The plan for the Review (`amountSompi` null is Max): what leaves each address, the fee, where the rest goes. */
  async planMultiSend({ mnemonic, passphrase = "", passphraseForm = "nfkd", picks, recipientAddress, amountSompi = null, extraFeeSompi = 0n, freshChangeAddress }) {
    const { sources } = await this.multiSendSources({ mnemonic, passphrase, passphraseForm, picks });
    const plan = planMultiSend({ kaspa: this.kaspa, sources, amountSompi, recipientAddress, extraFeeSompi: BigInt(extraFeeSompi || 0n), freshChangeAddress });
    return { ...plan, leaving: multiSendLeaving(plan) };
  }

  /** What the picked addresses can spend now, together. */
  async multiSendBalance({ mnemonic, passphrase = "", passphraseForm = "nfkd", picks }) {
    const { sources } = await this.multiSendSources({ mnemonic, passphrase, passphraseForm, picks });
    return sources.flatMap((s) => s.entries).reduce((all, entry) => all + BigInt(entry.amount ?? 0), 0n);
  }

  /**
   * Sends it: the plan built again from the coins of this moment, refused when it would pay more than the Review said
   * (`expectedFeeSompi`) or spend from other addresses (`expectedFrom`). `claimFreshChange()` gives the fresh quantum
   * slot when the change can't go back to the address it came from. Never anything back onto a quantum key this send
   * puts on chain, and such an address can't pay itself.
   */
  async sendMulti({ mnemonic, passphrase = "", passphraseForm = "nfkd", picks, recipientAddress, amountSompi, extraFeeSompi = 0n, expectedFeeSompi = null, expectedFrom = null, claimFreshChange, freshChangeAddress, owner = this.address }) {
    const amount = BigInt(amountSompi);
    if (amount <= 0n) throw new Error("Amount must be greater than 0.");
    const { sources, listed } = await this.multiSendSources({ mnemonic, passphrase, passphraseForm, picks });
    if (this.address !== owner) throw new Error("Not sent: you switched accounts before this went out.");
    const plan = planMultiSend({ kaspa: this.kaspa, sources, amountSompi: amount, recipientAddress, extraFeeSompi: BigInt(extraFeeSompi || 0n), freshChangeAddress });
    const used = new Set(plan.coins.map((coin) => coin.address));
    // the Review lists who pays: other addresses than those, and it's shown again first (K audit 2026-12-17 M3)
    if (expectedFrom && (expectedFrom.size !== used.size || [...used].some((a) => !expectedFrom.has(a)))) throw sendFeeChangedError(plan.feeSompi);
    checkFeeAgainstReview(plan.feeSompi, expectedFeeSompi);
    const revealed = sources.filter((s) => s.isQuantum && used.has(s.address));
    if (revealed.some((s) => s.address.toLowerCase() === String(recipientAddress).toLowerCase())) {
      throw new Error("A quantum-protected address can't pay itself: this send puts its key on chain. Pick another one to send from.");
    }
    let changeAddress = plan.change > 0n ? plan.changeOwner : null;
    if (plan.changeGoesToFresh) {
      const fresh = await claimFreshChange?.();
      if (!fresh?.address) throw new Error("Couldn't prepare the next address. Try again.");
      changeAddress = fresh.address;
    }
    const signers = {};
    for (const source of sources) {
      if (!used.has(source.address)) continue;
      signers[source.address] = source.index == null
        ? { privateKey: this.privateKeyHex }
        : { privateKey: source.wallet.privateKeyHex, redeemScript: source.wallet.redeemScript || null };
    }
    const tx = buildMultiSendTx(this.kaspa, plan, { recipientAddress, changeAddress, signers });
    if (this.address !== owner) throw new Error("Not sent: you switched accounts before this went out.");
    noteSubmittedTransaction(tx);
    if (plan.changeGoesToFresh) tellOwnChange(tx.id, changeAddress); // its leftover, noted before it goes out
    const spends = plan.spentOutpoints;
    const submit = (activeRpc, { allowOrphan = false } = {}) => activeRpc.submitTransaction({ transaction: tx, allowOrphan });
    let txid;
    try {
      txid = await submitConfirmingAcceptance({ rpc: this.rpc, withRpc: this.withRpc.bind(this), submit, txid: tx.id, spends, label: "Multi send", log: this.log, escalateOrphan: false,
        marksUnknownOutcome: !used.has(String(recipientAddress)) });
    } catch (error) {
      // it may have landed: the keys on chain
      if (error?.code === SEND_OUTCOME_UNKNOWN) for (const s of revealed) this.noteSpendingSpent(s.wallet, owner);
      throw error;
    }
    for (const s of revealed) this.noteSpendingSpent(s.wallet, owner);
    return { txids: [txid], amountSompi: plan.amount, plan, listed, changeAddress, used: [...used] };
  }

  // --- Slow sends (K 5.6 SlowSends): a payment out and not in a block yet, and its fee raised with the same coins.

  /** The transaction a send from here put out with this id, as plain data (engine/transactions.js), or null. */
  slowSendSnapshot(txid) { return submittedTransactionSnapshot(txid); }

  /**
   * Where a waiting payment is, as far as the network can say: `{ landed: txid }` once one of its tries is in a block,
   * "waiting" while a node holds one, else "unknown". `item`: engine/slow-sends.js.
   */
  async slowSendLook(item, { now = Date.now() } = {}) {
    this.requireSdk();
    const ids = new Set((item?.txIds || []).map((id) => String(id).toLowerCase()));
    const addresses = [...new Set((item?.outputs || []).map((output) => slowSendOutputAddress(this.kaspa, output)).filter(Boolean))];
    const landed = async () => {
      if (!addresses.length) return null;
      try {
        const coins = await this.getUtxosWithCovenants(addresses, { includeJustSpent: true });
        const hit = coins.find((coin) => BigInt(coin.blockDaaScore ?? 0) > 0n && ids.has(String(coin.outpoint?.transactionId || "").toLowerCase()));
        return hit ? String(hit.outpoint.transactionId).toLowerCase() : null;
      } catch { return null; }
    };
    // a node holding it first: while it waits, no coin read (K audit 2026-12-21 B3). A try a node still holds a moment after
    // another landed only delays the answer to the next look; a raise then is refused by the node, never paid twice.
    for (const id of [...ids].reverse()) {
      const entry = await this.getMempoolEntry(id);
      if (entry && entry.isOrphan !== true) return "waiting";
    }
    const found = await landed();
    if (found) return { landed: found };
    // paid, and its outputs spent again already: the built-in REST server says whether it was accepted
    if (now - Number(item?.startedAt || now) > 30_000) {
      for (const id of ids) {
        if (await isTransactionKnown({ withRpc: this.withRpc.bind(this), txid: id, afterRejection: true })) return { landed: id };
      }
    }
    return "unknown";
  }

  /** Whether every coin a waiting payment spends is still unspent (true), any isn't (false), or nobody answered (null). */
  async slowSendCoinsThere(item) {
    this.requireSdk();
    try {
      const listed = await this.getUtxosWithCovenants([...new Set((item?.coins || []).map((coin) => coin.address))], { includeJustSpent: true });
      const there = new Set(listed.map((coin) => `${String(coin.outpoint?.transactionId || "").toLowerCase()}:${coin.outpoint?.index}`));
      return (item?.coins || []).every((coin) => there.has(`${String(coin.txId).toLowerCase()}:${coin.index}`));
    } catch { return null; }
  }

  /**
   * The same payment, same coins, at `outputs` (engine/slow-sends.js slowSendOutputsAtFee), signed and sent in the
   * waiting one's place (SubmitTransactionReplacement). Signs with the Chatting Address's key or a spending address's,
   * each checked against the address its coin is on. Returns the new transaction id; throws when the node refused it.
   * `answerLost` on the error when nobody can say whether the node took it. `onSigned(txid)`: its id, before it goes out.
   */
  async raiseSlowSend({ item, outputs, mnemonic = null, passphrase = "", passphraseForm = "nfkd", owner = this.address, onSigned = null }) {
    this.requireSdk();
    await this.connect();
    if (!item || owner !== this.address || item.owner !== owner) throw slowSendFailure("gone");
    const signers = {};
    for (const coin of item.coins) {
      if (signers[coin.address]) continue;
      if (coin.spendingIndex == null) {
        if (String(coin.address).toLowerCase() !== String(this.address).toLowerCase() || !this.privateKeyHex) throw slowSendFailure("gone");
        signers[coin.address] = { privateKey: this.privateKeyHex };
        continue;
      }
      if (!mnemonic) throw new Error("Sign in again to do this.");
      const wallet = deriveSpendingWallet(this.kaspa, mnemonic, coin.spendingIndex, passphrase, { passphraseForm });
      if (String(wallet.address).toLowerCase() !== String(coin.address).toLowerCase()) throw slowSendFailure("gone");
      signers[coin.address] = { privateKey: wallet.privateKeyHex, redeemScript: wallet.redeemScript || null };
    }
    const tx = buildRaisedSlowSend(this.kaspa, item, outputs, signers);
    const txid = String(tx.id).toLowerCase();
    if (this.address !== owner) throw slowSendFailure("gone");
    onSigned?.(txid);
    noteSubmittedTransaction(tx);
    try {
      const answer = await this.withRpc(async (rpc) => {
        if (typeof rpc?.submitTransactionReplacement !== "function") throw new Error("This node can't raise a fee.");
        return rpc.submitTransactionReplacement({ transaction: tx });
      }, { retries: 0, label: "Raise the fee" });
      const named = String(answer?.transactionId || "").toLowerCase();
      if (named && named !== txid) this.log?.(`Raise the fee: the node answered ${named} for ${txid}.`);
      return txid;
    } catch (error) {
      if (await isTransactionKnown({ withRpc: this.withRpc.bind(this), txid, afterRejection: !isRpcConnectionError(error) })) return txid;
      if (isRpcConnectionError(error)) { error.answerLost = true; error.txid = txid; }
      throw error;
    }
  }

  // Fee estimate ({ sdkFeeKas, policyFeeKas }) for a send FROM an arbitrary address (spending
  // addresses), mirroring estimateSendFee for the chatting address. `payloadBytes` sizes a payment
  // that carries its encrypted payment payload (a memo makes it longer).
  // `quantumChange`: the send's change goes to a fresh quantum-safe address (transactions.js).
  async estimateSendFeeForAddress(address, amountKas = "0.2", selectedOutpoints = null, payloadBytes = 0, destinationAddress = null, { quantumChange = false, extraFeeSompi = 0n } = {}) {
    if (!this.kaspa || !address) return null;
    await this.connect();
    return estimateSendFeeDetail({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      sourceAddress: address,
      destinationAddress,
      amountKas: String(amountKas || "0.2"),
      payloadBytes: Math.max(0, Number(payloadBytes) || 0),
      selectedOutpoints,
      quantumChange,
      extraFeeSompi,
    });
  }

  // Compound: sweep every UTXO at a spending address into one (self-send, no change).
  // `destinationAddress`: where the coins go, the address itself by default. A quantum-safe
  // address's compound puts its key on chain, so the app gives it a fresh quantum-safe slot (K
  // 5d9bb760, audit 2026-12-01 M2); a compound of one with no destination is refused.
  async compoundSpending({ mnemonic, index, passphrase = "", passphraseForm = "nfkd", totalFeeKas = null, feeMultiplier = 1, selectedOutpoints = null, owner = this.address, expectedAddress = null, destinationAddress = null }) {
    this.requireSdk();
    await this.connect();
    const spending = deriveSpendingWallet(this.kaspa, mnemonic, index, passphrase, { passphraseForm });
    requireSpendingAddress(spending, expectedAddress);
    if (spending.quantum && (!destinationAddress || String(destinationAddress).toLowerCase() === String(spending.address).toLowerCase())) {
      throw new Error(QUANTUM_CHANGE_UNAVAILABLE);
    }
    let result;
    try {
      result = await sweepAllToSelf({
        kaspa: this.kaspa,
        rpc: this.rpc,
        withRpc: this.withRpc.bind(this),
        privateKey: spending.privateKey,
        sourceAddress: spending.address,
        destinationAddress,
        totalFeeSompi: totalFeeSompiFrom(totalFeeKas),
        feeMultiplier,
        selectedOutpoints,
        redeemScript: spending.redeemScript || null,
        log: this.log,
      });
    } catch (error) {
      // A chunked compound whose earlier transactions went out has spent already, and one that
      // never got an answer may have.
      if (error?.submittedTxids?.length || error?.code === SEND_OUTCOME_UNKNOWN) this.noteSpendingSpent(spending, owner);
      throw error;
    }
    this.noteSpendingSpent(spending, owner);
    return result;
  }

  async drawQrFor(canvas, payload, colorOptions) {
    return drawKaspaQr(canvas, payload, colorOptions);
  }

  createMessageEnvelope(details) {
    return createMessageEnvelope(details);
  }

  async loadKasiaCipher() {
    this.cipher = await loadKasiaCipher();
    return this.cipher;
  }

  isKasiaCipherLoaded() {
    return isKasiaCipherLoaded();
  }

  async deriveConversationAliases(peerAddress) {
    if (!this.privateKeyHex) throw new Error("Generate or import a private key first.");
    if (!this.isKasiaCipherLoaded()) throw new Error("Load Kasia Cipher WASM first.");
    return deriveKasiaAliases(this.privateKeyHex, peerAddress);
  }

  async createEncryptedMessageEnvelope(details) {
    const peerAddress = details?.toAddress;
    const sender = details?.fromAddress || null;
    // the account it was written in, before and after the wait below: left meanwhile, it isn't sealed as the next one
    if (sendAccountMismatch(sender, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    const aliases = await this.deriveConversationAliases(peerAddress);
    if (sendAccountMismatch(sender, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    const { quantumSafeOffer = null, ...rest } = details || {};
    return createEncryptedMessageEnvelope({
      ...rest,
      alias: aliases.theirAlias,
      deterministicAliases: aliases,
      senderPrivateKeyHex: this.privateKeyHex,
      sealMessage: (address, text) => this.sealForPeer(address, text, { offer: quantumSafeOffer, sender }),
    });
  }

  // --- Quantum-safe chats (K 4e2f96c6, engine/quantum-safe.js). The app hands over its account's keys (from the
  // words) through a provider: { keys, store, ledger, cannotReadNow } for the active account, or null (no words here,
  // locked, a key-only account). Every 1:1 open tries a quantum-safe type first, then today's ECIES.

  setQuantumSafeProvider(provider) { this.quantumSafeProvider = typeof provider === "function" ? provider : null; }

  /** The active account's quantum-safe session, or null. */
  quantumSafeSession() {
    try {
      const session = this.quantumSafeProvider?.() || null;
      return session?.keys && session.keys.account === String(this.address || "").toLowerCase() ? session : null;
    } catch { return null; }
  }

  /** What a quantum-safe blob reads as: text, or a binary media frame as its media JSON (K ChatService.sealedText). */
  static quantumSafeText(plain) {
    const media = mediaEnvelopeFromFrame(plain);
    if (media != null) return media;
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  }

  /** `{ status, text?, chatKey?, box? }` for sealed hex: "not" (today's way), "opened" or "waiting" (its setup not read here yet). */
  openQuantumSafeHex(encryptedHex, { counterpart = null, txid = null } = {}) {
    const bytes = qsBytes(encryptedHex);
    if (!bytes || quantumSafeKind(bytes) == null) return { status: "not" };
    const session = this.quantumSafeSession();
    if (!session || !this.privateKeyHex) return { status: "not" };
    const result = openQuantumSafe(bytes, { keys: session.keys, store: session.store, privateKey: qsBytes(this.privateKeyHex), counterpart });
    if (result.status !== "opened") return result;
    let text;
    try { text = KaspaEngine.quantumSafeText(result.plaintext); } catch { return { status: "not" }; }
    if (txid) session.ledger?.note(txid);
    return { ...result, text, kind: bytes[3] };
  }

  /** `options`: { counterpart (the other side, a setup needs it), txid (the quantum-safe ledger) }. */
  async decryptKasiaMessage(encryptedHex, options = {}) {
    if (!this.privateKeyHex) throw new Error("Generate or import a private key first.");
    const opened = this.openQuantumSafeHex(encryptedHex, options || {});
    if (opened.status === "opened") return opened.text;
    if (opened.status === "waiting") throw Object.assign(new Error("Waiting for this chat's quantum-safe key."), { quantumSafeWaiting: true });
    return decryptKasiaMessage(encryptedHex, this.privateKeyHex);
  }

  /** A message or payment memo this wallet sealed to `recipientAddress`, read back with the seed. */
  async decryptSentMessage(encryptedHex, recipientAddress, options = {}) {
    if (!this.privateKeyHex) throw new Error("Generate or import a private key first.");
    const opened = this.openQuantumSafeHex(encryptedHex, { ...(options || {}), counterpart: recipientAddress });
    if (opened.status === "opened") return opened.text;
    if (opened.status === "waiting") throw Object.assign(new Error("Waiting for this chat's quantum-safe key."), { quantumSafeWaiting: true });
    return decryptSentKasiaMessage(encryptedHex, this.privateKeyHex, recipientAddress);
  }

  /** Seals a 1:1 message, memo or payment record to `address` (K QuantumSafeSealing): with the chat's quantum-safe key,
   *  as a setup when `offer` is for them, self-sealed in your own chat; otherwise today's way. `price`: only its size
   *  matters (a fee estimate), so no chat key is kept from it. */
  async sealForPeer(address, clearText, { offer = null, price = false, sender = null } = {}) {
    if (sendAccountMismatch(sender, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    const session = this.quantumSafeSession();
    if (session && this.privateKeyHex) {
      const text = String(clearText ?? "");
      const frame = mediaFrameForEnvelope(text);
      const plain = frame || new TextEncoder().encode(text);
      const blob = sealQuantumSafe(plain, address, {
        context: { keys: session.keys, store: session.store, cannotReadNow: Boolean(session.cannotReadNow) },
        senderPrivateKey: price ? null : qsBytes(this.privateKeyHex),
        offer,
      });
      if (blob) return { encryptedHex: qsHex(blob), encryptedBytes: blob, mediaFrame: Boolean(frame), quantumSafe: true };
    }
    return encryptKasiaContextualMessage(address, clearText, this.privateKeyHex);
  }

  /** A note only this account reads (a self-stash note): self-sealed (type 3) with the key from its words when it has
   *  them (K buildSelfStashTx), else today's way to its own key. */
  async sealToSelf(text) {
    const session = this.quantumSafeSession();
    if (session) {
      const blob = sealQuantumSafe(new TextEncoder().encode(String(text ?? "")), this.address, { context: { keys: session.keys, store: session.store } });
      if (blob) return { encryptedHex: qsHex(blob), encryptedBytes: blob, quantumSafe: true };
    }
    return encryptKasiaMessage(this.address, text);
  }

  /** What this wallet sent to `contact` that the seed can read (engine/sync.js). */
  async syncSentMessages(details = {}) {
    this.requireWallet();
    if (!this.isKasiaCipherLoaded()) await this.loadKasiaCipher();
    const { theirAlias } = await this.deriveConversationAliases(details.contact?.address);
    return syncSentMessagesFromIndexer({
      ...details, walletAddress: this.address, alias: theirAlias,
      decryptSent: (encryptedHex, recipientAddress, options) => this.decryptSentMessage(encryptedHex, recipientAddress, options),
    });
  }

  /** The memo of a chat payment this wallet sent, from its transaction's payload. */
  async sentPaymentMemo(payloadHex, recipientAddress) {
    return sentPaymentMemoFromPayload(payloadHex, recipientAddress, (encryptedHex, address, options) => this.decryptSentMessage(encryptedHex, address, options));
  }

  // --- Group chat adapters (thin wiring over the wallet, cipher, and indexer;
  // the crypto/codec lives in group.js, orchestration/state in group-store.js). ---

  // x-only (32-byte) Schnorr pubkey hex for a kaspa: address, used to derive a
  // member's blinded group id and to address gctl control messages. The cipher
  // WASM already needs this for ECIES, so we reuse its extractor and normalize a
  // 33-byte compressed key down to x-only.
  async xOnlyPubKeyForAddress(address) {
    const cipher = await loadKasiaCipher();
    if (typeof cipher.debug_address_to_pubkey !== "function") {
      throw new Error("Kasia cipher runtime is missing address to pubkey support. Re-run npm run setup:cipher.");
    }
    let hex = String(cipher.debug_address_to_pubkey(String(address)) || "").trim().toLowerCase().replace(/^0x/, "");
    if (hex.length === 66 && (hex.startsWith("02") || hex.startsWith("03"))) hex = hex.slice(2); // compressed to x-only
    if (hex.length !== 64) throw new Error(`Unexpected pubkey length for ${address}.`);
    return hex;
  }

  // Broadcasts a group payload string (kchat:1:gcomm: or :gctl:) as a
  // pay-to-self transaction with the string in the native payload field, the
  // same self-stash mechanism 1:1 COMM messages use.
  async sendGroupPayload(payloadString, { amountKas = KASIA_INTEGRATION_STATUS.defaultMessageAmountKas, feeKas = "0", ownerAddress = null } = {}) {
    // `ownerAddress`: the account the message was sealed for; checked again after the connect, the
    // last await before its keys are used (iOS 83806b3d).
    if (sendAccountMismatch(ownerAddress, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    this.requireWallet();
    await this.connect();
    if (sendAccountMismatch(ownerAddress, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    return sendPayloadTransaction({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      privateKey: this.privateKey,
      sourceAddress: this.address,
      destinationAddress: this.address,
      amountKas,
      feeKas: clampMessageFeeKas(feeKas),
      payload: new TextEncoder().encode(String(payloadString)),
      log: this.log,
    });
  }

  // gctl control messages ride the existing 1:1 ECIES channel: encrypt the JSON
  // to a member's address, decrypt an incoming one with our own key. A quantum-safe group's (K a943d638, `quantumSafe`):
  // to someone else a box to their published key, to this account sealed with its own key from its words.
  async encryptGroupControl(memberAddress, json, { quantumSafe = false } = {}) {
    if (quantumSafe) {
      const session = this.quantumSafeSession();
      if (!session) throw new Error("This group is quantum-safe, and this device can't seal its keys.");
      const to = String(memberAddress || "").toLowerCase();
      const plain = new TextEncoder().encode(String(json));
      if (to === session.account) return qsHex(sealSelf(plain, session.keys.selfKey));
      const found = await session.directory.lookup(to);
      if (found.status !== "key") throw Object.assign(new Error("Couldn't check whether a member can get quantum-safe keys. Try again."), { quantumSafeUnchecked: to });
      return qsHex(boxTo(plain, found.record, to));
    }
    const { encryptedHex } = await encryptKasiaMessage(memberAddress, json);
    return encryptedHex;
  }
  async decryptGroupControl(encryptedHex) {
    return (await this.decryptGroupControlDetailed(encryptedHex)).text;
  }
  /** `{ text, quantumSafeKind }`: 3 (this account's own copy, self-sealed), 4 (a box to its key) or null (today's way). */
  async decryptGroupControlDetailed(encryptedHex) {
    this.requireWallet();
    const opened = this.openQuantumSafeHex(encryptedHex, {});
    if (opened.status === "opened") return { text: opened.text, quantumSafeKind: opened.kind };
    return { text: await decryptKasiaMessage(encryptedHex, this.privateKeyHex), quantumSafeKind: null };
  }
  /** `address`'s published quantum-safe key: { status: "key", record } | { status: "none" } | { status: "unknown" }; null
   *  when this account can't seal the quantum-safe way here (no words). */
  async quantumSafeLookup(address, { refresh = false } = {}) {
    const session = this.quantumSafeSession();
    if (!session) return null;
    return session.directory.lookup(address, { refresh });
  }

  // Indexer scans (delegate to group-indexer, defaulting to the configured indexer).
  async scanGroupMessages(blindedGroupIdHex, cursor = null, limit = 50) {
    return queryGroupMessages({ indexerUrl: getEndpoint("kasiaIndexer"), blindedGroupIdHex, cursor, limit });
  }
  async scanGroupMessagesSince(blindedGroupIds, sinceBlockTime, limit = 200) {
    return queryGroupMessagesSince({ indexerUrl: getEndpoint("kasiaIndexer"), blindedGroupIds, sinceBlockTime, limit });
  }
  async scanGroupControlByRecipient(cursor = null, limit = 50) {
    this.requireWallet();
    return queryGroupControlByRecipient({ indexerUrl: getEndpoint("kasiaIndexer"), recipient: this.address, cursor, limit });
  }
  // One page of the by-recipient stream after `cursor`: { rows, nextCursor, rawCount }. The group
  // store owns the persisted cursor and the page budget (DSK-041, iOS catchUpGroupControlByRecipient).
  async scanGroupControlByRecipientPage(cursor = null, limit = 50) {
    this.requireWallet();
    return queryGroupControlByRecipientPage({ indexerUrl: getEndpoint("kasiaIndexer"), recipient: this.address, cursor, limit });
  }
  // The indexer the group reads go to. A stored stream cursor is only meaningful to the indexer
  // that issued it, so the group store keys its cursor by this too.
  groupIndexerUrl() {
    return String(getEndpoint("kasiaIndexer") || "");
  }
  async scanGroupControlBySender(sender, cursor = null, limit = 50) {
    return queryGroupControlBySender({ indexerUrl: getEndpoint("kasiaIndexer"), sender, cursor, limit });
  }

  kasiaProtocol() {
    return KASIA_PROTOCOL;
  }

  kasiaIntegrationStatus() {
    return KASIA_INTEGRATION_STATUS;
  }

  buildCommMessage(details) {
    return buildCommMessage(details);
  }

  async buildEncryptedCommMessage(details) {
    return buildEncryptedCommMessage({ ...details, encryptMessage: async (address, text) => {
      const envelope = await createEncryptedMessageEnvelope({ toAddress: address, text, ...details });
      return { encryptedHex: envelope.encryptedHex };
    } });
  }

  makeKasiaCommPayload(details) {
    return makeKasiaCommPayload(details);
  }

  parseKasiaPayloadHex(payloadHex) {
    return parseKasiaPayloadHex(payloadHex);
  }

  decodeKasiaPayload(payloadHexOrProtocolString) {
    return decodePayload(payloadHexOrProtocolString);
  }

  async sendMessagePreview(details) {
    return sendMessagePreview(details);
  }

  async sendMessageOnchain(details) {
    return sendMessageOnchain({ engine: this, ...details });
  }

  /** The fee (BigInt sompi) of a 0.2 KAS self-transfer carrying `payloadBytes` of payload, built
   *  the way the send builds it (optionally only from `selectedOutpoints`); null when unknown.
   *  Used to quote a .kachat profile record before saving it (iOS profileFee). */
  async estimatePayloadFeeSompi(payloadBytes = 0, selectedOutpoints = null) {
    if (!this.kaspa || !this.address) return null;
    await this.connect();
    const detail = await estimateOnchainFeeDetail({
      kaspa: this.kaspa, rpc: this.rpc, withRpc: this.withRpc.bind(this),
      sourceAddress: this.address, amountKas: "0.2", payloadBytes, selectedOutpoints,
    });
    return detail ? detail.feeSompi : null;
  }

  async estimateMessageFee(payloadBytes = 0, { singleInput = false } = {}) {
    if (!this.kaspa || !this.address) return null;
    await this.connect();
    return estimateOnchainFee({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      sourceAddress: this.address,
      amountKas: "0.2",
      payloadBytes,
      singleInput,
    });
  }

  // Estimate the network fee for sending `amountKas`. The fee scales with the number of UTXOs the
  // SDK has to spend to cover the amount, so passing the real amount (rather than a fixed sample)
  // reflects the UTXOs actually present — matches iOS's per-amount fee estimate.
  // Returns { sdkFeeKas, policyFeeKas }: the SDK's automatic base fee, and the iOS-policy fee
  // (mass * 100 sompi/gram) the Send screen displays and pays.
  // `destinationAddress` (optional): priced with the recipient's own output script, so the fee
  // shown is the fee the send pays (iOS 4922804) - a longer script costs more mass.
  // `extraFeeSompi`: what's added for speed now, so the coins are picked as the send picks them.
  async estimateSendFee(amountKas = "0.2", selectedOutpoints = null, payloadBytes = 0, destinationAddress = null, { extraFeeSompi = 0n } = {}) {
    if (!this.kaspa || !this.address) return null;
    await this.connect();
    return estimateSendFeeDetail({
      kaspa: this.kaspa,
      rpc: this.rpc,
      withRpc: this.withRpc.bind(this),
      sourceAddress: this.address,
      destinationAddress,
      amountKas: String(amountKas || "0.2"),
      payloadBytes: Math.max(0, Number(payloadBytes) || 0),
      selectedOutpoints,
      extraFeeSompi,
    });
  }

  /** A chat payment's payload, exactly as iOS builds it (KasiaTransactionBuilder.buildPaymentPayload):
   *  ASCII "kchat:1:pay:" followed by the raw cipher bytes of the JSON
   *  {"type":"payment","message":<memo>,"amount":<sompi>,"timestamp":<ms>,"version":1}, encrypted
   *  to the contact's chat address. Returns { payloadBytes: Uint8Array, payloadHex }. */
  async buildPaymentPayload({ receiver, note = "", amountSompi, sender = null }) {
    return buildEncryptedPaymentPayload({
      receiver,
      note,
      amountSompi,
      // With our key, so the seed can read the memo back (iOS bfe9f022).
      encryptMessage: (address, text) => this.sealForPeer(address, text, { sender }),
    });
  }

  /** The same payment record sealed to `receiver`'s chat key, as lowercase hex (iOS a6bd60a
   *  sealedPaymentHex) - the last field of a KaPosts tip. Returns { sealedHex, clearText }. */
  async sealPaymentRecord({ receiver, note = "", amountSompi }) {
    // With our key, so the seed can read a tip's memo back, as a chat payment's (K 1c54aa68 sealedPaymentHex(
    // senderPrivateKey:), audit 2026-12-10-5): a random key left it readable by the author alone, forever.
    return sealPaymentRecord({ receiver, note, amountSompi, encryptMessage: (address, text) => this.sealForPeer(address, text) });
  }

  async createEncryptedHandshakeEnvelope(details) {
    const peerAddress = details?.toAddress;
    const aliases = await this.deriveConversationAliases(peerAddress);
    return createEncryptedHandshakeEnvelope({
      ...details,
      alias: aliases.theirAlias,
      encryptMessage: async (address, text) => {
        const result = await import("./kasia-cipher.js");
        return result.encryptKasiaMessage(address, text);
      },
    });
  }

  async sendHandshakeOnchain(details) {
    return sendHandshakeOnchain({ engine: this, ...details });
  }

  /** `forAddress` (optional): the account the caller derived the note's aliases for. The note is
   *  sealed to - and stamped with - the account active NOW, never re-read after an await, and
   *  sendSelfStashOnchain refuses it once another account is active (iOS dfaba68). */
  async createSelfStashEnvelope(details = {}) {
    const owner = this.address;
    if (!owner) throw new Error("Load a wallet before saving conversation recovery data.");
    const { forAddress, ...rest } = details || {};
    if (forAddress && forAddress !== owner) throw new Error(SELF_STASH_ACCOUNT_CHANGED);
    return createSelfStashEnvelope({
      ...rest,
      ownerAddress: owner,
      // the account active when it was asked for: sealToSelf seals to this.address, checked to be `owner`
      encryptToSelf: async (text) => {
        if (this.address !== owner) throw new Error(SELF_STASH_ACCOUNT_CHANGED);
        return this.sealToSelf(text);
      },
    });
  }

  async sendSelfStashOnchain(details) {
    return sendSelfStashOnchain({ engine: this, ...details });
  }

  /** This account's quantum-safe key record (K publishQuantumSafeKeyIfNeeded): a self-send carrying `payloadBytes`, paid
   *  from the chatting address with the fewest coins, largest first, at the least fee. Returns { txid, spentOutpoints }. */
  async sendQuantumSafeKeyRecord(payloadBytes, { ownerAddress } = {}) {
    if (sendAccountMismatch(ownerAddress, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    this.requireWallet();
    await this.connect();
    if (sendAccountMismatch(ownerAddress, this.address)) throw new Error(SEND_ACCOUNT_CHANGED);
    const sendResult = await sendPayloadToSelf({ kaspa: this.kaspa, rpc: this.rpc, withRpc: this.withRpc.bind(this), privateKey: this.privateKey, sourceAddress: this.address, payload: payloadBytes, log: this.log });
    return { txid: sendResult.txids?.[0] || "", spentOutpoints: sendResult.spentOutpoints || [] };
  }

  async syncSelfStashFromChain(details = {}) {
    this.requireWallet();
    if (!this.isKasiaCipherLoaded()) await this.loadKasiaCipher();
    return syncSelfStashFromChain({
      ...details,
      walletAddress: this.address,
      privateKeyHex: this.privateKeyHex,
      decryptMessage: async (encryptedHex, _privateKeyHex, options) => this.decryptKasiaMessage(encryptedHex, options),
    });
  }

  /** This wallet's saved-handshake notes from the indexer, from `startBlockTime` (0: every one):
   *  { stashes, complete }. */
  async fetchSavedHandshakeNotes({ startBlockTime = 0 } = {}) {
    this.requireWallet();
    if (!this.isKasiaCipherLoaded()) await this.loadKasiaCipher();
    return fetchSavedHandshakeNotes({
      startBlockTime,
      walletAddress: this.address,
      privateKeyHex: this.privateKeyHex,
      indexerUrl: getEndpoint("kasiaIndexer"),
      decryptMessage: async (encryptedHex, _privateKeyHex, options) => this.decryptKasiaMessage(encryptedHex, options),
    });
  }

  buildConversationSyncPlan(details) {
    return buildConversationSyncPlan(details);
  }

  async syncConversationPreview(details) {
    return syncConversationPreview(details);
  }

  async testKasiaIndexer(indexerUrl = DEFAULT_KASIA_INDEXER_URL) {
    return testKasiaIndexer(indexerUrl);
  }

  // --- No-handshake first contact (NO_HANDSHAKE_MESSAGING.md) ---
  inboxTagFor(address) { return inboxTagFor(address); }

  async probeInboxSupport(indexerUrl) { return probeInboxSupport(indexerUrl || undefined); }

  /** People who wrote to this wallet first: [{ sender, txid, blockTime }] newer than `cursor`. */
  async fetchInboxMessages({ cursor = 0, indexerUrl } = {}) {
    this.requireWallet();
    return fetchInboxMessages({ tag: inboxTagFor(this.address), cursor, indexerUrl: indexerUrl || undefined });
  }

  async syncIncomingHandshakesFromIndexer(details = {}) {
    this.requireWallet();
    if (!this.isKasiaCipherLoaded()) await this.loadKasiaCipher();
    return syncIncomingHandshakesFromIndexer({
      ...details,
      walletAddress: this.address,
      privateKeyHex: this.privateKeyHex,
      decryptMessage: async (encryptedHex, _privateKeyHex, options) => this.decryptKasiaMessage(encryptedHex, options),
    });
  }

  // Handshakes this wallet SENT — restore-parity pass, see sync.js. No cipher needed.
  async syncOutgoingHandshakesFromIndexer(details = {}) {
    this.requireWallet();
    return syncOutgoingHandshakesFromIndexer({ ...details, walletAddress: this.address });
  }

  async syncIncomingPayments(details) {
    if (!this.address) throw new Error("Generate or import a wallet before payment sync.");
    // The decryptor reads the memo a payment carries in its payload (kchat:1:pay:), when it has one.
    const decryptMessage = this.privateKeyHex ? async (encryptedHex, _privateKeyHex, options) => this.decryptKasiaMessage(encryptedHex, options) : null;
    // what this wallet sent them from another device comes back with its memo too (K fetchOutgoingPayments)
    const decryptSent = this.privateKeyHex ? (encryptedHex, address, options) => this.decryptSentMessage(encryptedHex, address, options) : null;
    return syncIncomingPaymentsFromRest({
      ...details, walletAddress: this.address, decryptMessage, decryptSent,
      confirmUnspentPayment: (txid, walletAddress, amountSompi) => this.nodeConfirmsIncomingPayment(txid, walletAddress, amountSompi),
      log: (line) => this.log?.(line),
    });
  }

  /** The received-payment check of one REST transaction for this wallet (engine/sync.js
   *  checkIncomingRestPayment, iOS 5806362 + 8116ab9 + 5a78d06), for a payment path outside the
   *  per-contact sync - the UI's stranger-payment sweep (DSK-052). Signatures, then for an
   *  "unknown" verdict our node (the coins) and the KaChat indexer (the sender); held on unknown.
   *  Returns `{ action: "file" | "hold" | "drop", sender, nodeOnly, reason, check }`. */
  async checkIncomingRestPayment(tx, { amountSompi, restSender = "", blockTime = 0 } = {}) {
    if (!this.address) return { action: "hold", sender: null, nodeOnly: false, reason: "no-wallet", check: "unknown" };
    return checkIncomingRestPayment(tx, {
      walletAddress: this.address, amountSompi, restSender, blockTime,
      confirmUnspentPayment: (txid, walletAddress, sompi) => this.nodeConfirmsIncomingPayment(txid, walletAddress, sompi),
      log: (line) => this.log?.(line),
    });
  }

  /** Whether our node lists coins created by `txid` that pay `address` exactly `amountSompi` (the
   *  payment's outputs to us, still unspent) - iOS 8116ab9 nodeConfirmsIncomingPayment, XP-033.
   *  The node is a second source the REST API can't speak for; a coin already spent can't be seen
   *  this way, so such a payment stays held. Any failure (no SDK, no node, a bad answer) is false. */
  async nodeConfirmsIncomingPayment(txid, address, amountSompi) {
    try {
      const amount = BigInt(amountSompi);
      const want = String(txid || "").toLowerCase();
      if (amount <= 0n || !want || !address) return false;
      const utxos = await this.getUtxosWithCovenants([address]);
      let paid = 0n;
      for (const utxo of utxos) if (utxo.outpoint.transactionId === want) paid += utxo.amount;
      return paid === amount;
    } catch {
      return false;
    }
  }

  async syncConversationFromIndexer(details) {
    if (!this.privateKeyHex || !this.address) throw new Error("Generate or import a wallet before real sync.");
    if (!this.isKasiaCipherLoaded()) throw new Error("Load Kasia Cipher WASM before real sync.");
    const peerAddress = details?.contact?.address;
    const aliases = await this.deriveConversationAliases(peerAddress);
    // XP-003 (iOS hybrid mode): the deterministic myAlias always, plus any legacy/random alias
    // the peer announced in a handshake (contact.legacyIncomingAliases) - deduped by txid.
    const legacyAliases = Array.isArray(details?.legacyAliases) ? details.legacyAliases : (details?.contact?.legacyIncomingAliases || []);
    return syncConversationFromIndexerWithLegacyAliases({
      ...details,
      legacyAliases,
      alias: aliases.myAlias,
      deterministicAliases: aliases,
      walletAddress: this.address,
      privateKeyHex: this.privateKeyHex,
      decryptMessage: async (encryptedHex, _privateKeyHex, options) => this.decryptKasiaMessage(encryptedHex, options),
    });
  }

  qrPayload() {
    this.requireWallet();
    return makeQrPayload(this.address);
  }

  async drawQr(canvas, colorOptions) {
    return drawKaspaQr(canvas, this.qrPayload(), colorOptions);
  }

  version() {
    return this.kaspa?.version ? this.kaspa.version() : "";
  }

  // --- Names: .kachat only (K 518fdc8c NameServicesClient). KNS (.kas), dotk (.k) and Kaspa Names
  // (.kaspa) were removed on 2026-11-23 (owner's call).

  /** Whether the input reads as a .kachat name rather than an address. */
  looksLikeName(input) {
    const raw = String(input || "").trim();
    if (!raw || /^kaspa(test)?:/i.test(raw)) return false;
    return nsLooksLikeName(raw);
  }

  /** A typed name's .kachat answer: [] or [one entry]. Where the registry isn't live it comes back
   *  as state "notLive". */
  async resolveNameEverywhere(input) {
    return nsResolveEverywhere(String(input || "").trim(), {
      // the shared registry, registered by the app (setKachatNameHooks)
      resolveKachat: this.kachatHooks?.resolve || undefined,
    });
  }

  /** The address a typed name points to: { ownerAddress, domain, tld, results }, or null. */
  async resolveName(input) {
    return (await this.lookUpName(input)).resolution;
  }

  /** The .kachat answer and the winner, also when nothing won (a field shows "No username found"):
   *  { results, resolution } where resolution is resolveName's shape or null. */
  async lookUpName(input) {
    const results = await this.resolveNameEverywhere(input);
    const winner = nsPrimary(results);
    const resolution = winner?.address
      ? { ownerAddress: winner.address, domain: winner.name, tld: winner.tld, results }
      : null;
    return { results, resolution };
  }

  /** The addresses that hold a .kachat name (K NameServicesClient.ownsAnyName), so discovery finds
   *  an address whose only trace is a name. Empty where the registry isn't live. */
  async addressesOwningAnyName(addresses) {
    const owners = new Set();
    if (!this.kachatHooks?.ownsAny) return owners;
    for (const address of [...new Set((addresses || []).filter(Boolean))]) {
      try { if (await this.kachatHooks.ownsAny(address)) owners.add(address); } catch { /* unreadable: not counted */ }
    }
    return owners;
  }

  /** The .kachat names each address holds (active or in grace) where the registry is live; an
   *  empty Map elsewhere (K NameServicesClient.kachatNames(of:)). Map of address ->
   *  [{ name, display, tld: "kachat" }]; only addresses holding one. Failures count as none. */
  async kachatNamesFor(addresses) {
    const result = new Map();
    if (!this.kachatHooks?.held) return result;
    for (const address of [...new Set((addresses || []).filter(Boolean))]) {
      try {
        const held = await this.kachatHooks.held(address);
        if (held?.length) result.set(address, held.map((name) => ({ name, display: name, tld: "kachat" })));
      } catch { /* unreadable: not counted */ }
    }
    return result;
  }

  /** The .kachat registry hooks the app registers: { resolve(canonical) -> address|null,
   *  ownsAny(address) -> bool, held(address) -> [name] }. The engine never builds the registry itself. */
  setKachatNameHooks(hooks) { this.kachatHooks = hooks || null; }

  /** Whether one address holds a .kachat name. */
  async ownsAnyName(address) {
    return (await this.addressesOwningAnyName([address])).has(address);
  }

  // The 66-hex compressed KaPost pubkey for a Kaspa address, or null. Kaspa "PubKey" (schnorr,
  // version 0) addresses carry the 32-byte x-only pubkey in their payload; the whole KaChat/Kasia
  // stack is address-derived and uses the BIP-340 even-Y convention, so we prepend "02". Used to
  // fill a post's mentioned_pubkeys for @mentions (see engine/kaposts.js submitKaPost).
  // Address -> KaPosts pubkey. WASM's Address.payload is the bech32 TEXT of the address body,
  // NOT hex — the old regex-on-payload approach therefore returned null for every normal
  // (schnorr) address, which left mention-opened profiles without a pubkey: posts, followers
  // and following all silently empty. Decode the bech32 payload to bytes ourselves instead
  // (charset + 5→8-bit regroup, checksum chars dropped; verified against a WASM roundtrip).
  // Schnorr addresses carry only the x coordinate, so parity is unknowable — "02"+x follows
  // the same convention as iOS's pubkey(from:), and the indexer matches pubkeys x-only.
  kapostPubkeyForAddress(address) {
    const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    try {
      const body = String(address || "").trim().toLowerCase().replace(/^kaspa(test)?:/, "");
      if (body.length <= 8) return null;
      const values = [];
      for (const ch of body) {
        const v = CHARSET.indexOf(ch);
        if (v < 0) return null;
        values.push(v);
      }
      let acc = 0, bits = 0;
      const bytes = [];
      for (const v of values.slice(0, -8)) { // last 8 chars are the checksum
        acc = (acc << 5) | v;
        bits += 5;
        if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 0xff); }
      }
      if (bytes.length < 2) return null;
      const version = bytes[0];
      const hex = bytes.slice(1).map((b) => b.toString(16).padStart(2, "0")).join("");
      if (version === 0x00 && hex.length === 64) return `02${hex}`; // schnorr x-only
      if (version === 0x01 && /^0[23][0-9a-f]{64}$/.test(hex)) return hex; // ECDSA, already compressed
      return null;
    } catch {
      return null;
    }
  }

  /** Finishes what an unfinished KNS commit still owes, returning its coins (K 518fdc8c
   *  KNSRevealRecovery, audit 2026-11-24 #4): reveals owed by a registration or profile edit, and
   *  domain transfers whose commit went out. Starts nothing new. A transfer signed by a spending
   *  address needs the account's seed (`mnemonic`); without it that one waits for a later call. */
  async resumeKnsRevealRecovery({ mnemonic = null, passphrase = "", passphraseForm = "nfkd" } = {}) {
    if (!this.address || !this.privateKey) return 0;
    const reveals = await resumePendingKnsReveals({ engine: this, log: this.log });
    const transfers = await resumePendingKnsTransfers({
      engine: this,
      log: this.log,
      signerFor: (record) => {
        const from = record?.source?.address;
        if (!from) return null;
        if (record.source.kind === "spending" && record.source.index != null) {
          if (!mnemonic) return null;
          const spending = this.deriveSpendingWallet(mnemonic, Number(record.source.index), passphrase, { passphraseForm });
          return spending?.address === from ? { privateKey: spending.privateKey, address: spending.address } : null;
        }
        return from === this.address ? { privateKey: this.privateKey, address: this.address } : null;
      },
    });
    return reveals + transfers;
  }
}

export { normalizeSourceFamily, sourceFamilyPathDescription, WALLET_SOURCE_FAMILIES, PASSPHRASE_FORMS, normalizePassphraseForm, passphraseIsNfkd, seedPassphrase, passphraseFormForRecord } from "./wallet.js";
export * from "./conversations.js";
export * from "./sync.js";
export * from "./kasia-protocol.js";

export * from "./kasia-cipher.js";
export * from "./kaposts.js";
