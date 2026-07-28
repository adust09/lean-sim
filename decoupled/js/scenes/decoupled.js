/*
 * decoupled.js — Decoupled Consensus: block production and finality run as
 * two independent pipelines.
 *
 * Upper lane: fast available chain (Goldfish-style) — a small VRF-sampled
 * committee votes each slot, votes expire after one slot, view-merge makes
 * honest committees vote together so forks resolve in a single slot.
 * Lower lane: the finality gadget justifies/finalizes checkpoints in parallel,
 * on its own cadence, using the full validator set (2/3 threshold).
 * Between them: the three-layer fork choice (FFG → Majorum → Goldfish).
 *
 * Reference: ethresear.ch "Unblocking faster finality with decoupled consensus".
 */
"use strict";

(function registerDecoupled() {
  const { util, draw, colors } = P2P;

  const C_FINALIZED = "#059669";
  const C_JUSTIFIED = "#0891b2";
  const C_STABILIZED = "#7c3aed";
  const C_HEAD = "#2563eb";
  const C_VOTE = "#d97706";
  const C_FORK = "#dc2626";
  const C_BLOCK = "#4b5b74";

  const scene = {
    id: "decoupled",
    title: "Decoupled Consensus",
    sectionRef: "ethresear.ch: Decoupled Consensus",
    descriptionHTML: `
      <p><b>Decoupled Consensus</b> はブロック生成とファイナリティを
      <b>別々のパイプライン</b>として並行に走らせます。</p>
      <ul>
        <li><b>上段 — 高速な利用可能チェーン (Goldfish系):</b>
        VRFでサンプルした小さな委員会 (~512人規模) が毎スロット投票。
        票は<b>1スロットで失効</b>し (vote expiry)、<b>view-merge</b>
        (2Δ時点でビュー凍結) により正直な委員会は同じブロックに投票 →
        フォークは1スロットで解消。</li>
        <li><b>下段 — ファイナリティ・ゲジェット:</b> 全validatorが
        チェックポイントに 2/3 で投票し
        <span style="color:${C_JUSTIFIED}">正当化</span> →
        <span style="color:${C_FINALIZED}">確定</span>。スロット時間とは
        <b>独立の周期</b>で動くため、委員会を小さくしてスロットを速くしても
        ファイナリティは遅くならない。</li>
      </ul>
      <p><b>3層フォークチョイス:</b>
      <span style="color:${C_FINALIZED}">① FFG確定済みプレフィクス</span> →
      <span style="color:${C_STABILIZED}">② Majorum安定化 (過半数・非同期耐性)</span> →
      <span style="color:${C_HEAD}">③ Goldfishヘッド (直前スロット票のGHOST)</span>。</p>
      <p><b>操作:</b> 「フォークを注入」で敵対ブロックを作り、vote expiry が
      次スロットで解消する様子を観察。ファイナリティ周期スライダーで
      2つのパイプラインの独立性を確認できます。</p>`,

    width: 0, height: 0, rng: null,
    committeeSize: 16,
    totalValidators: 64,
    fastSlotSeconds: 0.5,
    finalityRoundSeconds: 3.0,
    participation: 1.0,
    paused: false,

    slotTimer: 0, currentSlot: 0,
    blocks: [], // {slot, forkOf: null|slot, votes, isCanonical}
    pendingFork: false,
    forksResolved: 0,

    finalityTimer: 0,
    finalityTargetSlot: 0,
    finalizedSlot: -1,
    justifiedSlot: -1,
    stabilizedSlot: -1,
    finalityCount: 0,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0xdec0de11);
      this.reset();
    },

    resize(width, height) { this.width = width; this.height = height; },

    reset() {
      this.slotTimer = 0;
      this.currentSlot = 0;
      this.blocks = [{ slot: 0, forkOf: null, votes: this.committeeSize, isCanonical: true }];
      this.pendingFork = false;
      this.forksResolved = 0;
      this.finalityTimer = 0;
      this.finalityTargetSlot = 0;
      this.finalizedSlot = -1;
      this.justifiedSlot = -1;
      this.stabilizedSlot = -1;
      this.finalityCount = 0;
    },

    update(dt) {
      if (this.paused) return;
      this.slotTimer += dt;
      if (this.slotTimer >= this.fastSlotSeconds) {
        this.slotTimer -= this.fastSlotSeconds;
        this.advanceFastSlot();
      }
      this.finalityTimer += dt;
      if (this.finalityTimer >= this.finalityRoundSeconds) {
        this.finalityTimer -= this.finalityRoundSeconds;
        this.completeFinalityRound();
      }
    },

    advanceFastSlot() {
      // Previous slot's votes expire; only the fresh committee counts (Goldfish).
      for (const b of this.blocks) b.votes = 0;
      this.currentSlot++;

      if (this.pendingFork) {
        // Adversarial fork block at the same height as the new honest block.
        this.blocks.push({ slot: this.currentSlot, forkOf: this.currentSlot, votes: 0, isCanonical: false });
        this.pendingFork = false;
      }
      const honest = { slot: this.currentSlot, forkOf: null, votes: 0, isCanonical: true };
      this.blocks.push(honest);

      // View-merge: all honest committee members see the same view and vote
      // for the honest head; the fork gets only what the adversary controls.
      const honestVotes = Math.round(this.committeeSize * this.participation);
      honest.votes = honestVotes;
      const forkTwin = this.blocks.find((b) => b.forkOf === this.currentSlot);
      if (forkTwin) {
        forkTwin.votes = this.committeeSize - honestVotes;
        if (honest.votes > forkTwin.votes) this.forksResolved++;
      }
      // Majorum-style stabilization: majority-supported prefix locks in.
      if (2 * honest.votes > this.committeeSize) this.stabilizedSlot = this.currentSlot - 1;

      const keepFrom = this.currentSlot - this.visibleSlots() - 2;
      this.blocks = this.blocks.filter((b) => b.slot >= keepFrom);
    },

    completeFinalityRound() {
      // The gadget votes on the checkpoint it targeted at round start.
      if (this.participation >= 2 / 3) {
        if (this.justifiedSlot >= 0 && this.justifiedSlot >= this.finalizedSlot) {
          this.finalizedSlot = this.justifiedSlot;
        }
        this.justifiedSlot = this.finalityTargetSlot;
        this.finalityCount++;
      }
      this.finalityTargetSlot = this.currentSlot;
    },

    /* ---------- layout ---------- */

    visibleSlots() { return Math.max(8, Math.floor((this.width - 140) / 52)); },

    laneFastY() { return this.height * 0.28; },
    laneFinalY() { return this.height * 0.68; },

    slotPixelX(slot) {
      const first = Math.max(0, this.currentSlot - this.visibleSlots() + 2);
      return 70 + (slot - first) * 52;
    },

    /* ---------- render ---------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderFastLane(ctx);
      this.renderForkChoiceBrackets(ctx);
      this.renderFinalityLane(ctx);
    },

    renderFastLane(ctx) {
      const y = this.laneFastY();
      draw.label(ctx, `① ブロック生成パイプライン — Goldfish系 (委員会 ${this.committeeSize}人, vote expiry + view-merge)`,
        70, y - 70, colors.text, "bold 12px ui-monospace,monospace", "left");

      const sorted = this.blocks.filter((b) => b.isCanonical).sort((a, b) => a.slot - b.slot);
      for (let i = 0; i < sorted.length; i++) {
        const b = sorted[i];
        const x = this.slotPixelX(b.slot);
        if (x < 40 || x > this.width - 20) continue;
        if (i > 0) draw.line(ctx, this.slotPixelX(sorted[i - 1].slot) + 10, y, x - 10, y, colors.peerEdge, 2);

        let fill = C_BLOCK;
        if (b.slot <= this.finalizedSlot) fill = C_FINALIZED;
        else if (b.slot <= this.justifiedSlot) fill = C_JUSTIFIED;
        else if (b.slot <= this.stabilizedSlot) fill = C_STABILIZED;
        draw.disc(ctx, x, y, 10, fill, b.slot === this.currentSlot ? C_HEAD : colors.nodeStroke, b.slot === this.currentSlot ? 3 : 1.5);

        if (b.slot === this.currentSlot && b.votes > 0) {
          draw.label(ctx, `${b.votes}票`, x, y - 22, C_VOTE, "10px ui-monospace,monospace");
        }
      }

      for (const b of this.blocks) {
        if (b.forkOf === null) continue;
        const x = this.slotPixelX(b.slot);
        if (x < 40 || x > this.width - 20) continue;
        const parentX = this.slotPixelX(b.slot - 1);
        draw.line(ctx, parentX + 8, y + 6, x - 8, y + 40, C_FORK + "88", 1.5, true);
        draw.disc(ctx, x, y + 44, 9, b.slot === this.currentSlot ? C_FORK : colors.grid, C_FORK, 1.5);
        const expired = b.slot < this.currentSlot;
        draw.label(ctx, expired ? "失効 (vote expiry)" : `フォーク ${b.votes}票`,
          x, y + 66, expired ? colors.textDim : C_FORK, "9px ui-monospace,monospace");
      }

      // Slot clock with the view-merge freeze marker at 2Δ (2/3 of the slot).
      const clockX = 70, clockY = y - 44, clockW = this.width - 190;
      ctx.fillStyle = colors.grid;
      ctx.fillRect(clockX, clockY, clockW, 8);
      ctx.fillStyle = C_HEAD;
      ctx.fillRect(clockX, clockY, clockW * (this.slotTimer / this.fastSlotSeconds), 8);
      const freezeX = clockX + clockW * (2 / 3);
      draw.line(ctx, freezeX, clockY - 4, freezeX, clockY + 12, C_VOTE, 2);
      draw.label(ctx, `スロット ${this.currentSlot}`, clockX, clockY + 22, colors.textDim, "10px ui-monospace,monospace", "left");
      draw.label(ctx, "2Δ: view-merge凍結", freezeX, clockY + 22, C_VOTE, "9px ui-monospace,monospace");
    },

    renderForkChoiceBrackets(ctx) {
      const y = (this.laneFastY() + this.laneFinalY()) / 2 - 6;
      const layers = [
        { label: "① FFG (確定)", color: C_FINALIZED, upTo: this.finalizedSlot },
        { label: "② Majorum (安定化)", color: C_STABILIZED, upTo: this.stabilizedSlot },
        { label: "③ Goldfish (ヘッド)", color: C_HEAD, upTo: this.currentSlot },
      ];
      let labelX = 70;
      for (const layer of layers) {
        if (layer.upTo >= 0) {
          const endX = Math.min(this.slotPixelX(layer.upTo), this.width - 30);
          if (endX > 70) draw.line(ctx, 70, y, endX, y, layer.color + "66", 5);
          draw.disc(ctx, Math.max(endX, 74), y, 4, layer.color, null);
        }
        draw.label(ctx, layer.label, labelX, y + 16, layer.color, "10px ui-monospace,monospace", "left");
        labelX += 170;
      }
    },

    renderFinalityLane(ctx) {
      const y = this.laneFinalY();
      draw.label(ctx, `② ファイナリティ・パイプライン — 全validator (${this.totalValidators}人) が 2/3 で投票、スロットとは独立の周期`,
        70, y - 40, colors.text, "bold 12px ui-monospace,monospace", "left");

      const cx = 130, radius = 34;
      const progress = this.finalityTimer / this.finalityRoundSeconds;
      ctx.save();
      ctx.strokeStyle = colors.grid;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(cx, y + 20, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = this.participation >= 2 / 3 ? C_JUSTIFIED : C_FORK;
      ctx.beginPath();
      ctx.arc(cx, y + 20, radius, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      draw.label(ctx, "投票ラウンド", cx, y + 20 - 8, colors.textDim, "9px ui-monospace,monospace");
      draw.label(ctx, `${Math.round(progress * 100)}%`, cx, y + 20 + 8, colors.text, "bold 12px ui-monospace,monospace");

      const infoX = 210;
      const rows = [
        [`ターゲット: スロット ${this.finalityTargetSlot}`, colors.text],
        [`正当化済み: ${this.justifiedSlot < 0 ? "—" : "スロット " + this.justifiedSlot}`, C_JUSTIFIED],
        [`確定済み: ${this.finalizedSlot < 0 ? "—" : "スロット " + this.finalizedSlot}`, C_FINALIZED],
        [this.participation >= 2 / 3 ? "参加率 ≥ 2/3 — 正当化が進行" : "参加率 < 2/3 — 正当化停止 (Majorumが安定化を維持)",
          this.participation >= 2 / 3 ? colors.textDim : C_FORK],
      ];
      rows.forEach((row, i) => {
        draw.label(ctx, row[0], infoX, y - 4 + i * 18, row[1], "11px ui-monospace,monospace", "left");
      });

      draw.label(ctx,
        `独立性: スロット時間 ${this.fastSlotSeconds.toFixed(1)}s / ファイナリティ周期 ${this.finalityRoundSeconds.toFixed(1)}s — 一方を変えても他方に影響しない`,
        70, this.height - 24, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    getStats() {
      return [
        { label: "現在スロット", value: this.currentSlot },
        { label: "委員会サイズ", value: `${this.committeeSize} (VRFサンプル)` },
        { label: "確定済みスロット", value: this.finalizedSlot < 0 ? "—" : this.finalizedSlot },
        { label: "確定周期", value: `${this.finalityRoundSeconds.toFixed(1)}s (スロットと独立)` },
        { label: "解消したフォーク数", value: this.forksResolved },
        { label: "完了した確定ラウンド", value: this.finalityCount },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;
      const sim = ui.group("シミュレーション");
      sim.appendChild(ui.button(this.paused ? "再開 ▶" : "一時停止 ⏸", () => { this.paused = !this.paused; }));
      sim.appendChild(ui.button("フォークを注入", () => { this.pendingFork = true; }, "danger"));
      container.appendChild(sim);

      const pipes = ui.group("パイプライン (独立に調整可)");
      pipes.appendChild(ui.slider("スロット時間(秒)", 0.2, 1.5, 0.1, this.fastSlotSeconds, (v) => { this.fastSlotSeconds = v; }));
      pipes.appendChild(ui.slider("確定周期(秒)", 1.0, 6.0, 0.5, this.finalityRoundSeconds, (v) => { this.finalityRoundSeconds = v; }));
      pipes.appendChild(ui.slider("委員会サイズ", 4, 32, 4, this.committeeSize, (v) => { this.committeeSize = v; }));
      pipes.appendChild(ui.slider("参加率(%)", 40, 100, 5, 100, (v) => { this.participation = v / 100; }));
      container.appendChild(pipes);

      const resetControls = ui.group("リセット");
      resetControls.appendChild(ui.button("最初からやり直す", () => this.reset(), "danger"));
      container.appendChild(resetControls);
    },
  };

  P2P.scenes.decoupled = scene;
})();
