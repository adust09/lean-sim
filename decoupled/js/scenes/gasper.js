/*
 * gasper.js — Current Ethereum consensus (Gasper = LMD-GHOST + Casper FFG).
 *
 * Auto-running timeline: in every slot 1/SLOTS_PER_EPOCH of all validators
 * attests (the per-slot committee), so a full pass over the validator set
 * takes one epoch, and FFG justification/finalization takes 2 epochs.
 * This is the "coupled" baseline the decoupled design breaks apart.
 *
 * Reference: ethresear.ch "Unblocking faster finality with decoupled consensus".
 */
"use strict";

(function registerGasper() {
  const { util, draw, colors } = P2P;

  const SLOTS_PER_EPOCH = 8; // scaled down from mainnet's 32 for readability
  const REAL_SLOT_SECONDS = 12;
  const REAL_SLOTS_PER_EPOCH = 32;

  const C_FINALIZED = "#059669";
  const C_JUSTIFIED = "#0891b2";
  const C_PENDING = "#94a3b8";
  const C_ATTEST = "#d97706";
  const C_BLOCK = "#4b5b74";
  const C_EPOCH_LINE = "#7c3aed";

  const scene = {
    id: "gasper",
    title: "現行Ethereum (Gasper)",
    sectionRef: "Gasper: LMD-GHOST + Casper FFG",
    descriptionHTML: `
      <p><b>現行Ethereumのコンセンサス (Gasper)</b> では、ブロック生成と
      ファイナリティが<b>同じ投票パイプラインに結合</b>しています。</p>
      <ul>
        <li>毎スロット、全validatorの <b>1/32</b> (ここでは1/${SLOTS_PER_EPOCH}に縮小) が委員会として attestation を発行。</li>
        <li>全validatorが一巡するのに <b>1 epoch</b> かかる。</li>
        <li>Casper FFG は epoch境界チェックポイントに対し 2/3 の票で
        <span style="color:${C_JUSTIFIED}">正当化(J)</span>、連続する正当化で
        <span style="color:${C_FINALIZED}">確定(F)</span> → 最短でも <b>2 epoch ≈ 12.8分</b>。</li>
      </ul>
      <p><b>結合の問題:</b> スロットを速くするため委員会を小さくすると
      (1/32 → 1/64)、一巡に必要なスロット数が倍になり、ファイナリティは
      逆に遅くなる。参加率スライダーを 2/3 未満にすると正当化が止まることも確認できます。</p>`,

    width: 0, height: 0, rng: null,
    validatorCount: 64,
    participation: 1.0,
    slotVisualSeconds: 1.0,
    paused: false,
    slotTimer: 0,
    currentSlot: 0,
    attestedThisEpoch: 0,
    epochVotes: [], // per epoch: accumulated attesting validators
    checkpoints: [], // {epoch, status: pending|justified|finalized}
    lastFinalityLatencySlots: null,
    particles: [],
    attestedFlags: [],

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x9a59e51);
      this.reset();
    },

    resize(width, height) { this.width = width; this.height = height; },

    reset() {
      this.slotTimer = 0;
      this.currentSlot = 0;
      this.epochVotes = [0];
      this.checkpoints = [{ epoch: 0, status: "justified" }];
      this.lastFinalityLatencySlots = null;
      this.particles = [];
      this.attestedFlags = new Array(this.validatorCount).fill(false);
    },

    committeeSize() { return Math.floor(this.validatorCount / SLOTS_PER_EPOCH); },

    currentEpoch() { return Math.floor(this.currentSlot / SLOTS_PER_EPOCH); },

    update(dt) {
      if (!this.paused) {
        this.slotTimer += dt;
        if (this.slotTimer >= this.slotVisualSeconds) {
          this.slotTimer -= this.slotVisualSeconds;
          this.advanceSlot();
        }
      }
      const survivors = [];
      for (const p of this.particles) {
        p.t += dt / p.dur;
        if (p.t < 1) survivors.push(p);
      }
      this.particles = survivors;
    },

    advanceSlot() {
      const epoch = this.currentEpoch();
      const slotInEpoch = this.currentSlot % SLOTS_PER_EPOCH;
      this.runCommitteeAttestation(epoch, slotInEpoch);
      this.currentSlot++;
      if (this.currentSlot % SLOTS_PER_EPOCH === 0) this.closeEpoch(epoch);
    },

    runCommitteeAttestation(epoch, slotInEpoch) {
      const size = this.committeeSize();
      const start = slotInEpoch * size;
      let attesting = 0;
      for (let i = start; i < start + size && i < this.validatorCount; i++) {
        if (this.rng() < this.participation) {
          attesting++;
          this.attestedFlags[i] = true;
          this.spawnParticle(i);
        }
      }
      this.epochVotes[epoch] = (this.epochVotes[epoch] || 0) + attesting;
    },

    closeEpoch(closedEpoch) {
      const votes = this.epochVotes[closedEpoch] || 0;
      if (3 * votes >= 2 * this.validatorCount) {
        const cp = this.checkpoints.find((c) => c.epoch === closedEpoch);
        if (cp && cp.status === "pending") cp.status = "justified";
        const prev = this.checkpoints.find((c) => c.epoch === closedEpoch - 1);
        if (cp && cp.status === "justified" && prev && prev.status === "justified") {
          prev.status = "finalized";
          this.lastFinalityLatencySlots = this.currentSlot - prev.epoch * SLOTS_PER_EPOCH;
        }
      }
      this.checkpoints.push({ epoch: closedEpoch + 1, status: "pending" });
      this.epochVotes[closedEpoch + 1] = 0;
      this.attestedFlags = new Array(this.validatorCount).fill(false);
    },

    spawnParticle(validatorIndex) {
      const from = this.validatorPixel(validatorIndex);
      this.particles.push({ x0: from.x, y0: from.y, t: 0, dur: 0.5 + this.rng() * 0.3 });
    },

    /* ---------- layout ---------- */

    validatorPixel(index) {
      const cols = Math.ceil(this.validatorCount / 2);
      const areaW = this.width - 120;
      const cellW = areaW / cols;
      const col = index % cols;
      const row = Math.floor(index / cols);
      return { x: 60 + col * cellW + cellW / 2, y: 60 + row * 26 };
    },

    chainY() { return this.height * 0.55; },

    slotPixelX(slot) {
      const visible = this.visibleSlots();
      const first = Math.max(0, this.currentSlot - visible + 2);
      return 60 + (slot - first) * this.slotColumnW();
    },

    slotColumnW() { return Math.max(28, Math.floor((this.width - 120) / this.visibleSlots())); },

    visibleSlots() { return SLOTS_PER_EPOCH * 3; },

    /* ---------- render ---------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderValidators(ctx);
      this.renderParticles(ctx);
      this.renderChain(ctx);
      this.renderFinalityGauge(ctx);
    },

    renderValidators(ctx) {
      draw.label(ctx, `validator集合 (${this.validatorCount}人) — 今epochでattestation済み: オレンジ`,
        60, 30, colors.textDim, "11px ui-monospace,monospace", "left");
      const slotInEpoch = this.currentSlot % SLOTS_PER_EPOCH;
      const size = this.committeeSize();
      const commStart = slotInEpoch * size;
      for (let i = 0; i < this.validatorCount; i++) {
        const p = this.validatorPixel(i);
        const inCommittee = i >= commStart && i < commStart + size;
        const fill = this.attestedFlags[i] ? C_ATTEST : colors.grid;
        draw.disc(ctx, p.x, p.y, 7, fill, inCommittee ? colors.accent : colors.nodeStroke, inCommittee ? 2.5 : 1);
      }
      const firstCommitteePos = this.validatorPixel(Math.min(commStart, this.validatorCount - 1));
      draw.label(ctx, `← スロット${this.currentSlot}の委員会 (1/${SLOTS_PER_EPOCH})`,
        Math.min(firstCommitteePos.x + 20, this.width - 200), firstCommitteePos.y - 16,
        colors.accent, "10px ui-monospace,monospace", "left");
    },

    renderParticles(ctx) {
      const targetX = this.slotPixelX(this.currentSlot);
      const targetY = this.chainY();
      for (const p of this.particles) {
        const t = p.t * p.t * (3 - 2 * p.t);
        const x = util.lerp(p.x0, targetX, t);
        const y = util.lerp(p.y0, targetY, t);
        draw.disc(ctx, x, y, 3, C_ATTEST, null);
      }
    },

    renderChain(ctx) {
      const y = this.chainY();
      const visible = this.visibleSlots();
      const first = Math.max(0, this.currentSlot - visible + 2);
      const colW = this.slotColumnW();

      for (let slot = first; slot <= this.currentSlot; slot++) {
        const x = this.slotPixelX(slot);
        const isEpochStart = slot % SLOTS_PER_EPOCH === 0;
        if (isEpochStart) {
          draw.line(ctx, x - colW / 2 + 4, y - 70, x - colW / 2 + 4, y + 46, C_EPOCH_LINE + "55", 1, true);
          draw.label(ctx, `epoch ${slot / SLOTS_PER_EPOCH}`, x, y - 80, C_EPOCH_LINE, "10px ui-monospace,monospace");
        }
        if (slot > first) {
          draw.line(ctx, x - colW + 10, y, x - 10, y, colors.peerEdge, 2);
        }
        const cp = isEpochStart ? this.checkpoints.find((c) => c.epoch === slot / SLOTS_PER_EPOCH) : null;
        let fill = C_BLOCK;
        if (cp) fill = cp.status === "finalized" ? C_FINALIZED : cp.status === "justified" ? C_JUSTIFIED : C_PENDING;
        draw.disc(ctx, x, y, isEpochStart ? 13 : 8, fill, colors.nodeStroke, 1.5);
        if (cp) {
          const mark = cp.status === "finalized" ? "F" : cp.status === "justified" ? "J" : "";
          if (mark) draw.label(ctx, mark, x, y, "#ffffff", "bold 11px ui-monospace,monospace");
        }
      }

      const epoch = this.currentEpoch();
      const votes = this.epochVotes[epoch] || 0;
      const need = Math.ceil((2 * this.validatorCount) / 3);
      const barX = 60;
      const barY = y + 60;
      const barW = this.width - 180;
      ctx.fillStyle = colors.grid;
      ctx.fillRect(barX, barY, barW, 12);
      ctx.fillStyle = 3 * votes >= 2 * this.validatorCount ? C_JUSTIFIED : C_ATTEST;
      ctx.fillRect(barX, barY, barW * Math.min(1, votes / this.validatorCount), 12);
      const thresholdX = barX + barW * (need / this.validatorCount);
      draw.line(ctx, thresholdX, barY - 4, thresholdX, barY + 16, colors.text, 1.5);
      draw.label(ctx, `epoch ${epoch} のFFG票: ${votes}/${this.validatorCount} (閾値 2/3 = ${need})`,
        barX, barY + 28, colors.textDim, "11px ui-monospace,monospace", "left");
    },

    renderFinalityGauge(ctx) {
      const y = this.height - 46;
      const realSeconds = 2 * REAL_SLOTS_PER_EPOCH * REAL_SLOT_SECONDS;
      const latency = this.lastFinalityLatencySlots;
      draw.label(ctx,
        latency === null
          ? "確定 (F) はまだ発生していません — 最短で 2 epoch 必要"
          : `直近の確定遅延: ${latency} スロット (${latency / SLOTS_PER_EPOCH} epoch) — 実機換算 2 epoch ≈ ${Math.round(realSeconds / 60 * 10) / 10} 分`,
        60, y, latency === null ? colors.textDim : C_FINALIZED, "12px ui-monospace,monospace", "left");
      draw.label(ctx, "委員会サイズとファイナリティ速度が結合している点に注目",
        60, y + 18, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    getStats() {
      const epoch = this.currentEpoch();
      const finalized = this.checkpoints.filter((c) => c.status === "finalized");
      const lastFinal = finalized.length ? finalized[finalized.length - 1].epoch : null;
      return [
        { label: "現在スロット / epoch", value: `${this.currentSlot} / ${epoch}` },
        { label: "委員会サイズ", value: `${this.committeeSize()} (1/${SLOTS_PER_EPOCH})` },
        { label: "参加率", value: `${Math.round(this.participation * 100)}%` },
        { label: "最新確定epoch", value: lastFinal === null ? "—" : `epoch ${lastFinal}` },
        { label: "確定遅延", value: this.lastFinalityLatencySlots === null ? "—" : `${this.lastFinalityLatencySlots} スロット` },
        { label: "実機換算の確定時間", value: "≈ 12.8 分 (2 epoch × 32 slot × 12s)" },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;
      const sim = ui.group("シミュレーション");
      sim.appendChild(ui.button(this.paused ? "再開 ▶" : "一時停止 ⏸", () => { this.paused = !this.paused; }));
      sim.appendChild(ui.button("1スロット進める", () => this.advanceSlot(), "primary"));
      sim.appendChild(ui.slider("スロット速度(秒)", 0.2, 2.0, 0.2, this.slotVisualSeconds, (v) => { this.slotVisualSeconds = v; }));
      container.appendChild(sim);

      const params = ui.group("パラメータ");
      params.appendChild(ui.slider("参加率(%)", 40, 100, 5, 100, (v) => { this.participation = v / 100; }));
      params.appendChild(ui.slider("validator数", 32, 128, 32, this.validatorCount, (v) => {
        this.validatorCount = v;
        this.reset();
      }));
      container.appendChild(params);

      const resetControls = ui.group("リセット");
      resetControls.appendChild(ui.button("最初からやり直す", () => this.reset(), "danger"));
      container.appendChild(resetControls);
    },
  };

  P2P.scenes.gasper = scene;
})();
