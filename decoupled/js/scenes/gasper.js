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

  // Shared model: same fractions, formulas, and tradeoff panel as the
  // decoupled overview scene, so the two tabs are directly comparable.
  const model = P2P.decoupledModel;
  const COMMITTEE_FRACTIONS = model.FRACTIONS;
  const COMMITTEE_FRACTION_LABELS = model.FRACTION_LABELS;
  const TOTAL_VALIDATORS = model.TOTAL_VALIDATORS;
  const slotTimeForFraction = model.slotTimeForFraction;
  const epochSlotsForFraction = model.epochSlotsForFraction;
  const ttfForFraction = model.ttfForFraction;
  const committeeSizeForFraction = model.committeeSizeForFraction;

  const JUSTIFY_THRESHOLD = 2 / 3;
  const DEFAULT_FRACTION_INDEX = model.REFERENCE_FRACTION_INDEX; // 1/32, today's Ethereum

  const SLOT_COLUMN_WIDTH = 46;
  const TIMELINE_TOP = 46;
  const LEFT_MARGIN = 56;
  const RIGHT_MARGIN = 20;
  const FIELD_DOT_SPACING = 13; // validator-field dot pitch, matches the overview scene
  const MAX_PARTICLES = 90;
  const MAX_EPOCH_HISTORY = 10; // epochs kept behind/ahead of the current one

  const C_FINALIZED = "#36d399";
  const C_JUSTIFIED = "#22d3ee";
  const C_PENDING_CHECKPOINT = "#a78bfa";
  const C_BLOCK_DEFAULT = "#4b5b74";
  const C_ATTEST = "#d97706";
  const C_EPOCH_LINE = "#94a3b8";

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
      <p><b>比較の見方:</b> この曲線パネルは次タブ「分離型アーキテクチャ全体像」と
      <u>同一の軸・同一のレンジ</u>で表示される。左端の
      <span style="color:#7c3aed">紫の点</span>が分離型の動作点 (~512人委員会・スロット2秒・
      TTF 32秒) —— 曲線上のどの点でもなく「曲線の外」にあることが分離の意義。
      画面のレイヤー順 (チェーン → バリデーター層 → 投票進捗 → 曲線) も両タブで共通。</p>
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
      const box = this.fieldBoxRect();
      for (let i = 0; i < 5; i++) {
        this.attestParticles.push({
          progress: 0,
          duration: 0.5 + this.rng() * 0.35,
          fromX: box.x + 8 + this.rng() * Math.max(1, box.w - 16),
          fromY: box.y + 6 + this.rng() * Math.max(1, box.h - 12),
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

    /* Unified row order shared with the overview scene:
       (1) chain lane -> (2) validator layer -> (3) vote progress -> (4) tradeoff panel */

    blockRowY() { return TIMELINE_TOP + 22; },

    slotLabelRowY() { return this.blockRowY() + 26; },

    fieldBoxRect() {
      const y = this.slotLabelRowY() + 28;
      const h = util.clamp(this.height - y - 200, 46, 110);
      return { x: LEFT_MARGIN, y, w: Math.max(60, this.width - LEFT_MARGIN - RIGHT_MARGIN), h };
    },

    progressBarRect() {
      const field = this.fieldBoxRect();
      return { x: field.x, y: field.y + field.h + 26, w: field.w, h: 14 };
    },

    epochLineTop() {
      return TIMELINE_TOP - 6;
    },

    epochLineBottom() {
      return this.slotLabelRowY() + 6;
    },

    panelRect() {
      const bar = this.progressBarRect();
      return {
        left: LEFT_MARGIN + 10,
        top: Math.min(bar.y + bar.h + 48, this.height - 90),
        right: this.width - RIGHT_MARGIN - 10,
        bottom: this.height - 24,
      };
    },

    /* -------------------------- rendering -------------------------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderEpochBoundaries(ctx);
      this.renderSlotBlocks(ctx);
      this.renderParticles(ctx);
      this.renderTimelineLabels(ctx);
      this.renderValidatorField(ctx);
      this.renderEpochProgressBar(ctx);
      model.drawPanel(ctx, this.panelRect(), {
        currentIndex: this.fractionIndex,
        hoverIndex: this.hoverFractionIndex,
      });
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

    /** Full validator set drawn like the overview scene; the current slot's
        committee fraction is the highlighted prefix of the dot field. */
    renderValidatorField(ctx) {
      const box = this.fieldBoxRect();
      if (box.w <= 0 || box.h <= 0) return;
      draw.roundedRect(ctx, box.x - 6, box.y - 6, box.w + 12, box.h + 12, 6);
      ctx.fillStyle = colors.panel;
      ctx.fill();
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 1;
      ctx.stroke();
      const cols = Math.max(6, Math.floor(box.w / FIELD_DOT_SPACING));
      const rows = Math.max(3, Math.floor(box.h / FIELD_DOT_SPACING));
      const total = cols * rows;
      const committeeCount = Math.max(1, Math.round(total * this.fraction()));
      let index = 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const x = box.x + 8 + col * ((box.w - 16) / Math.max(1, cols - 1));
          const y = box.y + 8 + row * ((box.h - 16) / Math.max(1, rows - 1));
          draw.disc(ctx, x, y, 2.2, index < committeeCount ? C_ATTEST : colors.nodeDead, null);
          index++;
        }
      }
      draw.label(
        ctx,
        `全validator (${TOTAL_VALIDATORS.toLocaleString("ja-JP")}) — 毎スロット ${COMMITTEE_FRACTION_LABELS[this.fractionIndex]} (${this.committeeSize().toLocaleString("ja-JP")}人) が委員会として投票 (クリティカルパス上)`,
        box.x + box.w / 2, box.y + box.h + 14, colors.textDim, "10px ui-monospace,monospace",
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

    /** Single progress bar in the overview scene's grammar: current-epoch
        vote accumulation toward the 2/3 justification threshold. */
    renderEpochProgressBar(ctx) {
      const bar = this.progressBarRect();
      const epoch = this.ensureEpoch(this.epochOfSlot(this.completedSlots));
      ctx.fillStyle = colors.grid;
      ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
      const fillColor = epoch.status === "finalized" ? C_FINALIZED : epoch.status === "justified" ? C_JUSTIFIED : C_ATTEST;
      ctx.fillStyle = fillColor;
      ctx.fillRect(bar.x, bar.y, bar.w * util.clamp(epoch.votesFraction, 0, 1), bar.h);
      ctx.strokeStyle = colors.textDim;
      ctx.lineWidth = 1;
      ctx.strokeRect(bar.x, bar.y, bar.w, bar.h);
      const thresholdX = bar.x + bar.w * JUSTIFY_THRESHOLD;
      draw.line(ctx, thresholdX, bar.y - 3, thresholdX, bar.y + bar.h + 3, colors.text, 1.5, false);
      draw.label(
        ctx, `エポック ${epoch.index} の投票蓄積: ${Math.round(epoch.votesFraction * 100)}% (2/3 で正当化 → 次エポックで確定)`,
        bar.x, bar.y + bar.h + 13, colors.textDim, "10px ui-monospace,monospace", "left",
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

    /* -------------------------- interaction -------------------------- */

    onMouse(type, x, y) {
      if (type !== "move" && type !== "click") return;
      const index = model.hitFractionIndex(this.panelRect(), x, y);
      this.hoverFractionIndex = index;
      if (type === "click" && index >= 0) this.setFractionIndex(index);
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
          value: `分離型の動作点 TTF ${model.DECOUPLED_POINT.ttfSec} 秒 / スロット ${model.DECOUPLED_POINT.slotTimeSec} 秒 (曲線パネルの紫点)`,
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
