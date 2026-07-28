/*
 * candidates.js — Candidate finality gadgets under consideration for the
 * decoupled/lean consensus design, raced side by side.
 *
 * Four representative families: 3SF (Ethereum's 3-slot finality), an
 * Alpenglow-style fast/slow-path protocol (80% one-round fast path, 60%
 * two-round slow path, 20% fault tolerance), a Minimmit/Kudzu-style n=5f+1
 * one-round protocol, and a Simplex-style streamlined 2/3 protocol.
 * Sliders set honest participation and adversary share; each lane animates
 * its voting rounds and shows whether/when it finalizes.
 *
 * References: consensus.ethereum.foundation/themes/fast-finality, 3SF paper
 * (arXiv:2411.00558), Alpenglow / Minimmit / Kudzu / Simplex protocol papers.
 */
"use strict";

(function registerCandidates() {
  const { draw, colors } = P2P;

  const C_OK = "#059669";
  const C_ROUND = "#0891b2";
  const C_FAIL = "#dc2626";
  const C_FAST = "#7c3aed";
  const C_BAR = "#d97706";

  const ROUND_SECONDS = 1.2; // visual duration of one network round (δ)

  // Each protocol decides finality from (honest, adversary) shares in [0,1].
  // rounds(): list of {label, threshold} evaluated in order with honest votes.
  const PROTOCOLS = [
    {
      id: "3sf",
      name: "3SF (3-Slot Finality)",
      tolerance: "f < n/3 (33%)",
      detail: "Ethereum向け提案。propose → 2/3投票で正当化 → 2/3投票で確定の3スロット。動的可用性・accountable safetyを維持。",
      rounds: [
        { label: "propose", threshold: 0 },
        { label: "vote₁ 正当化 ≥2/3", threshold: 2 / 3 },
        { label: "vote₂ 確定 ≥2/3", threshold: 2 / 3 },
      ],
      fastPath: null,
    },
    {
      id: "alpenglow",
      name: "Alpenglow系 (fast/slow path)",
      tolerance: "f < n/5 (20%)",
      detail: "Solana由来の2パス設計。80%集まれば1ラウンドで確定 (fast path)、だめでも60%×2ラウンドで確定 (slow path)。耐性を20%に下げて速度を得る。",
      rounds: [
        { label: "notar ≥60%", threshold: 0.6 },
        { label: "final ≥60%", threshold: 0.6 },
      ],
      fastPath: { label: "fast: 1ラウンド ≥80%", threshold: 0.8 },
    },
    {
      id: "minimmit",
      name: "Minimmit / Kudzu系 (n=5f+1)",
      tolerance: "f < n/5 (20%)",
      detail: "n=5f+1 の想定で、単一の投票ラウンドの ≥80% 票だけで確定できる最小構成。ビュー切替も簡素で、レイテンシは理論下限の2δに近い。",
      rounds: [
        { label: "vote 確定 ≥80%", threshold: 0.8 },
      ],
      fastPath: null,
    },
    {
      id: "simplex",
      name: "Simplex系 (streamlined 2/3)",
      tolerance: "f < n/3 (33%)",
      detail: "各高さで notarize(≥2/3) し、次の高さの進行が前の高さを確定する流線型設計。33%耐性を保ちつつ実装が単純。確定は実質2ラウンド。",
      rounds: [
        { label: "notarize ≥2/3", threshold: 2 / 3 },
        { label: "next-height 確定 ≥2/3", threshold: 2 / 3 },
      ],
      fastPath: null,
    },
  ];

  const scene = {
    id: "candidates",
    title: "候補アルゴリズム比較",
    sectionRef: "fast-finality 候補プロトコル",
    descriptionHTML: `
      <p>分離設計では、ファイナリティ・ゲジェットを<b>独立に選べる</b>ため、
      複数のBFT系プロトコルが候補として検討されています。ここでは代表的な
      4ファミリーを同一条件で「レース」させます。</p>
      <ul>
        <li><b>3SF:</b> 3ラウンド・2/3閾値・<b>33%耐性</b>。Ethereumの価値観
        (動的可用性、accountable safety) を最も保守。</li>
        <li><b>Alpenglow系:</b> ≥80%で1ラウンド確定のfast path + ≥60%×2の
        slow path。<b>20%耐性</b>に下げて速度を取る。</li>
        <li><b>Minimmit/Kudzu系:</b> n=5f+1 前提の単一ラウンド確定 (≥80%)。
        最速だが同じく<b>20%耐性</b>。</li>
        <li><b>Simplex系:</b> notarize→次高さで確定の流線型。<b>33%耐性</b>で
        実質2ラウンド。</li>
      </ul>
      <p><b>操作:</b> 「敵対者の割合」と「正直ノードのオフライン率」を動かして
      レースを再実行。敵対者が20%を超えると 5f+1 系が
      <span style="color:${C_FAIL}">安全性喪失</span>になる一方、2/3系は33%まで
      耐えることが確認できます。速度と耐性のトレードオフが選定論点です。</p>`,

    width: 0, height: 0,
    adversaryPct: 10,
    offlinePct: 0,
    raceTime: 0,
    running: true,
    results: [],

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.restartRace();
    },

    resize(width, height) { this.width = width; this.height = height; },

    honestShare() { return Math.max(0, 1 - this.adversaryPct / 100 - (1 - this.adversaryPct / 100) * (this.offlinePct / 100)); },

    restartRace() {
      this.raceTime = 0;
      this.running = true;
      const honest = this.honestShare();
      const adversary = this.adversaryPct / 100;
      this.results = PROTOCOLS.map((proto) => this.evaluateProtocol(proto, honest, adversary));
    },

    evaluateProtocol(proto, honest, adversary) {
      // Safety: a 2/3-quorum protocol loses accountable safety at ≥1/3
      // adversary; an 80%-quorum (5f+1) protocol at ≥1/5.
      const usesFifth = proto.rounds.some((r) => r.threshold >= 0.8) || proto.fastPath !== null;
      const safetyBound = usesFifth ? 0.2 : 1 / 3;
      if (adversary >= safetyBound) {
        return { proto, outcome: "unsafe", roundsUsed: null, path: null };
      }
      // Adversary withholds votes (worst case for liveness): only honest count.
      if (proto.fastPath && honest >= proto.fastPath.threshold) {
        return { proto, outcome: "final", roundsUsed: 1, path: "fast" };
      }
      for (const round of proto.rounds) {
        if (honest < round.threshold) {
          return { proto, outcome: "stall", roundsUsed: null, path: null, stallAt: round.label };
        }
      }
      return { proto, outcome: "final", roundsUsed: proto.rounds.length, path: proto.fastPath ? "slow" : "normal" };
    },

    update(dt) {
      if (this.running) this.raceTime += dt;
      const maxRounds = Math.max(...PROTOCOLS.map((p) => p.rounds.length)) + 1;
      if (this.raceTime > maxRounds * ROUND_SECONDS + 1.5) this.running = false;
    },

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      draw.label(ctx, `ファイナリティ・レース — 敵対者 ${this.adversaryPct}% / オフライン ${this.offlinePct}% / 有効票 ${Math.round(this.honestShare() * 100)}%`,
        60, 28, colors.text, "bold 12px ui-monospace,monospace", "left");

      const laneTop = 56;
      const laneH = (this.height - laneTop - 30) / PROTOCOLS.length;
      this.results.forEach((result, i) => {
        this.renderLane(ctx, laneTop + i * laneH, laneH, result);
      });
    },

    renderLane(ctx, y, laneH, result) {
      const proto = result.proto;
      const x0 = 60;
      draw.label(ctx, proto.name, x0, y + 12, colors.text, "bold 12px ui-monospace,monospace", "left");
      draw.label(ctx, `耐性: ${proto.tolerance}`, this.width - 80, y + 12, colors.textDim, "10px ui-monospace,monospace", "right");

      const roundW = 130;
      const boxY = y + 26;
      const boxH = Math.min(44, laneH - 46);
      const honest = this.honestShare();

      const roundList = result.path === "fast"
        ? [proto.fastPath]
        : proto.rounds;

      roundList.forEach((round, ri) => {
        const rx = x0 + ri * (roundW + 16);
        const roundStart = ri * ROUND_SECONDS;
        const progress = Math.max(0, Math.min(1, (this.raceTime - roundStart) / ROUND_SECONDS));
        const reached = honest >= round.threshold;
        const active = result.outcome !== "unsafe" && progress > 0 && (ri === 0 || honest >= roundList[ri - 1].threshold);

        ctx.fillStyle = colors.panel;
        ctx.strokeStyle = result.path === "fast" ? C_FAST : colors.grid;
        ctx.lineWidth = 1.5;
        draw.roundedRect(ctx, rx, boxY, roundW, boxH, 6);
        ctx.fill();
        ctx.stroke();

        if (active) {
          const fillLevel = Math.min(progress * honest, honest);
          ctx.fillStyle = (reached ? C_ROUND : C_BAR) + "cc";
          ctx.fillRect(rx + 4, boxY + boxH - 12, (roundW - 8) * Math.min(1, fillLevel), 8);
          if (round.threshold > 0) {
            const tx = rx + 4 + (roundW - 8) * round.threshold;
            draw.line(ctx, tx, boxY + boxH - 16, tx, boxY + boxH - 2, colors.text, 1.5);
          }
        }
        draw.label(ctx, round.label, rx + roundW / 2, boxY + 12, colors.textDim, "9px ui-monospace,monospace");

        if (ri < roundList.length - 1) {
          draw.arrow(ctx, rx + roundW + 2, boxY + boxH / 2, rx + roundW + 14, boxY + boxH / 2, colors.peerEdge, 1.5);
        }
      });

      this.renderOutcome(ctx, x0 + roundList.length * (roundW + 16) + 8, boxY + boxH / 2, result, roundList.length);
      draw.label(ctx, proto.detail, x0, boxY + boxH + 14, colors.textDim, "9px ui-monospace,monospace", "left");
    },

    renderOutcome(ctx, x, y, result, roundCount) {
      const done = this.raceTime >= roundCount * ROUND_SECONDS;
      if (result.outcome === "unsafe") {
        draw.label(ctx, "⚠ 安全性喪失 (敵対者が耐性超過)", x, y, C_FAIL, "bold 11px ui-monospace,monospace", "left");
        return;
      }
      if (result.outcome === "stall") {
        if (done) draw.label(ctx, `停止: ${result.stallAt} に届かず`, x, y, C_FAIL, "bold 11px ui-monospace,monospace", "left");
        return;
      }
      if (done) {
        const pathNote = result.path === "fast" ? " (fast path!)" : result.path === "slow" ? " (slow path)" : "";
        draw.disc(ctx, x + 6, y, 8, C_OK, null);
        draw.label(ctx, `確定: ${result.roundsUsed}δ${pathNote}`, x + 20, y, C_OK, "bold 11px ui-monospace,monospace", "left");
      }
    },

    getStats() {
      const rows = [
        { label: "敵対者 / オフライン", value: `${this.adversaryPct}% / ${this.offlinePct}%` },
        { label: "有効票(正直・オンライン)", value: `${Math.round(this.honestShare() * 100)}%` },
      ];
      for (const r of this.results) {
        const value = r.outcome === "unsafe" ? "安全性喪失"
          : r.outcome === "stall" ? "停止 (liveness喪失)"
          : `${r.roundsUsed}δ で確定${r.path === "fast" ? " (fast)" : ""}`;
        rows.push({ label: r.proto.name.split(" ")[0], value });
      }
      return rows;
    },

    buildControls(container) {
      const ui = P2P.ui;
      const threat = ui.group("脅威モデル");
      threat.appendChild(ui.slider("敵対者の割合(%)", 0, 40, 5, this.adversaryPct, (v) => { this.adversaryPct = v; this.restartRace(); }));
      threat.appendChild(ui.slider("正直ノードのオフライン率(%)", 0, 50, 5, this.offlinePct, (v) => { this.offlinePct = v; this.restartRace(); }));
      container.appendChild(threat);

      const race = ui.group("レース");
      race.appendChild(ui.button("レースを再実行 ▶", () => this.restartRace(), "primary"));
      container.appendChild(race);
    },
  };

  P2P.scenes.candidates = scene;
})();
