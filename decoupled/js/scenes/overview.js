/*
 * overview.js — the heart of the decoupled-consensus topic: two parallel
 * pipelines instead of one, and the 3-step hybrid fork choice that stitches
 * them back together.
 *
 * Visualizes the architecture proposed in fradamt's "Unblocking faster
 * finality with decoupled consensus" (ethresear.ch/t/24527) and the naming
 * scheme from "Lean Consensus: 2026 Plan": a small sampled committee runs the
 * availability layer (ChFast / Goldfish-GHOST-Eph) and produces blocks fast,
 * while the full validator set runs the finality layer (ChMaj + ChFin, the
 * Asynchrony-Resilient Finality Gadget) in parallel, out of the critical
 * path. Fork choice walks: latest FFG-justified checkpoint -> highest
 * Majorum-stabilized block (majority of unexpired latest-message weight) ->
 * Goldfish GHOST over the previous slot's votes only.
 */
"use strict";

(function registerOverview() {
  const { util, draw, colors, ease } = P2P;

  /* -------------------------- tunable constants -------------------------- */

  const TOTAL_VALIDATORS = 1048576; // 2^20, display value (~1M active validators)
  const COMMITTEE_ACTUAL_SIZE = 512; // TARGET_COMMITTEE_SIZE from the design notes
  const COMMITTEE_DISPLAY_COUNT = 24; // dots drawn for the sampled cluster

  const DECOUPLED_SLOT_INTERVAL = 2; // seconds of sim time per ChFast slot
  const COUPLED_SLOWDOWN = 6; // coupled block production is this much slower
  const COUPLED_SLOT_INTERVAL = DECOUPLED_SLOT_INTERVAL * COUPLED_SLOWDOWN; // 12s, matches today's Gasper slot

  const ROUND_SLOTS = 8; // upper-lane slots per finality round (out of the critical path)
  const FFG_THRESHOLD = 2 / 3; // supermajority needed to justify a round's checkpoint
  const MAJORUM_THRESHOLD = 1 / 2; // plain majority needed to keep the stabilization gadget moving
  const MAJORUM_LAG = 3; // slots behind tip the Majorum-stable point sits, when healthy
  const COUPLED_FINALITY_LAG = 6; // slots the coupled chain's finality trails its tip

  const SLOT_COLUMN_WIDTH = 34;
  const LEFT_MARGIN = 56;
  const RIGHT_MARGIN = 20;
  const DECOUPLED_BLOCK_RADIUS = 9;
  const COUPLED_BLOCK_RADIUS = 13;
  const DOT_SPACING = 10;
  const COMMITTEE_ANIM_DURATION = 0.45;

  const C_FINALIZED = "#36d399";
  const C_JUSTIFIED = "#22d3ee";
  const C_MAJORUM = "#a78bfa";
  const C_AVAILABLE = "#60a5fa";
  const C_BLOCK_DEFAULT = "#4b5b74";
  const C_STALL_AMBER = "#f59e0b";
  const C_HALT = "#dc2626";

  /* -------------------------- pure layout helpers -------------------------- */

  function visibleSlotCount(width) {
    return Math.max(6, Math.floor((width - LEFT_MARGIN - RIGHT_MARGIN) / SLOT_COLUMN_WIDTH));
  }

  const scene = {
    id: "overview",
    title: "分離型アーキテクチャ全体像",
    sectionRef: "decoupled consensus (ethresear.ch/t/24527)",
    descriptionHTML: `
      <p><b>なぜ2層に分離するのか (可用性・ファイナリティのジレンマ):</b>
      CAP定理と同様に、単一のプロトコルは「参加者が揃わなくてもブロックを作り続ける
      (動的可用性)」ことと「一時的な非同期の間も安全に確定する (パーティション安全性)」を
      両立できない。だから <b>可用性レイヤー (ChFast)</b> と
      <b>ファイナリティレイヤー (ChMaj+ChFin)</b> を分離し、並列に走らせる —
      2層構造は選択の余地がある最適化ではなく、構造的に必要とされる。</p>
      <p><b>チェーンは1本:</b> 並列に走るのは「チェーン」ではなく<b>投票パイプライン</b>。
      ブロックを作るのは可用性レイヤーだけで、ファイナリティレイヤーは自分のチェーンを
      持たず、<u>同じチェーンのプレフィックス</u>に段階的に強い保証を刻む
      (常に ChFin ⊆ ChMaj ⊆ ChFast のプレフィックス関係 = ebb-and-flow)。</p>
      <p><b>2つのパイプライン:</b><br>
      上段: ~512人のサンプリング委員会 (VRFで毎スロット再選出) が投票し、約2秒ごとに
      小さなブロックを生成する (Goldfish / GHOST-Eph)。<br>
      下段: 全validator (~100万人) がクリティカルパスの<b>外</b>で並列に投票ラウンドを回し、
      ラウンドが終わるたびに正当化チェックポイントを<b>上段の同じチェーン</b>に刻み、
      1ラウンド遅れで確定する (ラウンド完了時に票がチェックポイントへ流れ込む)。</p>
      <p><b>3段階ハイブリッド・フォーク選択:</b></p>
      <ul>
        <li><span style="color:#36d399">■</span> <b>FFG 正当化:</b> 最新の正当化
        チェックポイントから開始 (2/3 の重みで到達)。</li>
        <li><span style="color:#a78bfa">■</span> <b>Majorum 安定化:</b> 全validatorの
        過半数 (&gt;1/2) がまだ有効な最新票を持つ最も高いブロック。Goldfish単体の脆さ
        (非同期な1スロットで丸ごとreorgされ得る) をこのスタビライゼーション・ガジェットが
        補う。</li>
        <li><span style="color:#60a5fa">■</span> <b>Goldfish 先端:</b> そこから先は
        前スロットの票だけを使うGHOST (記憶を持たない=身軽だが脆い)。</li>
      </ul>
      <p><b>動的可用性:</b> Ethereumはこれまで完全停止したことがない
      (2023年5月のファイナリティ遅延時もinactivity leakでブロック生成自体は継続した)。
      参加率が2/3を下回ると分離モードでは<b>ファイナリティだけ</b>が止まり、上段チェーンは
      ブロックを作り続ける。結合モード (現行のBFT単独の枠組み) では同じ状況で
      <b>チェーン全体</b>が停止する — これが対比の要点。</p>
      <p><b>比較の見方:</b> 最下段のトレードオフ曲線は前タブ「現行 Gasper」と
      <u>同一の軸・同一のレンジ</u>。分離モードでは左端の
      <span style="color:#7c3aed">紫の点</span> (曲線の外) が現在の動作点として光り、
      結合モードでは曲線上の 1/32 に戻る。レイヤー順 (チェーン → バリデーター層 →
      投票進捗 → 曲線) も両タブ共通。</p>
      <p><b>色凡例:</b><br>
      <span style="color:#36d399">●</span> 確定済み (Finalized) &nbsp;
      <span style="color:#22d3ee">●</span> 正当化チェックポイント (Justified) &nbsp;
      <span style="color:#a78bfa">●</span> Majorum 安定化済み &nbsp;
      <span style="color:#60a5fa">●</span> Goldfish 先端 (未確定) &nbsp;
      <span style="color:#f59e0b">●</span> 2/3未満でファイナリティ停止 &nbsp;
      <span style="color:#dc2626">●</span> 結合モードでの全停止</p>`,

    width: 0, height: 0, rng: null,
    decoupled: true, participationPct: 100, speedMultiplier: 1, paused: false,
    tipSlot: 0, finalizedSlot: 0, justifiedSlot: 0, majorumStableSlot: 0,
    blocks: [], slotTimer: 0, roundElapsedSlots: 0, scrollOffset: 0,
    committeeDots: [], resampleFlash: 0, roundCompleteFlash: 0,
    checkpointParticles: [],

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x4a11a5);
      this.decoupled = true;
      this.participationPct = 100;
      this.speedMultiplier = 1;
      this.paused = false;
      this.resetSimulation();
    },

    resize(width, height) {
      this.width = width;
      this.height = height;
    },

    resetSimulation() {
      this.tipSlot = 0;
      this.finalizedSlot = 0;
      this.justifiedSlot = 0;
      this.majorumStableSlot = 0;
      this.blocks = [0];
      this.slotTimer = 0;
      this.roundElapsedSlots = 0;
      this.scrollOffset = 0;
      this.committeeDots = [];
      this.resampleFlash = 0;
      this.roundCompleteFlash = 0;
      this.checkpointParticles = [];
      if (this.decoupled) this.ensureCommitteeDots();
    },

    /* -------------------------- simulation model -------------------------- */

    participationFraction() { return this.participationPct / 100; },

    currentSlotInterval() { return this.decoupled ? DECOUPLED_SLOT_INTERVAL : COUPLED_SLOT_INTERVAL; },

    /** Coupled mode with a BFT-only framing: the whole chain halts below 2/3. */
    isProductionHalted() { return !this.decoupled && this.participationFraction() < FFG_THRESHOLD; },

    produceNewSlot() {
      this.tipSlot++;
      this.blocks.push(this.tipSlot);
      if (this.blocks.length > 300) this.blocks.shift();
      if (this.decoupled) {
        this.resampleCommittee();
        if (this.participationFraction() >= FFG_THRESHOLD) {
          this.roundElapsedSlots++;
          if (this.roundElapsedSlots >= ROUND_SLOTS) this.completeRound();
        }
        this.updateMajorumStable();
      } else {
        this.advanceCoupledFinality();
      }
      this.updateScroll();
    },

    completeRound() {
      this.finalizedSlot = this.justifiedSlot;
      this.justifiedSlot = this.tipSlot;
      this.roundElapsedSlots = 0;
      this.roundCompleteFlash = 1;
      this.spawnCheckpointParticles();
    },

    /** Votes visually flow from the validator field INTO the same chain's new checkpoint. */
    spawnCheckpointParticles() {
      const box = this.decoupledLayout().validatorBox;
      for (let i = 0; i < 14; i++) {
        this.checkpointParticles.push({
          progress: -this.rng() * 0.3,
          duration: 0.7 + this.rng() * 0.5,
          fromX: box.x + 8 + this.rng() * Math.max(1, box.w - 16),
          fromY: box.y + 6 + this.rng() * Math.max(1, box.h - 12),
          targetSlot: this.justifiedSlot,
        });
      }
    },

    advanceCheckpointParticles(dt) {
      const survivors = [];
      for (const particle of this.checkpointParticles) {
        particle.progress += dt / particle.duration;
        if (particle.progress < 1) survivors.push(particle);
      }
      this.checkpointParticles = survivors;
    },

    /** Majorum only needs a plain majority, so it keeps moving between 1/2 and 2/3. */
    updateMajorumStable() {
      if (this.participationFraction() < MAJORUM_THRESHOLD) return;
      const candidate = Math.max(this.justifiedSlot, this.tipSlot - MAJORUM_LAG);
      this.majorumStableSlot = Math.min(candidate, this.tipSlot);
    },

    advanceCoupledFinality() {
      const laggedFinalized = this.tipSlot - COUPLED_FINALITY_LAG;
      if (laggedFinalized > this.finalizedSlot) this.finalizedSlot = laggedFinalized;
      const laggedJustified = this.tipSlot - Math.floor(COUPLED_FINALITY_LAG / 2);
      if (laggedJustified > this.justifiedSlot) this.justifiedSlot = Math.min(laggedJustified, this.tipSlot);
    },

    ttfEstimateSeconds() {
      if (this.decoupled) {
        if (this.participationFraction() < FFG_THRESHOLD) return null;
        return 2 * ROUND_SLOTS * DECOUPLED_SLOT_INTERVAL;
      }
      if (this.isProductionHalted()) return null;
      // Report the shared-model value (2 epochs at 1/32 = 768s) so the number
      // matches the Gasper tab; the on-screen lag animation is compressed.
      const model = P2P.decoupledModel;
      return model.ttfForFraction(model.FRACTIONS[model.REFERENCE_FRACTION_INDEX]);
    },

    /* -------------------------- committee resampling -------------------------- */

    ensureCommitteeDots() {
      if (this.committeeDots.length > 0) return;
      const box = this.decoupledLayout().committeeBox;
      for (let i = 0; i < COMMITTEE_DISPLAY_COUNT; i++) {
        const x = box.x + 8 + this.rng() * Math.max(1, box.w - 16);
        const y = box.y + 8 + this.rng() * Math.max(1, box.h - 16);
        this.committeeDots.push({ x, y, fromX: x, fromY: y, targetX: x, targetY: y, t: 1 });
      }
    },

    resampleCommittee() {
      this.ensureCommitteeDots();
      const box = this.decoupledLayout().committeeBox;
      for (const dot of this.committeeDots) {
        dot.fromX = dot.x;
        dot.fromY = dot.y;
        dot.targetX = box.x + 8 + this.rng() * Math.max(1, box.w - 16);
        dot.targetY = box.y + 8 + this.rng() * Math.max(1, box.h - 16);
        dot.t = 0;
      }
      this.resampleFlash = 0.5;
    },

    animateCommitteeDots(dt) {
      for (const dot of this.committeeDots) {
        if (dot.t >= 1) continue;
        dot.t = Math.min(1, dot.t + dt / COMMITTEE_ANIM_DURATION);
        const eased = ease.outCubic(dot.t);
        dot.x = util.lerp(dot.fromX, dot.targetX, eased);
        dot.y = util.lerp(dot.fromY, dot.targetY, eased);
      }
    },

    /* -------------------------- chain scroll layout -------------------------- */

    visibleSlotCount() { return visibleSlotCount(this.width); },

    slotToPixelX(slot) {
      return LEFT_MARGIN + (slot - this.scrollOffset) * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
    },

    isSlotVisible(slot) {
      const maxVisible = this.visibleSlotCount();
      return slot >= this.scrollOffset && slot < this.scrollOffset + maxVisible;
    },

    updateScroll() {
      const maxVisible = this.visibleSlotCount();
      if (this.tipSlot >= this.scrollOffset + maxVisible) this.scrollOffset = this.tipSlot - maxVisible + 1;
    },

    /* -------------------------- per-mode screen layout -------------------------- */

    decoupledLayout() {
      const width = this.width, height = this.height;
      const committeeBox = { x: Math.max(width - 220, LEFT_MARGIN + 40), y: 56, w: 190, h: 40 };
      const upperLaneY = 118;
      const bracketY = upperLaneY + 30;
      const captionY = bracketY + 15;
      const labelLowerY = captionY + 28;
      const validatorBoxY = labelLowerY + 14;
      const validatorBoxH = Math.min(120, Math.max(46, height - validatorBoxY - 70));
      const validatorBox = { x: LEFT_MARGIN, y: validatorBoxY, w: Math.max(60, width - LEFT_MARGIN - RIGHT_MARGIN), h: validatorBoxH };
      const progressBar = { x: LEFT_MARGIN, y: validatorBoxY + validatorBoxH + 16, w: validatorBox.w, h: 18 };
      return { labelUpperY: 48, committeeBox, upperLaneY, bracketY, captionY, labelLowerY, validatorBox, progressBar };
    },

    coupledLayout() {
      const width = this.width, height = this.height;
      const mainLaneY = 104;
      const fieldBoxY = 156;
      const fieldBoxH = Math.min(140, Math.max(50, height - fieldBoxY - 70));
      const fieldBox = { x: LEFT_MARGIN, y: fieldBoxY, w: Math.max(60, width - LEFT_MARGIN - RIGHT_MARGIN), h: fieldBoxH };
      const progressBar = { x: LEFT_MARGIN, y: fieldBoxY + fieldBoxH + 16, w: fieldBox.w, h: 18 };
      return { labelY: 52, haltBannerY: 74, mainLaneY, fieldBox, progressBar };
    },

    /* -------------------------- fork-choice coloring -------------------------- */

    blockColorDecoupled(slot) {
      if (slot <= this.finalizedSlot) return C_FINALIZED;
      if (slot === this.justifiedSlot) return C_JUSTIFIED;
      if (slot <= this.majorumStableSlot) return C_MAJORUM;
      return C_AVAILABLE;
    },

    blockColorCoupled(slot) {
      if (slot <= this.finalizedSlot) return C_FINALIZED;
      if (slot <= this.justifiedSlot) return C_JUSTIFIED;
      return C_BLOCK_DEFAULT;
    },

    /* -------------------------- update loop -------------------------- */

    update(dt) {
      this.animateCommitteeDots(dt);
      this.advanceCheckpointParticles(dt);
      this.resampleFlash = Math.max(0, this.resampleFlash - dt * 2);
      this.roundCompleteFlash = Math.max(0, this.roundCompleteFlash - dt * 1.2);
      if (this.paused) return;
      if (this.isProductionHalted()) return;
      const effectiveDt = dt * this.speedMultiplier;
      this.slotTimer += effectiveDt;
      const interval = this.currentSlotInterval();
      let guard = 0;
      while (this.slotTimer >= interval && guard < 200) {
        this.slotTimer -= interval;
        this.produceNewSlot();
        guard++;
      }
    },

    /* -------------------------- rendering -------------------------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderHeader(ctx);
      if (this.decoupled) this.renderDecoupledView(ctx);
      else this.renderCoupledView(ctx);
      this.renderTradeoffPanel(ctx);
    },

    tradeoffPanelRect() {
      const bar = this.decoupled ? this.decoupledLayout().progressBar : this.coupledLayout().progressBar;
      return {
        left: LEFT_MARGIN + 10,
        top: Math.min(bar.y + bar.h + 64, this.height - 90),
        right: this.width - RIGHT_MARGIN - 10,
        bottom: this.height - 24,
      };
    },

    /** Same panel as the Gasper tab (identical axes/ranges via the shared model).
        Decoupled mode sits on the purple off-curve point; coupled mode on 1/32. */
    renderTradeoffPanel(ctx) {
      const rect = this.tradeoffPanelRect();
      if (rect.bottom - rect.top < 50 || rect.right - rect.left < 200) return;
      P2P.decoupledModel.drawPanel(ctx, rect, this.decoupled
        ? { currentIndex: -1, highlightDecoupled: true }
        : { currentIndex: P2P.decoupledModel.REFERENCE_FRACTION_INDEX });
    },

    renderHeader(ctx) {
      const modeLabel = this.decoupled
        ? "モード: 分離型 (チェーンは1本 — 並列なのは2つの投票パイプライン)"
        : "モード: 結合型 (現行 Ethereum 相当・単一パイプライン)";
      draw.label(ctx, modeLabel, LEFT_MARGIN, 22, colors.text, "bold 13px ui-monospace,monospace", "left");
    },

    renderDecoupledView(ctx) {
      const layout = this.decoupledLayout();
      draw.label(ctx, "可用性レイヤー (ChFast)", LEFT_MARGIN, layout.labelUpperY, colors.text, "bold 11px ui-monospace,monospace", "left");
      this.renderCommitteeCluster(ctx, layout.committeeBox);
      this.renderChainLane(ctx, layout.upperLaneY, DECOUPLED_BLOCK_RADIUS, (slot) => this.blockColorDecoupled(slot));
      this.renderZoneBracket(ctx, layout.bracketY);
      draw.label(ctx, "ファイナリティレイヤー (ChMaj+ChFin) — 同じチェーンのチェックポイントを確定 (別チェーンではない)",
        LEFT_MARGIN, layout.labelLowerY, colors.text, "bold 11px ui-monospace,monospace", "left");
      const stalled = this.participationFraction() < FFG_THRESHOLD;
      const roundProgress = util.clamp(this.roundElapsedSlots / ROUND_SLOTS, 0, 1);
      this.renderValidatorField(ctx, layout.validatorBox, roundProgress, "全validator (~100万) — クリティカルパスの外で並列投票");
      this.renderProgressBar(ctx, layout.progressBar, roundProgress, stalled, "ファイナリティ・ラウンド進捗");
      this.renderCheckpointLink(ctx, layout);
      this.renderCheckpointParticles(ctx, layout);
    },

    renderCheckpointParticles(ctx, layout) {
      for (const particle of this.checkpointParticles) {
        if (particle.progress <= 0 || !this.isSlotVisible(particle.targetSlot)) continue;
        const eased = ease.inOutCubic(util.clamp(particle.progress, 0, 1));
        const x = util.lerp(particle.fromX, this.slotToPixelX(particle.targetSlot), eased);
        const y = util.lerp(particle.fromY, layout.upperLaneY, eased);
        draw.disc(ctx, x, y, 3, C_JUSTIFIED, null);
      }
    },

    renderCoupledView(ctx) {
      const layout = this.coupledLayout();
      if (this.isProductionHalted()) {
        draw.label(ctx, "⚠ 参加率 < 2/3: BFT単独ならチェーン全体が停止 (可用性なし)",
          this.width / 2, layout.haltBannerY, C_HALT, "bold 12px ui-monospace,monospace");
      }
      draw.label(ctx, "統合レーン (可用性+ファイナリティが結合)", LEFT_MARGIN, layout.labelY, colors.text, "bold 11px ui-monospace,monospace", "left");
      this.renderChainLane(ctx, layout.mainLaneY, COUPLED_BLOCK_RADIUS, (slot) => this.blockColorCoupled(slot));
      const slotProgress = this.isProductionHalted() ? 0 : util.clamp(this.slotTimer / this.currentSlotInterval(), 0, 1);
      this.renderValidatorField(ctx, layout.fieldBox, slotProgress, "全validator (~100万) — 毎スロット 1/32 が委員会として投票し、32スロット=1エポックで1投票ラウンド (クリティカルパス上)");
      this.renderProgressBar(ctx, layout.progressBar, slotProgress, this.isProductionHalted(), "このブロックの署名収集進捗");
    },

    renderChainLane(ctx, laneY, blockRadius, colorFn) {
      const maxVisible = this.visibleSlotCount();
      for (let i = 0; i < maxVisible; i++) {
        const slot = this.scrollOffset + i;
        if (slot < 0 || slot > this.tipSlot) continue;
        const x = this.slotToPixelX(slot);
        const isTip = slot === this.tipSlot;
        if (isTip && this.roundCompleteFlash > 0) draw.glow(ctx, x, laneY, blockRadius * 2.4, C_JUSTIFIED);
        draw.disc(ctx, x, laneY, blockRadius, colorFn(slot), colors.nodeStroke, 1.25);
        if (isTip) {
          ctx.save();
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x - blockRadius - 4, laneY - blockRadius - 4, (blockRadius + 4) * 2, (blockRadius + 4) * 2);
          ctx.restore();
        }
      }
      const tipX = this.slotToPixelX(this.tipSlot);
      draw.label(ctx, `tip: スロット ${this.tipSlot}`, tipX, laneY - blockRadius - 14, colors.textDim, "10px ui-monospace,monospace");
    },

    renderZoneBracket(ctx, y) {
      const startSlot = Math.max(this.scrollOffset, Math.min(this.finalizedSlot, this.tipSlot));
      const xStart = this.slotToPixelX(startSlot);
      const xEnd = this.slotToPixelX(this.tipSlot);
      if (xEnd <= xStart) return;
      draw.line(ctx, xStart, y, xEnd, y, colors.textDim, 1.5, false);
      draw.line(ctx, xStart, y - 5, xStart, y + 5, colors.textDim, 1.5, false);
      draw.line(ctx, xEnd, y - 5, xEnd, y + 5, colors.textDim, 1.5, false);
      draw.label(ctx, "FFG 正当化 → Majorum 安定化 → Goldfish (前スロット票のGHOST)",
        (xStart + xEnd) / 2, y + 14, colors.textDim, "10px ui-monospace,monospace");
    },

    drawPanelBox(ctx, box) {
      draw.roundedRect(ctx, box.x - 6, box.y - 6, box.w + 12, box.h + 12, 6);
      ctx.fillStyle = colors.panel;
      ctx.fill();
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
    },

    renderCommitteeCluster(ctx, box) {
      this.drawPanelBox(ctx, box);
      if (this.resampleFlash > 0) draw.glow(ctx, box.x + box.w / 2, box.y + box.h / 2, Math.max(box.w, box.h) * 0.75, C_AVAILABLE);
      const votingCount = Math.round(this.participationFraction() * this.committeeDots.length);
      this.committeeDots.forEach((dot, index) => {
        draw.disc(ctx, dot.x, dot.y, 3.2, index < votingCount ? colors.accent : colors.nodeDead, null);
      });
      draw.label(ctx, `サンプリング委員会 (${COMMITTEE_ACTUAL_SIZE}) — 毎スロット再選出`,
        box.x + box.w / 2, box.y + box.h + 14, colors.textDim, "10px ui-monospace,monospace");
    },

    renderValidatorField(ctx, box, fillFraction, label) {
      if (box.w <= 0 || box.h <= 0) return;
      this.drawPanelBox(ctx, box);
      const cols = Math.max(6, Math.floor(box.w / DOT_SPACING));
      const rows = Math.max(3, Math.floor(box.h / DOT_SPACING));
      const total = cols * rows;
      const activeCount = Math.round(util.clamp(fillFraction, 0, 1) * total);
      let index = 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const cx = box.x + (col + 0.5) * (box.w / cols);
          const cy = box.y + (row + 0.5) * (box.h / rows);
          draw.disc(ctx, cx, cy, 1.6, index < activeCount ? colors.accent : colors.nodeDead, null);
          index++;
        }
      }
      draw.label(ctx, `${label} (${TOTAL_VALIDATORS.toLocaleString("ja-JP")})`,
        box.x + box.w / 2, box.y + box.h + 14, colors.textDim, "10px ui-monospace,monospace");
    },

    renderProgressBar(ctx, rect, fraction, stalled, label) {
      if (rect.w <= 0) return;
      const clamped = util.clamp(fraction, 0, 1);
      ctx.fillStyle = colors.grid;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.fillStyle = stalled ? C_STALL_AMBER : colors.accent;
      ctx.fillRect(rect.x, rect.y, rect.w * clamped, rect.h);
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
      const suffix = stalled ? " · < 2/3 停止" : "";
      draw.label(ctx, `${label}: ${Math.round(clamped * 100)}%${suffix}`,
        rect.x, rect.y + rect.h + 14, stalled ? C_STALL_AMBER : colors.textDim, "10px ui-monospace,monospace", "left");
    },

    renderCheckpointLink(ctx, layout) {
      if (!this.isSlotVisible(this.justifiedSlot)) return;
      const x = this.slotToPixelX(this.justifiedSlot);
      const yTop = layout.upperLaneY + DECOUPLED_BLOCK_RADIUS + 4;
      const yBottom = layout.progressBar.y;
      if (yBottom <= yTop) return;
      draw.line(ctx, x, yTop, x, yBottom, C_JUSTIFIED + "99", 1.5, true);
      draw.label(ctx, "チェックポイント", x, yBottom - 10, C_JUSTIFIED, "9px ui-monospace,monospace");
    },

    /* -------------------------- stats & controls -------------------------- */

    getStats() {
      const gap = this.tipSlot - this.finalizedSlot;
      const stalledFinality = this.decoupled && this.participationFraction() < FFG_THRESHOLD;
      const haltedChain = !this.decoupled && this.isProductionHalted();
      const votingProgress = this.decoupled
        ? util.clamp(this.roundElapsedSlots / ROUND_SLOTS, 0, 1)
        : util.clamp(this.slotTimer / this.currentSlotInterval(), 0, 1);
      const committeeLabel = this.decoupled
        ? `${COMMITTEE_ACTUAL_SIZE.toLocaleString("ja-JP")} (毎スロット再サンプリング)`
        : `${Math.round(TOTAL_VALIDATORS / 32).toLocaleString("ja-JP")} (全体の 1/32、Gasperタブと同モデル)`;
      const ttf = this.ttfEstimateSeconds();
      return [
        { label: "モード", value: this.decoupled ? "分離モード" : "結合モード" },
        { label: "tipスロット", value: this.tipSlot },
        { label: "正当化スロット", value: this.justifiedSlot },
        { label: "確定スロット", value: this.finalizedSlot },
        { label: "tip−確定ギャップ", value: `${gap} スロット` },
        { label: "参加率", value: `${this.participationPct}%` },
        { label: "可用性委員会", value: committeeLabel },
        {
          label: "投票収集進捗",
          value: haltedChain ? "—(チェーン停止中)" : `${Math.round(votingProgress * 100)}%${stalledFinality ? " (< 2/3 停止)" : ""}`,
        },
        { label: "TTF推定", value: ttf === null ? "— (停止中)" : `${ttf.toFixed(0)} 秒${this.decoupled ? "" : " (アニメは短縮表示)"}` },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;

      const modeGroup = ui.group("アーキテクチャ");
      modeGroup.appendChild(
        ui.toggle("分離モード (オフ=結合モード)", this.decoupled, (checked) => {
          this.decoupled = checked;
          this.resetSimulation();
        }),
      );
      container.appendChild(modeGroup);

      const participationGroup = ui.group("参加率");
      participationGroup.appendChild(
        ui.slider("参加率 (%)", 10, 100, 5, this.participationPct, (v) => { this.participationPct = v; }),
      );
      container.appendChild(participationGroup);

      const playbackGroup = ui.group("再生");
      playbackGroup.appendChild(ui.toggle("一時停止", this.paused, (checked) => { this.paused = checked; }));
      playbackGroup.appendChild(ui.slider("速度", 0.25, 4, 0.25, this.speedMultiplier, (v) => { this.speedMultiplier = v; }));
      container.appendChild(playbackGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetSimulation(), "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.overview = scene;
})();
