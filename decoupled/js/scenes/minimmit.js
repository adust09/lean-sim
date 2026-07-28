/*
 * minimmit.js — Minimmit finality-layer candidate (arXiv:2508.10862;
 * Dankrad Feist, "Minimmit: a BFT protocol optimized for latency", 2025).
 *
 * Visualizes the 2-round finality trick: with n >= 5f+1 (>80% honest), a
 * SINGLE vote type is checked against TWO thresholds instead of running two
 * sequential rounds. M-notarization (2f+1 votes, ~40%) advances the view
 * immediately ("safe to build on"); L-notarization (n-f = 4f+1 votes, ~80%)
 * finalizes the block and keeps filling CONCURRENTLY while the next view is
 * already running. No slow path is needed. Nullify(v) fires either on a
 * per-node 2*Delta silent-leader timeout or on a 2f+1 proof-of-no-progress
 * (conflicting-vote) certificate, skipping the view. Referenced as the
 * "Live-Minimmit" finality-layer candidate in the Lean Consensus decoupled
 * roadmap (see DESIGN_NOTES.md digest bundled with this repo's planning
 * notes).
 */
"use strict";

(function registerMinimmit() {
  const { util, draw, colors, ease } = P2P;

  const NODE_RADIUS = 15;
  const RING_TOP_MARGIN = 74;
  const TIMELINE_HEIGHT = 92;
  const GHOST_HEIGHT = 32;
  const TIMELINE_BOTTOM_MARGIN = 16;
  const TIMELINE_LEFT = 60;
  const PIXELS_PER_MS = 0.55;
  const MIN_SEGMENT_WIDTH = 66;
  const MAX_SEGMENT_WIDTH = 220;
  const MAX_KEPT_VIEWS = 14;
  const SIMPLEX_VIEW_MS = 194;
  const SIMPLEX_FINALITY_MS = 299;

  const C_M = "#d97706";
  const C_L = "#059669";
  const C_NULLIFY = "#94a3b8";
  const C_BYZANTINE = "#dc2626";
  const C_LEADER = "#ca8a04";
  const C_PROPOSAL = "#2563eb";
  const C_GHOST = "#9333ea";
  const C_BAR_TRACK = "#e4e8ee";

  function fToN(f) {
    return 5 * f + 1;
  }

  function computeTiming(honestCount, mThresh, lThresh, deltaMs, capDeltaMs, mode) {
    const baseDelay = 2 * deltaMs;
    if (mode === "silenced") {
      return { mAtMs: Infinity, lAtMs: Infinity, nullifyAtMs: baseDelay + 2 * capDeltaMs };
    }
    if (mode === "equivocating") {
      return { mAtMs: Infinity, lAtMs: Infinity, nullifyAtMs: baseDelay + 1.6 * capDeltaMs };
    }
    const mFraction = util.clamp(mThresh / honestCount, 0, 1);
    const lFraction = util.clamp(lThresh / honestCount, 0, 1);
    return {
      mAtMs: baseDelay + mFraction * capDeltaMs,
      lAtMs: baseDelay + lFraction * capDeltaMs,
      nullifyAtMs: Infinity,
    };
  }

  const scene = {
    id: "minimmit",
    title: "Minimmit（5f+1・2ラウンド確定）",
    descriptionHTML: `
      <p><b>2ラウンド確定のトリック:</b> n ≥ 5f+1（80%超が正直）を前提に、
      1種類の投票を2つの閾値と突き合わせるだけで確定まで到達する。
      スロー・パスは存在しない。</p>
      <ul>
        <li><span style="color:#d97706">■</span> <b>M-notarization (2f+1票, ~40%):</b>
            「この上に構築して安全」。到達次第、次のリーダーが<b>即座に</b>ビューを進める。</li>
        <li><span style="color:#059669">■</span> <b>L-notarization (n−f = 4f+1票, ~80%):</b>
            確定 (finalized)。次のビューが走っている間も<b>並行して</b>票を集め続ける。</li>
      </ul>
      <p><b>Nullify(v) の2条件:</b> ① 各ノードのローカルタイマーが 2Δ で発火（沈黙リーダー）、
      ② 2f+1 個の矛盾する投票の証明（proof-of-no-progress）。
      いずれかで 2f+1 件集まると nullification が成立し、そのビューは
      <span style="color:#94a3b8">⊘</span> でスキップされる。</p>
      <p><b>なぜちょうど80%か:</b> 悪意ある f はどちらの陣営にも二重投票できるが、
      それでも敵対ブロックは 4f+1（80%）には届かない。安全性 X1 は
      「L-notar 済みブロックへの overlap は常に正直ノードを1つ含む」ことに拠る。
      80% を下回ると deadlock（誰も確定できない）の可能性が生まれる。</p>
      <p>Lean Consensus のファイナリティ層候補として、活動的正直ノードが2f+1以上
      オンラインな限り継続する <b>Live-Minimmit</b> が検討されている。</p>
      <p><b>色凡例:</b><br>
      <span style="color:#ca8a04">♛</span> ラウンドロビン・リーダー &nbsp;
      <span style="color:#dc2626">●</span> Byzantine ノード &nbsp;
      <span style="color:#2563eb">●</span> 提案パーティクル &nbsp;
      <span style="color:#d97706">■</span> M バー/バッジ &nbsp;
      <span style="color:#059669">■</span> L バー/バッジ &nbsp;
      <span style="color:#94a3b8">■</span> Nullify/⊘ &nbsp;
      <span style="color:#9333ea">┅</span> Simplex 比較 (ゴースト)</p>`,

    width: 0, height: 0, rng: null,
    f: 2, n: fToN(2), byzantineCount: 0,
    deltaMs: 30, capDeltaMs: 100, speedMultiplier: 1, paused: false, showGhostSimplex: false,
    simClockMs: 0, views: [], leadingViewId: 0, pendingScenario: null, particles: [],
    tally: { totalViewLatencyMs: 0, viewLatencyCount: 0, totalFinalityLatencyMs: 0, finalityLatencyCount: 0, nullifiedCount: 0, finalizedHeight: 0 },
    byzantineSliderWrapper: null,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x51ffed);
      this.resetSimulation();
    },

    resize(width, height) {
      this.width = width;
      this.height = height;
    },

    thresholdM() { return 2 * this.f + 1; },
    thresholdL() { return this.n - this.f; },

    setF(value) {
      this.f = value;
      this.n = fToN(value);
      this.byzantineCount = Math.min(this.byzantineCount, value);
    },

    resetSimulation() {
      this.setF(this.f);
      this.simClockMs = 0;
      this.views = [];
      this.leadingViewId = 0;
      this.pendingScenario = null;
      this.particles = [];
      this.paused = false;
      this.tally = {
        totalViewLatencyMs: 0, viewLatencyCount: 0,
        totalFinalityLatencyMs: 0, finalityLatencyCount: 0,
        nullifiedCount: 0, finalizedHeight: 0,
      };
      this.spawnView(0);
    },

    spawnView(leaderId) {
      const mode = this.pendingScenario || "normal";
      this.pendingScenario = null;
      const honestCount = Math.max(1, this.n - this.byzantineCount);
      const mThresh = this.thresholdM();
      const lThresh = this.thresholdL();
      const timing = computeTiming(honestCount, mThresh, lThresh, this.deltaMs, this.capDeltaMs, mode);
      const view = {
        id: this.leadingViewId, leaderId, startMs: this.simClockMs,
        honestCount, mThresh, lThresh, timing, mode,
        mReached: false, mTimeMs: null, lReached: false, lTimeMs: null,
        finalized: false, nullified: false, segmentMs: null,
      };
      this.views.push(view);
      this.spawnProposalParticles(view);
      return view;
    },

    frontView() {
      return this.views.length ? this.views[this.views.length - 1] : null;
    },

    nearestFinalizingView() {
      for (const view of this.views) {
        if (view.mReached && !view.lReached && !view.nullified) return view;
      }
      return null;
    },

    update(dtSeconds) {
      if (this.paused) return;
      this.simClockMs += dtSeconds * 1000 * this.speedMultiplier;
      this.updateParticles(dtSeconds);
      this.advanceViews();
      this.trimViews();
    },

    advanceViews() {
      for (const view of this.views) {
        if (view.finalized || view.nullified) continue;
        const elapsed = this.simClockMs - view.startMs;
        if (view.mode !== "normal") {
          if (elapsed >= view.timing.nullifyAtMs) this.handleNullified(view, elapsed);
          continue;
        }
        if (!view.mReached && elapsed >= view.timing.mAtMs) this.handleMReached(view, elapsed);
        if (!view.lReached && elapsed >= view.timing.lAtMs) this.handleLReached(view, elapsed);
      }
    },

    handleMReached(view, elapsed) {
      view.mReached = true;
      view.mTimeMs = elapsed;
      view.segmentMs = elapsed;
      this.tally.totalViewLatencyMs += elapsed;
      this.tally.viewLatencyCount += 1;
      if (view.id === this.leadingViewId) {
        this.leadingViewId += 1;
        this.spawnView(this.leadingViewId % this.n);
      }
    },

    handleLReached(view, elapsed) {
      view.lReached = true;
      view.finalized = true;
      view.lTimeMs = elapsed;
      this.tally.totalFinalityLatencyMs += elapsed;
      this.tally.finalityLatencyCount += 1;
      this.tally.finalizedHeight += 1;
    },

    handleNullified(view, elapsed) {
      view.nullified = true;
      view.segmentMs = elapsed;
      this.tally.nullifiedCount += 1;
      this.spawnNullifyParticles(view);
      if (view.id === this.leadingViewId) {
        this.leadingViewId += 1;
        this.spawnView(this.leadingViewId % this.n);
      }
    },

    trimViews() {
      while (this.views.length > MAX_KEPT_VIEWS && (this.views[0].finalized || this.views[0].nullified)) {
        this.views.shift();
      }
    },

    currentVoteCount(view) {
      if (!view || view.mode !== "normal") return 0;
      const elapsed = Math.max(0, this.simClockMs - view.startMs);
      const baseDelay = 2 * this.deltaMs;
      const windowFraction = util.clamp((elapsed - baseDelay) / this.capDeltaMs, 0, 1);
      return Math.round(windowFraction * view.honestCount);
    },

    nullifyFraction(view) {
      if (!view || view.mode === "normal") return 0;
      const elapsed = Math.max(0, this.simClockMs - view.startMs);
      return util.clamp(elapsed / view.timing.nullifyAtMs, 0, 1);
    },

    ringCenter() {
      const ghostArea = this.showGhostSimplex ? GHOST_HEIGHT : 0;
      const areaHeight = this.height - TIMELINE_HEIGHT - ghostArea - TIMELINE_BOTTOM_MARGIN - RING_TOP_MARGIN;
      const cx = Math.min(this.width * 0.28, 240);
      const cy = RING_TOP_MARGIN + Math.max(80, areaHeight) / 2;
      // Cap the radius by cx so the ring can never clip past the left canvas edge.
      const radius = Math.max(64, Math.min(areaHeight / 2 - 12, cx - 24));
      return { cx, cy, radius };
    },

    nodePosition(index) {
      const ring = this.ringCenter();
      const angle = (index / this.n) * Math.PI * 2 - Math.PI / 2;
      return { x: ring.cx + ring.radius * Math.cos(angle), y: ring.cy + ring.radius * Math.sin(angle) };
    },

    honestNodeIds() {
      const ids = [];
      for (let i = this.byzantineCount; i < this.n; i++) ids.push(i);
      return ids;
    },

    spawnProposalParticles(view) {
      const leaderPos = this.nodePosition(view.leaderId);
      for (const nodeId of this.honestNodeIds()) {
        if (nodeId === view.leaderId) continue;
        const pos = this.nodePosition(nodeId);
        this.particles.push({
          x0: leaderPos.x, y0: leaderPos.y, x1: pos.x, y1: pos.y,
          t: 0, duration: 0.3 + this.rng() * 0.2, color: C_PROPOSAL, radius: 3.5,
        });
      }
    },

    spawnNullifyParticles(view) {
      const leaderPos = this.nodePosition(view.leaderId);
      const honest = this.honestNodeIds();
      const burstCount = Math.min(honest.length, this.thresholdM());
      for (let i = 0; i < burstCount; i++) {
        const nodeId = honest[i];
        const pos = this.nodePosition(nodeId);
        this.particles.push({
          x0: pos.x, y0: pos.y, x1: leaderPos.x, y1: leaderPos.y,
          t: 0, duration: 0.35 + this.rng() * 0.2, color: C_NULLIFY, radius: 3.5,
        });
      }
    },

    updateParticles(dtSeconds) {
      const survivors = [];
      for (const particle of this.particles) {
        particle.t += dtSeconds / particle.duration;
        if (particle.t < 1) survivors.push(particle);
      }
      this.particles = survivors;
    },

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderRing(ctx);
      this.renderParticles(ctx);
      this.renderQuorumBars(ctx);
      if (this.showGhostSimplex) this.renderGhostSimplex(ctx);
      this.renderTimeline(ctx);
    },

    renderRing(ctx) {
      const front = this.frontView();
      const votedCount = this.currentVoteCount(front);
      const honest = this.honestNodeIds();
      for (let index = 0; index < this.n; index++) {
        const pos = this.nodePosition(index);
        const isByzantine = index < this.byzantineCount;
        const isLeader = front && index === front.leaderId;
        const votedRank = honest.indexOf(index);
        const hasVoted = votedRank >= 0 && votedRank < votedCount;
        const fill = isByzantine ? C_BYZANTINE : hasVoted ? colors.nodeHasMessage : colors.node;
        draw.disc(ctx, pos.x, pos.y, NODE_RADIUS, fill, colors.nodeStroke, 1.5);
        draw.label(ctx, String(index), pos.x, pos.y, "#ffffff", "bold 10px ui-monospace,monospace");
        if (isLeader) draw.label(ctx, "♛", pos.x, pos.y - NODE_RADIUS - 12, C_LEADER, "14px sans-serif");
      }
      const ring = this.ringCenter();
      draw.label(ctx, `n=${this.n}  f=${this.f}  Byzantine=${this.byzantineCount}`,
        ring.cx, RING_TOP_MARGIN - 34, colors.textDim, "11px ui-monospace,monospace");
      draw.label(ctx, `view v=${this.leadingViewId}  leader=${front ? front.leaderId : "—"}`,
        ring.cx, RING_TOP_MARGIN - 16, colors.text, "bold 12px ui-monospace,monospace");
    },

    renderParticles(ctx) {
      for (const particle of this.particles) {
        const eased = ease.outCubic(particle.t);
        const x = util.lerp(particle.x0, particle.x1, eased);
        const y = util.lerp(particle.y0, particle.y1, eased);
        draw.disc(ctx, x, y, particle.radius, particle.color, null);
      }
    },

    renderQuorumBars(ctx) {
      const ring = this.ringCenter();
      const barX = ring.cx + ring.radius + 64;
      const barWidth = Math.max(110, this.width - barX - 24);
      const barY1 = RING_TOP_MARGIN + 6;
      const barY2 = barY1 + 58;
      const front = this.frontView();
      if (front && front.mode !== "normal") {
        this.renderNullifyBar(ctx, front, barX, barY1, barWidth);
      } else if (front) {
        this.renderQuorumBar(ctx, front, barX, barY1, barWidth, "M", this.thresholdM(), C_M, front.mReached);
      }
      const finalizing = this.nearestFinalizingView();
      if (finalizing) {
        this.renderQuorumBar(ctx, finalizing, barX, barY2, barWidth, "L", this.thresholdL(), C_L, finalizing.lReached);
      }
    },

    renderQuorumBar(ctx, view, x, y, width, tag, threshold, color, reached) {
      const barHeight = 22;
      ctx.fillStyle = C_BAR_TRACK;
      ctx.fillRect(x, y, width, barHeight);
      const voteCount = this.currentVoteCount(view);
      const fillWidth = width * util.clamp(voteCount / this.n, 0, 1);
      ctx.fillStyle = reached ? color : color + "99";
      ctx.fillRect(x, y, fillWidth, barHeight);
      const tickX = x + width * util.clamp(threshold / this.n, 0, 1);
      draw.line(ctx, tickX, y - 3, tickX, y + barHeight + 3, colors.text, 1.5, false);
      const label = reached ? `${tag}-notar 到達 (${threshold}/${this.n})` : `${tag}: ${voteCount}/${threshold} 票`;
      draw.label(ctx, label, x, y - 10, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    renderNullifyBar(ctx, view, x, y, width) {
      const barHeight = 22;
      ctx.fillStyle = C_BAR_TRACK;
      ctx.fillRect(x, y, width, barHeight);
      const fraction = this.nullifyFraction(view);
      ctx.fillStyle = C_NULLIFY;
      ctx.fillRect(x, y, width * fraction, barHeight);
      const reasonLabel = view.mode === "silenced" ? "沈黙リーダー: 2Δタイムアウト待ち" : "二重提案検出: 進行不能証明を収集中";
      draw.label(ctx, reasonLabel, x, y - 10, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    displayedViews() {
      return this.views.slice(-7);
    },

    segmentWidth(view) {
      const ms = view.segmentMs != null ? view.segmentMs : this.simClockMs - view.startMs;
      return util.clamp(ms * PIXELS_PER_MS, MIN_SEGMENT_WIDTH, MAX_SEGMENT_WIDTH);
    },

    renderTimeline(ctx) {
      const timelineY = this.height - TIMELINE_HEIGHT - TIMELINE_BOTTOM_MARGIN;
      const avgM = this.tally.viewLatencyCount ? Math.round(this.tally.totalViewLatencyMs / this.tally.viewLatencyCount) : 0;
      const avgL = this.tally.finalityLatencyCount ? Math.round(this.tally.totalFinalityLatencyMs / this.tally.finalityLatencyCount) : 0;
      draw.label(ctx, `M/Lレース  —  M: 約${avgM || 146}ms相当 / L: 約${avgL || 220}ms相当`,
        TIMELINE_LEFT, timelineY - 8, colors.text, "bold 11px ui-monospace,monospace", "left");

      let x = TIMELINE_LEFT;
      const displayed = this.displayedViews();
      const maxX = this.width - 16;
      for (const view of displayed) {
        const width = this.segmentWidth(view);
        this.renderTimelineSegment(ctx, view, x, timelineY, width, maxX);
        x += width;
      }
    },

    renderTimelineSegment(ctx, view, x, y, width, maxX) {
      const height = TIMELINE_HEIGHT - 24;
      ctx.strokeStyle = colors.peerEdge;
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, width, height);
      if (view.nullified) {
        ctx.fillStyle = C_NULLIFY + "33";
        ctx.fillRect(x, y, width, height);
        draw.label(ctx, "⊘", x + width / 2, y + height / 2, C_NULLIFY, "bold 16px sans-serif");
      } else {
        draw.label(ctx, `v${view.id}`, x + width / 2, y + 12, colors.textDim, "10px ui-monospace,monospace");
        if (view.mReached) {
          draw.label(ctx, "M", x + width - 9, y + height - 10, C_M, "bold 11px ui-monospace,monospace");
        }
      }
      if (view.lReached) {
        const lx = x + view.lTimeMs * PIXELS_PER_MS;
        if (lx <= maxX) {
          draw.line(ctx, lx, y - 4, lx, y + height + 4, C_L, 2, false);
          draw.label(ctx, "L", lx, y - 10, C_L, "bold 10px ui-monospace,monospace");
        }
      }
    },

    renderGhostSimplex(ctx) {
      const ghostY = this.height - TIMELINE_HEIGHT - TIMELINE_BOTTOM_MARGIN - GHOST_HEIGHT + 4;
      const height = GHOST_HEIGHT - 12;
      const viewWidth = util.clamp(SIMPLEX_VIEW_MS * PIXELS_PER_MS, MIN_SEGMENT_WIDTH, MAX_SEGMENT_WIDTH);
      const maxX = this.width - 16;
      draw.label(ctx, `Simplex比較 (3f+1, 3ラウンド) — view ${SIMPLEX_VIEW_MS}ms / finality ${SIMPLEX_FINALITY_MS}ms相当`,
        TIMELINE_LEFT, ghostY - 6, C_GHOST, "10px ui-monospace,monospace", "left");
      let x = TIMELINE_LEFT;
      while (x < maxX) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = C_GHOST + "aa";
        ctx.strokeRect(x, ghostY, viewWidth, height);
        ctx.restore();
        const lx = x + SIMPLEX_FINALITY_MS * PIXELS_PER_MS;
        if (lx <= maxX) draw.line(ctx, lx, ghostY - 2, lx, ghostY + height + 2, C_GHOST, 1.5, true);
        x += viewWidth;
      }
    },

    silenceLeader() {
      this.pendingScenario = "silenced";
    },

    equivocateLeader() {
      this.pendingScenario = "equivocating";
    },

    getStats() {
      const front = this.frontView();
      const finalizing = this.nearestFinalizingView();
      const avgM = this.tally.viewLatencyCount ? Math.round(this.tally.totalViewLatencyMs / this.tally.viewLatencyCount) : 0;
      const avgL = this.tally.finalityLatencyCount ? Math.round(this.tally.totalFinalityLatencyMs / this.tally.finalityLatencyCount) : 0;
      return [
        { label: "ビュー v / リーダー", value: `v${this.leadingViewId} / node ${front ? front.leaderId : "—"}` },
        { label: "n / f / 閾値", value: `n=${this.n} f=${this.f} (2f+1=${this.thresholdM()}, 4f+1=${this.thresholdL()})` },
        { label: "M進捗（現行ビュー）", value: front && front.mode === "normal" ? `${this.currentVoteCount(front)}/${this.thresholdM()}` : "—（nullify系）" },
        { label: "L進捗（直近確定待ち）", value: finalizing ? `${this.currentVoteCount(finalizing)}/${this.thresholdL()} (v${finalizing.id})` : "なし" },
        { label: "確定高さ", value: this.tally.finalizedHeight },
        { label: "nullify回数", value: this.tally.nullifiedCount },
        { label: "平均view遅延 / 平均finality遅延", value: `${avgM || "—"}ms / ${avgL || "—"}ms` },
        { label: "vs Simplex (194/299ms)", value: `${avgM || 146}/${avgL || 220}ms` },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;

      const paramGroup = ui.group("パラメータ");
      paramGroup.appendChild(ui.slider("f (Byzantine許容数)", 1, 4, 1, this.f, (v) => {
        this.setF(v);
        if (this.byzantineSliderWrapper) this.byzantineSliderWrapper.setMax(v);
      }));
      const byzantineSlider = ui.slider("Byzantine数 (0..f)", 0, this.f, 1, this.byzantineCount, (v) => {
        this.byzantineCount = Math.min(v, this.f);
      });
      this.byzantineSliderWrapper = byzantineSlider;
      paramGroup.appendChild(byzantineSlider);
      container.appendChild(paramGroup);

      const timingGroup = ui.group("タイミング");
      timingGroup.appendChild(ui.slider("δ (片道メッセージ遅延, ms)", 10, 80, 5, this.deltaMs, (v) => { this.deltaMs = v; }));
      timingGroup.appendChild(ui.slider("Δ (投票収集ウィンドウ, ms)", 40, 240, 10, this.capDeltaMs, (v) => { this.capDeltaMs = v; }));
      timingGroup.appendChild(ui.slider("速度倍率", 0.25, 3, 0.25, this.speedMultiplier, (v) => { this.speedMultiplier = v; }));
      container.appendChild(timingGroup);

      const scenarioGroup = ui.group("シナリオ");
      scenarioGroup.appendChild(ui.button("リーダーを沈黙させる", () => this.silenceLeader()));
      scenarioGroup.appendChild(ui.button("リーダーが二重提案", () => this.equivocateLeader()));
      container.appendChild(scenarioGroup);

      const displayGroup = ui.group("表示 / 再生");
      displayGroup.appendChild(ui.toggle("一時停止", this.paused, (checked) => { this.paused = checked; }));
      displayGroup.appendChild(ui.toggle("Simplexと比較", this.showGhostSimplex, (checked) => { this.showGhostSimplex = checked; }));
      container.appendChild(displayGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetSimulation(), "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.minimmit = scene;
})();
