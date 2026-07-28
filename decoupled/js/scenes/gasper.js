/*
 * gasper.js — baseline visualization of today's Ethereum consensus (Gasper).
 *
 * Shows that block production and finality share ONE timeline: a 1/32
 * committee attests per slot, 32 slots make an epoch, and Casper FFG needs
 * two consecutively justified epochs to finalize (min TTF = 2 x 32 x 12s =
 * 768s). This is the coupled baseline the other scenes in this topic compare
 * against decoupled-consensus designs to; see "Unblocking faster finality
 * with decoupled consensus" (ethresear.ch/t/24527).
 */
"use strict";

(function registerGasper() {
  const { util, draw, colors, ease } = P2P;

  const TOTAL_VALIDATORS = 1048576; // 2^20, display value (today's ~1M active validators)
  const BASE_SLOT_TIME = 6; // seconds: floor slot time with negligible aggregation cost
  const AGG_COST_UNIT = 6; // seconds of extra slot time per unit of committee-size scale
  const REFERENCE_FRACTION = 1 / 32; // today's real committee fraction
  const COMMITTEE_FRACTIONS = [1 / 128, 1 / 64, 1 / 32, 1 / 16, 1 / 8];
  const COMMITTEE_FRACTION_LABELS = ["1/128", "1/64", "1/32", "1/16", "1/8"];
  const JUSTIFY_THRESHOLD = 2 / 3;
  const DECOUPLED_TARGET_TTF = 10; // seconds, illustrative decoupled-consensus goal
  const DEFAULT_FRACTION_INDEX = 2; // 1/32, today's real Ethereum committee

  const SLOT_COLUMN_WIDTH = 46;
  const TIMELINE_TOP = 30;
  const LEFT_MARGIN = 56;
  const RIGHT_MARGIN = 20;
  const COMMITTEE_DOT_GRID = 8; // 8x8 = 64 dots representing a committee sample
  const COMMITTEE_BOX_SIZE = 70;
  const MAX_PARTICLES = 90;
  const MAX_EPOCH_HISTORY = 10; // epochs kept behind/ahead of the current one

  const C_FINALIZED = "#36d399";
  const C_JUSTIFIED = "#22d3ee";
  const C_PENDING_CHECKPOINT = "#a78bfa";
  const C_BLOCK_DEFAULT = "#4b5b74";
  const C_ATTEST = "#d97706";
  const C_EPOCH_LINE = "#94a3b8";
  const C_SLOT_TIME_CURVE = "#2563eb";
  const C_TTF_CURVE = "#dc2626";
  const C_CURRENT_POINT = "#059669";

  function slotTimeForFraction(fraction) {
    return BASE_SLOT_TIME + AGG_COST_UNIT * (fraction / REFERENCE_FRACTION);
  }

  function epochSlotsForFraction(fraction) {
    return Math.round(1 / fraction);
  }

  function ttfForFraction(fraction) {
    return 2 * epochSlotsForFraction(fraction) * slotTimeForFraction(fraction);
  }

  function committeeSizeForFraction(fraction) {
    return Math.round(TOTAL_VALIDATORS * fraction);
  }

  const scene = {
    id: "gasper",
    title: "現行 Gasper（密結合）",
    descriptionHTML: `
      <p><b>現行 Ethereum (Gasper) は「密結合」:</b> ブロック生成とファイナリティが同じ
      タイムライン上で進む。1エポック (32スロット、1スロット=12秒) ごとに、全validatorの
      1/32 (約3.3万人) が委員会としてアテステーションを行い、LMD-GHOST のヘッド票と
      Casper FFG の source/target 票が1つのアテステーションに同居する。</p>
      <p><b>2ラウンド確定:</b> エポック N のチェックポイントが 2/3 の重みで
      <span style="color:#a78bfa">正当化 (justified)</span> され、続くエポック N+1 も
      正当化されて初めて N が <span style="color:#36d399">確定 (finalized)</span> する。
      最短でも 2 エポック分、768〜960秒 (約12.8〜16分) かかる。</p>
      <p><b>トレードオフ:</b> 下段の曲線が示す通り、委員会を小さくすればスロットは速いが
      エポックが長くなり TTF が伸び、委員会を大きくすればエポックは短いが集約コストで
      スロット自体が遅くなる。<b>この曲線のどこを選んでも「速いブロック」と「速い確定」は
      両立しない</b> —— これが分離型コンセンサス (decoupled consensus) が必要とされる理由。</p>
      <p><b>色凡例:</b><br>
      <span style="color:#4b5b74">■</span> 通常ブロック &nbsp;
      <span style="color:#a78bfa">■</span> チェックポイント (未正当化) &nbsp;
      <span style="color:#22d3ee">■</span> 正当化済み &nbsp;
      <span style="color:#36d399">■</span> 確定済み &nbsp;
      <span style="color:#d97706">●</span> アテステーション粒子</p>`,

    width: 0, height: 0, rng: null,
    fractionIndex: DEFAULT_FRACTION_INDEX,
    paused: false, speed: 1,
    simTime: 0, completedSlots: 0, scrollOffset: 0,
    epochs: [], latestJustifiedEpoch: -1, latestFinalizedEpoch: -1,
    attestParticles: [], hoverFractionIndex: -1,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x9a5e11a);
      this.fractionIndex = DEFAULT_FRACTION_INDEX;
      this.paused = false;
      this.speed = 1;
      this.hoverFractionIndex = -1;
      this.resetSimulation();
    },

    resize(width, height) {
      this.width = width;
      this.height = height;
    },

    /* All timing/size parameters derive from fractionIndex — no synced copies. */
    fraction() { return COMMITTEE_FRACTIONS[this.fractionIndex]; },
    epochSlots() { return epochSlotsForFraction(this.fraction()); },
    slotTime() { return slotTimeForFraction(this.fraction()); },
    committeeSize() { return committeeSizeForFraction(this.fraction()); },

    resetSimulation() {
      this.simTime = 0;
      this.completedSlots = 0;
      this.scrollOffset = 0;
      this.epochs = [];
      this.attestParticles = [];
      this.latestJustifiedEpoch = -1;
      this.latestFinalizedEpoch = -1;
      this.ensureEpoch(0);
    },

    setFractionIndex(index) {
      const clamped = util.clamp(Math.round(index), 0, COMMITTEE_FRACTIONS.length - 1);
      if (clamped === this.fractionIndex) return;
      this.fractionIndex = clamped;
      this.resetSimulation();
    },

    /* -------------------------- simulation model -------------------------- */

    epochOfSlot(slot) {
      return Math.floor(slot / this.epochSlots());
    },

    ensureEpoch(epochIndex) {
      let epoch = this.epochs.find((e) => e.index === epochIndex);
      if (epoch) return epoch;
      epoch = { index: epochIndex, votesFraction: 0, status: "pending" };
      this.epochs.push(epoch);
      const currentEpoch = this.epochOfSlot(this.completedSlots);
      this.epochs = this.epochs.filter(
        (e) => e.index >= currentEpoch - MAX_EPOCH_HISTORY && e.index <= currentEpoch + MAX_EPOCH_HISTORY,
      );
      return epoch;
    },

    onSlotComplete(slotIndex) {
      const epoch = this.ensureEpoch(this.epochOfSlot(slotIndex));
      epoch.votesFraction = Math.min(1, epoch.votesFraction + 1 / this.epochSlots());
      if (epoch.status === "pending" && epoch.votesFraction >= JUSTIFY_THRESHOLD) {
        this.justifyEpoch(epoch);
      }
      this.spawnAttestParticles(slotIndex);
    },

    justifyEpoch(epoch) {
      epoch.status = "justified";
      this.latestJustifiedEpoch = epoch.index;
      const previous = this.epochs.find((e) => e.index === epoch.index - 1);
      if (previous && previous.status === "justified") {
        previous.status = "finalized";
        this.latestFinalizedEpoch = previous.index;
      }
    },

    update(dt) {
      this.updateParticles(dt);
      if (!this.paused) {
        this.simTime += dt * this.speed;
        const targetCompleted = Math.floor(this.simTime / this.slotTime());
        let guard = 0;
        while (this.completedSlots < targetCompleted && guard < 500) {
          this.onSlotComplete(this.completedSlots);
          this.completedSlots++;
          guard++;
        }
      }
      this.updateScroll();
    },

    updateParticles(dt) {
      const survivors = [];
      for (const particle of this.attestParticles) {
        particle.progress += dt / particle.duration;
        if (particle.progress < 1) survivors.push(particle);
      }
      this.attestParticles = survivors;
    },

    spawnAttestParticles(slotIndex) {
      if (!this.isSlotVisible(slotIndex)) return;
      const box = this.committeeBoxRect();
      for (let i = 0; i < 5; i++) {
        this.attestParticles.push({
          progress: 0,
          duration: 0.5 + this.rng() * 0.35,
          fromX: box.x + this.rng() * box.size,
          fromY: box.y + this.rng() * box.size,
          targetSlot: slotIndex,
        });
      }
      if (this.attestParticles.length > MAX_PARTICLES) {
        this.attestParticles.splice(0, this.attestParticles.length - MAX_PARTICLES);
      }
    },

    /* -------------------------- layout helpers -------------------------- */

    visibleSlotCount() {
      return Math.max(4, Math.floor((this.width - LEFT_MARGIN - RIGHT_MARGIN) / SLOT_COLUMN_WIDTH));
    },

    slotToPixelX(slot) {
      return LEFT_MARGIN + (slot - this.scrollOffset) * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
    },

    isSlotVisible(slot) {
      const maxVisible = this.visibleSlotCount();
      return slot >= this.scrollOffset && slot < this.scrollOffset + maxVisible;
    },

    updateScroll() {
      const maxVisible = this.visibleSlotCount();
      if (this.completedSlots >= this.scrollOffset + maxVisible) {
        this.scrollOffset = this.completedSlots - maxVisible + 1;
      }
    },

    committeeBoxRect() {
      return { x: LEFT_MARGIN, y: TIMELINE_TOP + 6, size: COMMITTEE_BOX_SIZE };
    },

    blockRowY() {
      const box = this.committeeBoxRect();
      return box.y + box.size + 46;
    },

    voteBarRowY() {
      return this.blockRowY() + 26;
    },

    epochLineTop() {
      return TIMELINE_TOP - 6;
    },

    epochLineBottom() {
      return this.voteBarRowY() + 16;
    },

    tradeoffTop() {
      return Math.min(this.voteBarRowY() + 56, this.height - 90);
    },

    tradeoffBottom() {
      return this.height - 24;
    },

    tradeoffLeft() {
      return LEFT_MARGIN + 10;
    },

    tradeoffRight() {
      return this.width - RIGHT_MARGIN - 10;
    },

    /* -------------------------- rendering -------------------------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderEpochBoundaries(ctx);
      this.renderCommitteeBox(ctx);
      this.renderSlotBlocks(ctx);
      this.renderVoteBars(ctx);
      this.renderParticles(ctx);
      this.renderTimelineLabels(ctx);
      this.renderTradeoffPanel(ctx);
    },

    renderEpochBoundaries(ctx) {
      const maxVisible = this.visibleSlotCount();
      const firstEpoch = this.epochOfSlot(this.scrollOffset);
      const lastEpoch = this.epochOfSlot(this.scrollOffset + maxVisible) + 1;
      const top = this.epochLineTop();
      const bottom = this.epochLineBottom();
      for (let epochIndex = firstEpoch; epochIndex <= lastEpoch; epochIndex++) {
        const startSlot = epochIndex * this.epochSlots();
        if (!this.isSlotVisible(startSlot)) continue;
        const x = this.slotToPixelX(startSlot) - SLOT_COLUMN_WIDTH / 2;
        const epoch = this.ensureEpoch(epochIndex);
        const color =
          epoch.status === "finalized" ? C_FINALIZED : epoch.status === "justified" ? C_JUSTIFIED : C_EPOCH_LINE;
        draw.line(ctx, x, top, x, bottom, color, epoch.status === "pending" ? 1 : 2, epoch.status === "pending");
        draw.disc(ctx, x, top - 6, 4, color, colors.nodeStroke, 1);
        draw.label(ctx, `epoch ${epochIndex}`, x + 6, top - 6, colors.textDim, "10px ui-monospace,monospace", "left");
      }
    },

    renderCommitteeBox(ctx) {
      const box = this.committeeBoxRect();
      draw.roundedRect(ctx, box.x - 6, box.y - 6, box.size + 12, box.size + 12, 6);
      ctx.fillStyle = colors.panel;
      ctx.fill();
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
      const cell = box.size / COMMITTEE_DOT_GRID;
      for (let row = 0; row < COMMITTEE_DOT_GRID; row++) {
        for (let col = 0; col < COMMITTEE_DOT_GRID; col++) {
          const cx = box.x + col * cell + cell / 2;
          const cy = box.y + row * cell + cell / 2;
          draw.disc(ctx, cx, cy, Math.max(1.5, cell * 0.28), colors.nodeStroke, null);
        }
      }
      draw.label(
        ctx, `委員会サンプル (64/${this.committeeSize().toLocaleString("ja-JP")})`,
        box.x + box.size / 2, box.y + box.size + 16, colors.textDim, "10px ui-monospace,monospace",
      );
    },

    renderSlotBlocks(ctx) {
      const maxVisible = this.visibleSlotCount();
      const y = this.blockRowY();
      for (let i = 0; i < maxVisible; i++) {
        const slot = this.scrollOffset + i;
        const x = this.slotToPixelX(slot);
        const epoch = this.ensureEpoch(this.epochOfSlot(slot));
        const isCheckpoint = slot === epoch.index * this.epochSlots();
        let fill = C_BLOCK_DEFAULT;
        if (isCheckpoint) {
          fill = epoch.status === "finalized" ? C_FINALIZED : epoch.status === "justified" ? C_JUSTIFIED : C_PENDING_CHECKPOINT;
        }
        const w = Math.max(16, SLOT_COLUMN_WIDTH - 10);
        draw.roundedRect(ctx, x - w / 2, y - 13, w, 26, 4);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = colors.nodeStroke;
        ctx.lineWidth = 1;
        ctx.stroke();
        if (slot === this.completedSlots) {
          ctx.save();
          ctx.strokeStyle = colors.accent;
          ctx.lineWidth = 2;
          ctx.strokeRect(x - w / 2 - 3, y - 16, w + 6, 32);
          ctx.restore();
        }
      }
    },

    renderVoteBars(ctx) {
      const maxVisible = this.visibleSlotCount();
      const y = this.voteBarRowY();
      const barHeight = 8;
      for (let i = 0; i < maxVisible; i++) {
        const slot = this.scrollOffset + i;
        const x = this.slotToPixelX(slot);
        const epoch = this.ensureEpoch(this.epochOfSlot(slot));
        const w = Math.max(14, SLOT_COLUMN_WIDTH - 12);
        ctx.fillStyle = colors.grid;
        ctx.fillRect(x - w / 2, y, w, barHeight);
        const fillColor = epoch.status === "finalized" ? C_FINALIZED : epoch.status === "justified" ? C_JUSTIFIED : C_ATTEST;
        ctx.fillStyle = fillColor;
        ctx.fillRect(x - w / 2, y, w * epoch.votesFraction, barHeight);
      }
      draw.label(
        ctx, "エポック投票率 (2/3 で正当化)", LEFT_MARGIN, y + barHeight + 12,
        colors.textDim, "10px ui-monospace,monospace", "left",
      );
    },

    renderParticles(ctx) {
      const y = this.blockRowY();
      for (const particle of this.attestParticles) {
        if (!this.isSlotVisible(particle.targetSlot)) continue;
        const toX = this.slotToPixelX(particle.targetSlot);
        const eased = ease.outCubic(particle.progress);
        const x = util.lerp(particle.fromX, toX, eased);
        const py = util.lerp(particle.fromY, y, eased);
        draw.disc(ctx, x, py, 3, C_ATTEST, null);
      }
    },

    renderTimelineLabels(ctx) {
      draw.label(
        ctx, "現行 Gasper: スロット / エポックのタイムライン", LEFT_MARGIN, TIMELINE_TOP - 16,
        colors.text, "bold 12px ui-monospace,monospace", "left",
      );
      const maxVisible = this.visibleSlotCount();
      const y = this.blockRowY() + 26;
      const stride = Math.max(1, Math.round(maxVisible / 16));
      for (let i = 0; i < maxVisible; i += stride) {
        const slot = this.scrollOffset + i;
        const x = this.slotToPixelX(slot);
        draw.label(ctx, String(slot), x, y, colors.textDim, "9px ui-monospace,monospace");
      }
    },

    /** Curve data plus pixel-mapping closures for the tradeoff panel. */
    tradeoffScales() {
      const top = this.tradeoffTop();
      const bottom = this.tradeoffBottom();
      const left = this.tradeoffLeft();
      const right = this.tradeoffRight();
      const n = COMMITTEE_FRACTIONS.length;
      const slotTimes = COMMITTEE_FRACTIONS.map(slotTimeForFraction);
      const ttfs = COMMITTEE_FRACTIONS.map(ttfForFraction);
      const slotMin = Math.min(...slotTimes);
      const slotMax = Math.max(...slotTimes);
      const ttfMin = Math.min(...ttfs);
      const ttfMax = Math.max(...ttfs);
      const px = (i) => left + (i / (n - 1)) * (right - left);
      const pySlot = (v) => bottom - ((v - slotMin) / (slotMax - slotMin || 1)) * (bottom - top);
      const pyTtf = (v) => bottom - ((v - ttfMin) / (ttfMax - ttfMin || 1)) * (bottom - top);
      return { top, bottom, left, right, n, slotTimes, ttfs, slotMin, slotMax, ttfMin, ttfMax, px, pySlot, pyTtf };
    },

    renderTradeoffPanel(ctx) {
      const s = this.tradeoffScales();
      draw.roundedRect(ctx, s.left - 10, s.top - 26, s.right - s.left + 20, s.bottom - s.top + 46, 6);
      ctx.fillStyle = colors.panel;
      ctx.fill();
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.stroke();

      draw.label(
        ctx, "トレードオフ曲線: 委員会サイズ vs スロット時間 / 最小TTF", s.left, s.top - 14,
        colors.text, "bold 11px ui-monospace,monospace", "left",
      );

      this.drawCurve(ctx, s.slotTimes.map((v, i) => ({ x: s.px(i), y: s.pySlot(v) })), C_SLOT_TIME_CURVE);
      this.drawCurve(ctx, s.ttfs.map((v, i) => ({ x: s.px(i), y: s.pyTtf(v) })), C_TTF_CURVE);

      for (let i = 0; i < s.n; i++) {
        const x = s.px(i);
        draw.label(ctx, COMMITTEE_FRACTION_LABELS[i], x, s.bottom + 14, colors.textDim, "10px ui-monospace,monospace");
        if (i === this.hoverFractionIndex) {
          draw.line(ctx, x, s.top, x, s.bottom, colors.textDim + "55", 1, true);
        }
      }

      const curX = s.px(this.fractionIndex);
      draw.glow(ctx, curX, s.pySlot(s.slotTimes[this.fractionIndex]), 14, C_CURRENT_POINT);
      draw.disc(ctx, curX, s.pySlot(s.slotTimes[this.fractionIndex]), 5, C_CURRENT_POINT, colors.text, 1.5);
      draw.disc(ctx, curX, s.pyTtf(s.ttfs[this.fractionIndex]), 5, C_CURRENT_POINT, colors.text, 1.5);
      this.renderTradeoffLegend(ctx, s);
    },

    renderTradeoffLegend(ctx, s) {
      draw.label(
        ctx, `● スロット時間 (${s.slotMin.toFixed(1)}〜${s.slotMax.toFixed(1)}秒)`, s.left, s.top - 26,
        C_SLOT_TIME_CURVE, "10px ui-monospace,monospace", "left",
      );
      draw.label(
        ctx, `● 最小TTF (${s.ttfMin.toFixed(0)}〜${s.ttfMax.toFixed(0)}秒)`, s.left + 220, s.top - 26,
        C_TTF_CURVE, "10px ui-monospace,monospace", "left",
      );
      draw.label(ctx, "● 現在値", s.right, s.top - 26, C_CURRENT_POINT, "10px ui-monospace,monospace", "right");
    },

    drawCurve(ctx, points, color) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      });
      ctx.stroke();
      ctx.restore();
      for (const point of points) draw.disc(ctx, point.x, point.y, 3, color, null);
    },

    /* -------------------------- interaction -------------------------- */

    onMouse(type, x, y) {
      if (type !== "move" && type !== "click") return;
      const top = this.tradeoffTop();
      const bottom = this.tradeoffBottom();
      const left = this.tradeoffLeft();
      const right = this.tradeoffRight();
      if (y < top - 26 || y > bottom || x < left || x > right) {
        this.hoverFractionIndex = -1;
        return;
      }
      const ratio = util.clamp((x - left) / (right - left), 0, 1);
      const index = Math.round(ratio * (COMMITTEE_FRACTIONS.length - 1));
      this.hoverFractionIndex = index;
      if (type === "click") this.setFractionIndex(index);
    },

    getStats() {
      const epoch = this.ensureEpoch(this.epochOfSlot(this.completedSlots));
      const minTtf = ttfForFraction(this.fraction());
      return [
        { label: "現在スロット / エポック", value: `${this.completedSlots} / epoch ${epoch.index}` },
        {
          label: "委員会サイズ",
          value: `${this.committeeSize().toLocaleString("ja-JP")} (全 ${TOTAL_VALIDATORS.toLocaleString("ja-JP")} の ${COMMITTEE_FRACTION_LABELS[this.fractionIndex]})`,
        },
        { label: "スロット時間", value: `${this.slotTime().toFixed(1)} 秒` },
        { label: "エポック長", value: `${this.epochSlots()} スロット` },
        { label: "現エポック投票率", value: `${Math.round(epoch.votesFraction * 100)}% (閾値 67%)` },
        { label: "最新正当化エポック", value: this.latestJustifiedEpoch >= 0 ? `epoch ${this.latestJustifiedEpoch}` : "—" },
        { label: "最新確定エポック", value: this.latestFinalizedEpoch >= 0 ? `epoch ${this.latestFinalizedEpoch}` : "—" },
        { label: "最小 TTF (現設定)", value: `${minTtf.toFixed(0)} 秒 (${(minTtf / 60).toFixed(1)} 分)` },
        {
          label: "分離型との比較",
          value: `分離型目標 TTF ≈ ${DECOUPLED_TARGET_TTF} 秒 (現行比 約1/${Math.round(minTtf / DECOUPLED_TARGET_TTF)})`,
        },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;

      const playbackGroup = ui.group("再生");
      playbackGroup.appendChild(ui.toggle("一時停止", this.paused, (checked) => { this.paused = checked; }));
      playbackGroup.appendChild(ui.slider("速度", 0.25, 8, 0.25, this.speed, (v) => { this.speed = v; }));
      container.appendChild(playbackGroup);

      const committeeGroup = ui.group("委員会サイズ (トレードオフ)");
      committeeGroup.appendChild(
        ui.slider(
          "委員会割合の指数 (0=1/128 … 4=1/8)", 0, COMMITTEE_FRACTIONS.length - 1, 1, this.fractionIndex,
          (v) => this.setFractionIndex(v),
        ),
      );
      container.appendChild(committeeGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetSimulation(), "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.gasper = scene;
})();
