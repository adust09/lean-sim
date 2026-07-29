/*
 * simplex.js — Simplex Consensus (eprint 2023/463): BFT finality-layer candidate.
 *
 * n = 3f+1 nodes on a circle. Each iteration h has a deterministic leader
 * L_h = hash(h) mod n. Leader multicasts a proposal; nodes multicast votes;
 * 2n/3 votes -> notarization -> nodes enter h+1 and (if their timer hadn't
 * fired) multicast finalize messages; 2n/3 finalize messages -> finalization.
 * Each node also runs a per-iteration timer of 3*Delta: if it fires before
 * notarization is observed, the node votes for the dummy block (bot_h)
 * instead. 2n/3 dummy votes -> dummy notarized -> the iteration is skipped
 * and a bot placeholder is appended to the chain. This dummy path *is* the
 * view-change mechanism: no separate view-change subprotocol is required.
 * A silent or equivocating (Byzantine) leader is handled the same way.
 * Optimistic path: notarized at ~2*delta, finalized at ~3*delta.
 */
"use strict";

(function registerSimplex() {
  const { util, draw, colors, ease } = P2P;
  const { protocol } = P2P.decoupledModel;

  const RING_TOP_MARGIN = 46;
  const NODE_RADIUS = 15;
  const CHAIN_STRIP_HEIGHT = 64;
  const QUORUM_BAR_HEIGHT = 14;
  const QUORUM_BAR_ROW_GAP = 38;
  const MAX_VOTE_PARTICLES = 60;
  const MAX_CHAIN_ENTRIES = 64;
  const NODE_COUNT_STEPS = [4, 7, 10, 13, 16];

  const C_HONEST = protocol.palette.honest;
  const C_BYZANTINE = protocol.palette.byzantine;
  const C_LEADER_RING = protocol.palette.leader;
  const C_PROPOSE = protocol.palette.propose;
  const C_VOTE = protocol.palette.vote;
  const C_DUMMY = protocol.palette.expired;
  const C_FINALIZED = protocol.palette.finalized;
  const C_TIMER_ARC = "#f97316";
  const C_QUORUM_VOTE = protocol.palette.vote;
  const C_QUORUM_FINALIZE = protocol.palette.finalized;

  /** Deterministic hash-like leader selection: h -> pseudo-random index mod n. */
  function leaderForIteration(h, n) {
    let x = (h * 2654435761 + 0x9e3779b9) >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x85ebca6b) >>> 0;
    // The XOR yields a signed 32-bit value in JS; force unsigned before the mod.
    x = (x ^ (x >>> 13)) >>> 0;
    return x % n;
  }

  const scene = {
    id: "simplex",
    title: "Simplex（ファイナリティ層候補・3f+1）",
    sectionRef: "simplex (eprint 2023/463)",
    descriptionHTML: `
      <p><b>Simplex:</b> 部分同期モデルの BFT ファイナリティ層候補。n = 3f+1 ノード、
      f &lt; n/3 のビザンチンノードに耐性。イテレーション h のリーダー L_h は
      ハッシュ的擬似ランダム関数で決定される。</p>
      <ul>
        <li><span style="color:#2563eb">■</span> <b>Propose:</b> リーダーが提案ブロックをマルチキャスト。</li>
        <li><span style="color:#7c3aed">■</span> <b>Vote:</b> 各ノードが最初の有効提案に投票し、2n/3 票で
          <span style="color:#0891b2">notarization（正当化）</span>達成。</li>
        <li><span style="color:#059669">■</span> <b>Finalize:</b> h+1 に入った時点でタイマーが未発火なら
          finalize を送信。2n/3 の finalize で<span style="color:#059669">確定（finalized）</span>。</li>
        <li><span style="color:#94a3b8">■</span> <b>Timeout (⊥):</b> 各ノードは 3Δ のタイマーを持つ。
          notarization を見る前に発火したら空ブロック ⊥ に投票。2n/3 の ⊥ 票で
          「ダミーブロック notarized」となりそのイテレーションはスキップされる。</li>
      </ul>
      <p><b>安全性の核:</b> 正直なノードは同じ h で finalize と ⊥ 投票の両方を送らない
      （排他）。これにより notarization と ⊥ notarization は絶対に共存しない。</p>
      <p><b>ビューチェンジ不要:</b> 不良（沈黙・二枚舌）リーダーはタイムアウトにより
      自動的にスキップされる。ダミーブロックがビューチェンジ役を兼ねるため、
      別プロトコルは不要。</p>
      <p><b>タイミング:</b> 楽観時は約 3δ でファイナライズ、ブロック時間は 2δ。
      不良リーダーのイテレーションは 3Δ+δ でスキップされる。</p>
      <p>Ethereum のファイナリティ層候補の一つ。Lean Consensus 計画では
      liveness を優先した Live-Simplex 系の変種が検討されている。</p>
      <p><b>比較:</b> Minimmit と同じ n=16 リングで比較できる。こちらは古典的な
      3f+1 (耐性1/3、n=16でf≤5) で3ラウンド確定。Minimmit は耐性を 1/5 (f≤3) に
      下げる代わりに2ラウンド確定。チェーン系 (Goldfish/RLMD) と違い、参加が 2/3
      を切ると停止する。</p>
      <p><b>操作:</b>「リーダーを沈黙させる」を押すと現イテレーションのリーダーが
      提案を送らず、全ノードのタイマーが発火して ⊥ 経路に入る様子が見られる。</p>`,

    width: 0, height: 0, rng: null,

    nodeCount: protocol.N_BFT, byzantineCount: 1, byzantineIds: [],
    delta: protocol.DELTA_NET, bigDelta: protocol.DELTA_BOUND,

    iteration: 0, phase: "propose", phaseElapsed: 0,
    leaderId: 0, leaderSilenced: false,
    votes: [], finalizeVotes: [], dummyVotes: [],
    nodeTimerElapsed: [], nodeFired: [], nodeSawNotarization: [],
    notarized: false, dummyNotarized: false,
    particles: [],
    chain: [],
    skippedCount: 0,
    latencySum: 0, latencyCount: 0, lastFinalizedHeight: null,
    iterationStartTime: 0, simTime: 0,
    paused: false, speed: 1,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x51a91e);
      this.resetSimulation();
    },

    resize(width, height) { this.width = width; this.height = height; },

    resetSimulation() {
      this.chain = [];
      this.skippedCount = 0;
      this.latencySum = 0;
      this.latencyCount = 0;
      this.lastFinalizedHeight = null;
      this.simTime = 0;
      this.particles = [];
      this.iteration = 0;
      this.pickByzantineNodes();
      this.enterIteration(0);
    },

    pickByzantineNodes() {
      const ids = [];
      for (let i = 0; i < this.nodeCount; i++) ids.push(i);
      util.shuffleInPlace(this.rng, ids);
      this.byzantineIds = ids.slice(0, Math.min(this.byzantineCount, this.nodeCount));
    },

    isByzantine(nodeId) { return this.byzantineIds.includes(nodeId); },

    quorumThreshold() { return Math.ceil((2 * this.nodeCount) / 3); },

    enterIteration(h) {
      this.iteration = h;
      this.phase = "propose";
      this.phaseElapsed = 0;
      this.leaderId = leaderForIteration(h, this.nodeCount);
      this.leaderSilenced = false;
      this.votes = [];
      this.finalizeVotes = [];
      this.dummyVotes = [];
      this.notarized = false;
      this.dummyNotarized = false;
      this.iterationStartTime = this.simTime;
      this.nodeTimerElapsed = new Array(this.nodeCount).fill(0);
      this.nodeFired = new Array(this.nodeCount).fill(false);
      this.nodeSawNotarization = new Array(this.nodeCount).fill(false);
      this.particles = [];
    },

    silenceLeader() { this.leaderSilenced = true; },

    leaderIsSlow() {
      return this.leaderSilenced || this.isByzantine(this.leaderId);
    },

    update(dt) {
      if (this.paused) return;
      const scaledDt = dt * this.speed;
      this.simTime += scaledDt;
      this.phaseElapsed += scaledDt;
      this.advanceTimers(scaledDt);
      this.advancePhase();
      this.advanceParticles(scaledDt);
    },

    advanceTimers(dt) {
      const timeoutBound = 3 * this.bigDelta;
      for (let i = 0; i < this.nodeCount; i++) {
        if (this.nodeFired[i] || this.notarized || this.dummyNotarized) continue;
        this.nodeTimerElapsed[i] += dt;
        if (this.nodeTimerElapsed[i] >= timeoutBound) {
          this.nodeFired[i] = true;
          this.castDummyVote(i);
        }
      }
    },

    advancePhase() {
      if (this.phase === "propose") return this.tryPropose();
      if (this.phase === "voting") return this.tryVoting();
      if (this.phase === "notarized") return this.tryFinalizePhase();
      if (this.phase === "finalized" || this.phase === "skipped") return this.tryAdvanceIteration();
    },

    tryPropose() {
      if (this.phaseElapsed < this.delta) return;
      this.phase = "voting";
      this.phaseElapsed = 0;
      if (this.leaderIsSlow()) return;
      this.spawnProposeParticles();
      this.castHonestVotes();
    },

    spawnProposeParticles() {
      const leaderPos = this.nodePosition(this.leaderId);
      for (let i = 0; i < this.nodeCount; i++) {
        if (i === this.leaderId) continue;
        const targetPos = this.nodePosition(i);
        this.addParticle(leaderPos, targetPos, C_PROPOSE, 0.5 + this.rng() * 0.2);
      }
    },

    castHonestVotes() {
      for (let i = 0; i < this.nodeCount; i++) {
        if (this.isByzantine(i)) continue;
        this.votes.push(i);
      }
      this.sampleVoteParticles(this.votes.length);
    },

    castDummyVote(nodeId) {
      if (this.dummyVotes.includes(nodeId)) return;
      this.dummyVotes.push(nodeId);
      const pos = this.nodePosition(nodeId);
      for (let target = 0; target < Math.min(this.nodeCount, 5); target++) {
        if (target === nodeId) continue;
        this.addParticle(pos, this.nodePosition(target), C_DUMMY, 0.4 + this.rng() * 0.2);
      }
    },

    sampleVoteParticles(voteCount) {
      const sampleSize = Math.min(voteCount * 3, MAX_VOTE_PARTICLES);
      for (let s = 0; s < sampleSize; s++) {
        const from = util.randomInt(this.rng, 0, this.nodeCount);
        const to = util.randomInt(this.rng, 0, this.nodeCount);
        if (from === to) continue;
        this.addParticle(this.nodePosition(from), this.nodePosition(to), C_VOTE, 0.4 + this.rng() * 0.3);
      }
    },

    tryVoting() {
      // Votes take one message leg (delta) to propagate before a quorum can form.
      if (this.phaseElapsed < this.delta) return;
      const threshold = this.quorumThreshold();
      if (this.votes.length >= threshold && !this.notarized) {
        this.notarized = true;
        this.phase = "notarized";
        this.phaseElapsed = 0;
        for (let i = 0; i < this.nodeCount; i++) this.nodeSawNotarization[i] = true;
        this.spawnFinalizeParticles();
        return;
      }
      if (this.dummyVotes.length >= threshold && !this.dummyNotarized) {
        this.dummyNotarized = true;
        this.finishAsDummy();
      }
    },

    spawnFinalizeParticles() {
      for (let i = 0; i < this.nodeCount; i++) {
        if (this.nodeFired[i] || this.isByzantine(i)) continue;
        this.finalizeVotes.push(i);
      }
      this.sampleVoteParticles(this.finalizeVotes.length);
    },

    tryFinalizePhase() {
      // Finalize messages also take one leg — the happy path lands at 3 delta total.
      if (this.phaseElapsed < this.delta) return;
      const threshold = this.quorumThreshold();
      if (this.finalizeVotes.length >= threshold) {
        this.finalizeIteration();
      } else if (this.phaseElapsed > 2 * this.bigDelta + this.delta) {
        this.phase = "skipped";
        this.phaseElapsed = 0;
      }
    },

    finalizeIteration() {
      this.phase = "finalized";
      this.phaseElapsed = 0;
      this.latencySum += this.simTime - this.iterationStartTime;
      this.latencyCount++;
      this.lastFinalizedHeight = this.iteration;
      this.pushChainEntry({ height: this.iteration, kind: "block", leader: this.leaderId });
    },

    finishAsDummy() {
      this.phase = "skipped";
      this.phaseElapsed = 0;
      this.skippedCount++;
      this.pushChainEntry({ height: this.iteration, kind: "dummy" });
    },

    /** Only the tail of the chain is ever rendered; cap it so long runs stay flat. */
    pushChainEntry(entry) {
      this.chain.push(entry);
      if (this.chain.length > MAX_CHAIN_ENTRIES) this.chain.shift();
    },

    tryAdvanceIteration() {
      if (this.phaseElapsed < this.delta * 0.5) return;
      if (this.phase === "skipped" && this.chain[this.chain.length - 1] &&
          this.chain[this.chain.length - 1].height === this.iteration &&
          this.chain[this.chain.length - 1].kind !== "dummy") {
        this.pushChainEntry({ height: this.iteration, kind: "dummy" });
        this.skippedCount++;
      }
      this.enterIteration(this.iteration + 1);
    },

    addParticle(fromPos, toPos, color, duration) {
      if (this.particles.length >= MAX_VOTE_PARTICLES) return;
      this.particles.push({ fromPos, toPos, color, progress: 0, duration });
    },

    advanceParticles(dt) {
      const survivors = [];
      for (const particle of this.particles) {
        particle.progress += dt / particle.duration;
        if (particle.progress < 1) survivors.push(particle);
      }
      this.particles = survivors;
    },

    // BFT-family layout: node ring on the LEFT, mirroring minimmit.js's arrangement.
    ringGeometry() {
      const cx = Math.min(this.width * 0.28, 240);
      const availableHeight = this.height - CHAIN_STRIP_HEIGHT - RING_TOP_MARGIN;
      const cy = RING_TOP_MARGIN + Math.max(80, availableHeight) / 2;
      // Cap the radius by cx so the ring can never clip past the left canvas edge.
      const radius = Math.max(64, Math.min(availableHeight / 2 - 12, cx - 24));
      return { x: cx, y: cy, radius };
    },

    ringCenter() {
      const { x, y } = this.ringGeometry();
      return { x, y };
    },

    ringRadius() {
      return this.ringGeometry().radius;
    },

    nodePosition(nodeId) {
      const { x, y, radius } = this.ringGeometry();
      const angle = (Math.PI * 2 * nodeId) / this.nodeCount - Math.PI / 2;
      return { x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle) };
    },

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderRingEdges(ctx);
      this.renderParticles(ctx);
      this.renderNodes(ctx);
      this.renderQuorumBars(ctx);
      this.renderChainStrip(ctx);
      this.renderPhaseLabel(ctx);
    },

    renderRingEdges(ctx) {
      const center = this.ringCenter();
      draw.disc(ctx, center.x, center.y, this.ringRadius(), null, colors.grid, 1);
    },

    renderParticles(ctx) {
      for (const particle of this.particles) {
        const eased = ease.outCubic(particle.progress);
        const x = util.lerp(particle.fromPos.x, particle.toPos.x, eased);
        const y = util.lerp(particle.fromPos.y, particle.toPos.y, eased);
        draw.disc(ctx, x, y, 3.5, particle.color, null);
      }
    },

    renderNodes(ctx) {
      for (let i = 0; i < this.nodeCount; i++) {
        this.renderOneNode(ctx, i);
      }
    },

    renderOneNode(ctx, nodeId) {
      const pos = this.nodePosition(nodeId);
      const byzantine = this.isByzantine(nodeId);
      const isLeader = nodeId === this.leaderId;
      if (isLeader) draw.glow(ctx, pos.x, pos.y, NODE_RADIUS * 2.4, C_LEADER_RING);
      draw.disc(ctx, pos.x, pos.y, NODE_RADIUS, byzantine ? C_BYZANTINE : C_HONEST, colors.nodeStroke, 1.5);
      if (isLeader) draw.disc(ctx, pos.x, pos.y, NODE_RADIUS + 5, null, C_LEADER_RING, 2.5);
      draw.label(ctx, String(nodeId), pos.x, pos.y, "#ffffff", "bold 11px ui-monospace,monospace");
      if (isLeader) draw.label(ctx, "★", pos.x, pos.y - NODE_RADIUS - 12, C_LEADER_RING, "bold 13px ui-monospace,monospace");
      this.renderNodeTimerArc(ctx, nodeId, pos);
    },

    renderNodeTimerArc(ctx, nodeId, pos) {
      if (this.nodeFired[nodeId] || this.notarized || this.dummyNotarized) return;
      const timeoutBound = 3 * this.bigDelta;
      const fraction = util.clamp(this.nodeTimerElapsed[nodeId] / timeoutBound, 0, 1);
      if (fraction <= 0) return;
      ctx.save();
      ctx.strokeStyle = C_TIMER_ARC;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, NODE_RADIUS + 8, -Math.PI / 2, -Math.PI / 2 + fraction * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    },

    renderQuorumBars(ctx) {
      const threshold = this.quorumThreshold();
      const ring = this.ringGeometry();
      const barX = ring.x + ring.radius + 64;
      const barWidth = Math.max(110, this.width - barX - 24);
      const row1Y = RING_TOP_MARGIN + 6;
      const row2Y = row1Y + QUORUM_BAR_ROW_GAP;
      const row3Y = row2Y + QUORUM_BAR_ROW_GAP;
      this.renderOneQuorumBar(ctx, barX, row1Y,
        barWidth, "投票 (vote)", this.votes.length, threshold, C_QUORUM_VOTE);
      this.renderOneQuorumBar(ctx, barX, row2Y,
        barWidth, "確定 (finalize)", this.finalizeVotes.length, threshold, C_QUORUM_FINALIZE);
      this.renderOneQuorumBar(ctx, barX, row3Y,
        barWidth, "⊥ ダミー投票", this.dummyVotes.length, threshold, C_DUMMY);
    },

    renderOneQuorumBar(ctx, x, y, width, label, count, threshold, color) {
      draw.label(ctx, `${label}: ${count}/${threshold}`, x, y - 9, colors.textDim, "10px ui-monospace,monospace", "left");
      ctx.fillStyle = colors.grid;
      ctx.fillRect(x, y, width, QUORUM_BAR_HEIGHT);
      const fillWidth = width * util.clamp(count / this.nodeCount, 0, 1);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, fillWidth, QUORUM_BAR_HEIGHT);
      ctx.strokeStyle = colors.textDim;
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, width, QUORUM_BAR_HEIGHT);
      const thresholdX = x + width * (threshold / this.nodeCount);
      draw.line(ctx, thresholdX, y - 2, thresholdX, y + QUORUM_BAR_HEIGHT + 2, colors.text, 1.5, false);
    },

    renderChainStrip(ctx) {
      const stripY = this.height - CHAIN_STRIP_HEIGHT + 8;
      const squareSize = 28;
      const gap = 8;
      const maxSquares = Math.floor((this.width - 40) / (squareSize + gap));
      const visible = this.chain.slice(-maxSquares);
      let x = 20;
      for (const entry of visible) {
        const isDummy = entry.kind === "dummy";
        draw.roundedRect(ctx, x, stripY, squareSize, squareSize, 4);
        ctx.fillStyle = isDummy ? C_DUMMY : C_FINALIZED;
        ctx.fill();
        draw.label(ctx, isDummy ? "⊥" : String(entry.height), x + squareSize / 2, stripY + squareSize / 2,
          "#ffffff", "bold 12px ui-monospace,monospace");
        x += squareSize + gap;
      }
      draw.label(ctx, "確定チェーン →", 20, stripY - 8, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    renderPhaseLabel(ctx) {
      const phaseNames = {
        propose: "提案 (Propose)",
        voting: "投票中 (Voting)",
        notarized: "正当化済み → Finalize 待ち",
        finalized: "確定 (Finalized)",
        skipped: "スキップ / ダミー正当化",
      };
      const text = `イテレーション h=${this.iteration}　フェーズ: ${phaseNames[this.phase] || this.phase}`;
      draw.label(ctx, text, 16, 20, colors.text, "bold 12px ui-monospace,monospace", "left");
    },

    onMouse() {},

    getStats() {
      const threshold = this.quorumThreshold();
      const finalizedHeight = this.lastFinalizedHeight === null ? "—" : this.lastFinalizedHeight;
      const avgLatencySeconds = this.latencyCount ? this.latencySum / this.latencyCount : 0;
      const n = this.nodeCount;
      return [
        protocol.classRow("bft"),
        { label: "規模 / 耐性", value: `n=${n} (3f+1)・耐性 f≤${Math.floor((n - 1) / 3)} (<1/3)` },
        { label: "確定遅延 (実測)", value: protocol.formatLatency(avgLatencySeconds, this.delta) },
        { label: "確定遅延 (理論)", value: `楽観 3δ (${(3 * this.delta).toFixed(1)} 秒) / 不良リーダー時 +3Δ` },
        { label: "イテレーション h", value: this.iteration },
        { label: "リーダー", value: `#${this.leaderId}${this.isByzantine(this.leaderId) ? " (Byzantine)" : ""}` },
        { label: "投票 (quorum)", value: `${this.votes.length}/${threshold}` },
        { label: "確定票 (quorum)", value: `${this.finalizeVotes.length}/${threshold}` },
        { label: "確定済み高さ", value: finalizedHeight },
        { label: "スキップ (⊥) 回数", value: this.skippedCount },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;

      const networkGroup = ui.group("ネットワーク");
      networkGroup.appendChild(
        ui.slider("ノード数 n", 4, 16, 1, this.nodeCount, (v) => {
          this.nodeCount = NODE_COUNT_STEPS.reduce(
            (best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best), protocol.N_BFT);
          this.byzantineCount = Math.min(this.byzantineCount, Math.floor((this.nodeCount - 1) / 3));
          this.resetSimulation();
        }),
      );
      networkGroup.appendChild(
        ui.slider("ビザンチン数 f", 0, Math.floor((this.nodeCount - 1) / 3), 1, this.byzantineCount, (v) => {
          this.byzantineCount = v;
          this.resetSimulation();
        }),
      );
      container.appendChild(networkGroup);

      const timingGroup = ui.group("タイミング");
      timingGroup.appendChild(
        ui.slider("δ (実測遅延・秒)", 0.2, 1.5, 0.1, this.delta, (v) => { this.delta = v; }),
      );
      timingGroup.appendChild(
        ui.slider("Δ (遅延上限・秒)",
          protocol.DELTA_BOUND_MIN, protocol.DELTA_BOUND_MAX, protocol.DELTA_BOUND_STEP,
          this.bigDelta, (v) => {
          this.bigDelta = Math.max(v, this.delta);
        }),
      );
      container.appendChild(timingGroup);

      const scenarioGroup = ui.group("シナリオ");
      scenarioGroup.appendChild(
        ui.button("リーダーを沈黙させる", () => this.silenceLeader(), "primary"),
      );
      container.appendChild(scenarioGroup);

      const playbackGroup = ui.group("再生");
      playbackGroup.appendChild(
        ui.slider("速度", 0.25, 8, 0.25, this.speed, (v) => { this.speed = v; }),
      );
      playbackGroup.appendChild(
        ui.toggle("一時停止", this.paused, (checked) => { this.paused = checked; }),
      );
      container.appendChild(playbackGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetSimulation(), "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.simplex = scene;
})();
