/*
 * compare.js — Coupled (Gasper) vs decoupled: the committee-size tradeoff.
 *
 * One shared slider shrinks the per-slot committee. In coupled Gasper this
 * makes slots faster but finality proportionally slower (more slots per full
 * validator pass × 2 epochs). In the decoupled design the same shrink speeds
 * up block production while finality latency stays constant.
 *
 * Reference: ethresear.ch "Unblocking faster finality with decoupled consensus".
 */
"use strict";

(function registerCompare() {
  const { util, draw, colors } = P2P;

  const TOTAL_VALIDATORS = 1024; // abstract validator set for the numbers
  const BASE_COMMITTEE = 32;     // committee that yields a 12s slot in Gasper
  const BASE_SLOT_SECONDS = 12;
  const DECOUPLED_SLOT_SECONDS = 4;   // small fixed committee → fast slots
  const DECOUPLED_FINALITY_SECONDS = 12; // finality gadget: ~3 network rounds

  const C_FINALIZED = "#059669";
  const C_BLOCK = "#4b5b74";
  const C_COUPLED = "#d97706";
  const C_DECOUPLED = "#2563eb";

  const scene = {
    id: "compare",
    title: "現行 vs Decoupled 比較",
    sectionRef: "結合 vs 分離のトレードオフ",
    descriptionHTML: `
      <p>結合型 (Gasper) と分離型で、<b>同じ「委員会縮小」操作</b>が
      何を引き起こすかを比較します。</p>
      <ul>
        <li><b>上段 — 結合型:</b> 委員会を小さくするとスロットは速くなるが、
        全validator一巡に必要なスロット数が増え、ファイナリティ
        (2 epoch分) は<b>逆に遅くなる</b>。1/32→1/64 で確定時間は倍。</li>
        <li><b>下段 — 分離型:</b> ブロック生成は固定の小委員会で高速。
        ファイナリティ・ゲジェットは並行に全validatorで動くため、
        委員会サイズに<b>依存しない一定の確定時間</b> (数ラウンド ≈ 十数秒)。</li>
      </ul>
      <p>スライダーで委員会サイズを動かし、上段の緑フラグ (確定点) が
      遠ざかる一方、下段は不動であることを確認してください。
      バーはリアルタイムに流れるブロック列、旗はチェーン先端から見た
      確定済み地点までの距離です。</p>`,

    width: 0, height: 0,
    committeeSize: BASE_COMMITTEE,
    coupledPhase: 0,
    decoupledPhase: 0,
    timeScale: 1.0,

    init(env) {
      this.width = env.width;
      this.height = env.height;
    },

    resize(width, height) { this.width = width; this.height = height; },

    coupledSlotSeconds() {
      // Slot time scales with aggregation load ∝ committee size.
      return BASE_SLOT_SECONDS * (this.committeeSize / BASE_COMMITTEE);
    },

    coupledFinalitySeconds() {
      // Full pass = validators/committee slots; finality = 2 passes (2 epochs).
      const slotsPerEpoch = TOTAL_VALIDATORS / this.committeeSize;
      return 2 * slotsPerEpoch * this.coupledSlotSeconds();
    },

    update(dt) {
      const visualSpeed = 30 * this.timeScale; // simulated seconds per real second
      this.coupledPhase += (dt * visualSpeed) / this.coupledSlotSeconds();
      this.decoupledPhase += (dt * visualSpeed) / DECOUPLED_SLOT_SECONDS;
    },

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      const laneH = 120;
      this.renderLane(ctx, this.height * 0.26, {
        title: `結合型 (Gasper) — 委員会 1/${Math.round(TOTAL_VALIDATORS / this.committeeSize)} (${this.committeeSize}人/スロット)`,
        color: C_COUPLED,
        slotSeconds: this.coupledSlotSeconds(),
        finalitySeconds: this.coupledFinalitySeconds(),
        phase: this.coupledPhase,
        note: "委員会縮小 → スロット短縮、しかし一巡スロット数が増えて確定は遅化",
      });
      this.renderLane(ctx, this.height * 0.66, {
        title: `分離型 (Decoupled) — 固定小委員会 + 並行ファイナリティ`,
        color: C_DECOUPLED,
        slotSeconds: DECOUPLED_SLOT_SECONDS,
        finalitySeconds: DECOUPLED_FINALITY_SECONDS,
        phase: this.decoupledPhase,
        note: "委員会サイズを変えても確定時間は一定 (ゲジェットが独立に動く)",
      });
      this.renderComparisonBar(ctx, laneH);
    },

    renderLane(ctx, y, lane) {
      draw.label(ctx, lane.title, 60, y - 58, lane.color, "bold 12px ui-monospace,monospace", "left");
      draw.label(ctx, lane.note, 60, y - 40, colors.textDim, "10px ui-monospace,monospace", "left");

      const laneX = 60;
      const laneW = this.width - 140;
      const pxPerSecond = laneW / 400; // 400 simulated seconds visible
      const slotPx = Math.max(6, lane.slotSeconds * pxPerSecond);
      const offset = (lane.phase % 1) * slotPx;

      draw.line(ctx, laneX, y, laneX + laneW, y, colors.grid, 2);
      const headX = laneX + laneW - 20;
      for (let x = headX - offset; x > laneX; x -= slotPx) {
        draw.disc(ctx, x, y, Math.min(9, slotPx / 2.5 + 3), C_BLOCK, colors.nodeStroke, 1);
      }
      draw.disc(ctx, headX, y, 11, lane.color, colors.nodeStroke, 2);
      draw.label(ctx, "先端", headX, y - 20, lane.color, "10px ui-monospace,monospace");

      const finalityPx = Math.min(laneW - 30, lane.finalitySeconds * pxPerSecond);
      const flagX = headX - finalityPx;
      draw.line(ctx, laneX, y + 26, flagX, y + 26, C_FINALIZED + "88", 5);
      draw.line(ctx, flagX, y + 12, flagX, y + 40, C_FINALIZED, 2);
      draw.label(ctx, `確定済み ← ${this.formatSeconds(lane.finalitySeconds)}`,
        Math.max(flagX, laneX + 80), y + 52, C_FINALIZED, "11px ui-monospace,monospace");
      draw.label(ctx, `スロット時間: ${this.formatSeconds(lane.slotSeconds)}`,
        laneX, y - 22, colors.text, "10px ui-monospace,monospace", "left");
    },

    renderComparisonBar(ctx, laneH) {
      const y = this.height - 40;
      const ratio = this.coupledFinalitySeconds() / DECOUPLED_FINALITY_SECONDS;
      draw.label(ctx,
        `確定時間: 結合型 ${this.formatSeconds(this.coupledFinalitySeconds())} vs 分離型 ${this.formatSeconds(DECOUPLED_FINALITY_SECONDS)} — ${Math.round(ratio)}倍の差`,
        60, y, colors.text, "bold 12px ui-monospace,monospace", "left");
    },

    formatSeconds(s) {
      if (s >= 120) return `${Math.round(s / 60 * 10) / 10}分`;
      return `${Math.round(s * 10) / 10}秒`;
    },

    getStats() {
      return [
        { label: "validator総数(仮定)", value: TOTAL_VALIDATORS },
        { label: "委員会サイズ", value: `${this.committeeSize}人/スロット` },
        { label: "結合型: スロット時間", value: this.formatSeconds(this.coupledSlotSeconds()) },
        { label: "結合型: 確定時間", value: this.formatSeconds(this.coupledFinalitySeconds()) },
        { label: "分離型: スロット時間", value: this.formatSeconds(DECOUPLED_SLOT_SECONDS) },
        { label: "分離型: 確定時間", value: `${this.formatSeconds(DECOUPLED_FINALITY_SECONDS)} (委員会サイズと無関係)` },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;
      const params = ui.group("共通パラメータ");
      params.appendChild(ui.slider("委員会サイズ(人/スロット)", 8, 64, 8, this.committeeSize, (v) => { this.committeeSize = v; }));
      params.appendChild(ui.slider("再生速度", 0.2, 3.0, 0.2, this.timeScale, (v) => { this.timeScale = v; }));
      container.appendChild(params);
    },
  };

  P2P.scenes.compare = scene;
})();
