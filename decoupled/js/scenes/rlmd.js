/*
 * rlmd.js — RLMD-GHOST (arXiv:2302.11326): the eta-expiry fork-choice spectrum.
 *
 * RLMD-GHOST generalizes the fork-choice filter with a single tunable
 * parameter eta (the vote-expiry window): eta=1 collapses to Goldfish
 * (eprint 2022/1171), eta=infinity recovers LMD-GHOST (no subsampling, no
 * committees — every validator votes every slot, matching this simulator).
 *
 * Filter pipeline run every slot:
 *   FILeq   drop equivocating validators (double votes)
 *   FILeta  drop votes older than eta slots (age = current slot - vote slot)
 *   FILlmd  keep only each validator's single latest message
 *   GHOST   walk the tree picking the heaviest child at each step
 *
 * Properties from the paper: eta-1 slots of asynchrony resilience (old,
 * still-unexpired honest votes keep the honest chain heaviest even if
 * delivery stalls for a while), but larger eta widens the window in which a
 * stale-but-unexpired vote can be redirected/exploited once its owner has
 * gone quiet — the dynamic-availability tradeoff the "sleep experiment"
 * scenario below visualizes. This candidate is the ChMaj stabilization
 * gadget in the Lean Consensus 3-layer plan (a close relative of Majorum).
 */
"use strict";

(function registerRlmd() {
  const { util, draw, colors } = P2P;
  const { protocol } = P2P.decoupledModel;
  const { palette } = protocol;

  const ETA_VALUES = [1, 2, 4, 8, 32, Infinity];
  const ETA_LABELS = ["1 (Goldfish相当)", "2", "4", "8", "32", "∞ (LMD-GHOST)"];
  const DEFAULT_ETA_INDEX = 3; // eta = 8

  const PHASE_NAMES = ["提案", "投票", "マージ"];
  const PHASE_TIMES = ["0", "Δ", "2Δ"]; // start time of each phase within the slot
  const DELTA_MIN = P2P.decoupledModel.DELTA_BOUND_MIN;
  const DELTA_MAX = P2P.decoupledModel.DELTA_BOUND_MAX;
  const DELTA_STEP = P2P.decoupledModel.DELTA_BOUND_STEP;
  // History window kept in memory; must exceed the largest finite eta (32)
  // plus the longest async-scenario span so pruning never drops a live vote target.
  const PRUNE_KEEP_SLOTS = 48;

  const BLOCK_RADIUS = 14;
  const SLOT_COLUMN_WIDTH = 64;
  const TREE_LEFT_MARGIN = 46;
  const LEGEND_WIDTH = 180;
  // Chain-family layout grammar (see goldfish.js): validator layer on top,
  // phase timeline bar below it, slot-column block tree below that.
  const LEDGER_TOP = 8, LEDGER_HEIGHT = 96;
  const PHASE_BAR_GAP = 10, PHASE_BAR_HEIGHT = 26;
  const TREE_LABEL_GAP = 34; // room for the slot-number row above the tree
  const BANNER_HEIGHT = 32;

  const C_CANONICAL = palette.canonical, C_FORK = palette.fork;
  const C_BLOCK_DEFAULT = "#94a3b8", C_GENESIS = palette.finalized;
  const C_HONEST_VOTE = palette.propose, C_ADV_VOTE = palette.byzantine;
  const C_EXPIRED = palette.expired;
  const C_SLEEP = "#9ca3af"; // dim grey for sleeping validators
  const C_EXPLOIT = palette.byzantine;
  const C_BANNER_OK = "#059669", C_BANNER_BAD = "#dc2626", C_BANNER_NEUTRAL = "#5c6a80";

  function visibleSlotCount(width) {
    return Math.max(3, Math.floor((width - TREE_LEFT_MARGIN - LEGEND_WIDTH) / SLOT_COLUMN_WIDTH));
  }

  const scene = {
    id: "rlmd",
    title: "RLMD-GHOST（η期限切れスペクトル）",
    sectionRef: "RLMD-GHOST (arXiv:2302.11326)",
    descriptionHTML: `
      <p><b>RLMD-GHOST</b> (arXiv:2302.11326) は Goldfish と LMD-GHOST を1本の
      パラメータ <b>η（期限切れ窓）</b>で統一するフォーク選択則。η=1 は Goldfish 相当、
      η=∞ は（サブサンプリング無しの）LMD-GHOST 相当になる。このシミュレータは
      全 validator が毎スロット投票する（委員会サブサンプリング無し）安定化ガジェット
      候補としての姿を再現する。</p>
      <p><b>フィルタパイプライン（毎スロット）:</b></p>
      <ul>
        <li>① <b>等価票除外</b> (FILeq) — 二重投票 (equivocation) した validator を除外</li>
        <li>② <b>η失効</b> (FILη-exp) — age = 現在スロット − 投票スロット ≥ η の票を除外</li>
        <li>③ <b>最新票のみ</b> (FILlmd) — validator ごとに最新の1票だけを残す</li>
        <li>④ <b>GHOST</b> — 残った票の重みでツリーを辿りヘッドを決定</li>
      </ul>
      <p><b>トレードオフ:</b> η が大きいほど最大 <b>η−1 スロット</b>の非同期に耐えられる
      （票の到着が一時的に遅れても、まだ失効していない票がチェーンを守る）。一方で
      <b>η を大きくしすぎると動的可用性が弱まる</b> —— スリープしていた validator の
      古い（しかしまだ失効していない）票を後から悪用・再利用されるリスクの窓が
      長くなる（<b>τ&lt;η の罠</b>）。LMD-GHOST は非同期耐性満点だが動的可用性ゼロ、
      Goldfish は動的可用性満点だが非同期耐性ゼロ、RLMD-GHOST は η でその中間を
      チューニングできる。</p>
      <p><b>上部の投票台帳:</b> validator 1人につき1セル。色が濃いほど新しい票、
      薄いほど古い票。ハッチ柄＝η失効済み（フォーク選択に数えられない）。
      灰色＝スリープ中、赤枠＝悪用された票、×＝equivocator として除外。</p>
      <p><b>位置づけ:</b> Lean Consensus の3層構想では <b>ChMaj</b>（安定化ガジェット）の
      候補で、Majorum の近縁にあたる。</p>
      <p><b>比較:</b> Goldfish（委員会+1スロット失効）の非同期脆弱性を、全員投票+η失効で
      埋める安定化ガジェット候補。ηを上げるほど非同期に強く、動的可用性は弱くなる。
      BFT系（Simplex/Minimmit）と違い参加率が下がっても止まらない。</p>
      <p><b>操作:</b> η スライダーで期限窓を変え、「非同期を発生させる」や
      「スリープさせる」→「この票を悪用させる」でηごとの挙動の違いを比較できる。</p>
      <p><b>色凡例:</b><br>
      <span style="color:#36d399">■</span> ジェネシス &nbsp;
      <span style="color:#2563eb">■</span> 正規チェーン (canonical) &nbsp;
      <span style="color:#f87171">■</span> フォーク枝 &nbsp;
      <span style="color:#059669">●</span> シナリオ成功(耐えた/悪用失敗) &nbsp;
      <span style="color:#dc2626">●</span> シナリオ失敗(reorg/悪用成功)</p>`,

    width: 0, height: 0, rng: null,

    n: protocol.N_CHAIN, etaIndex: DEFAULT_ETA_INDEX, adversaryFraction: 0.2, deltaBound: protocol.DELTA_BOUND,
    validators: [],
    blocks: [], nextBlockId: 0, blockIndex: null, rootId: 0,
    currentSlot: 0, phase: 0, phaseElapsed: 0,
    canonicalHeadId: 0, previousCanonicalHeadId: 0, canonicalSet: null, weightMap: null,
    scrollSlotOffset: 0, reorgCount: 0,
    asyncKSlots: 2, asyncScenario: null,
    sleepFraction: 0.6,
    lastOutcome: { text: "シナリオ未実行", kind: "neutral" },
    honestTipId: 0, hoveredBlockId: null,
    isPaused: false, speed: 1,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x511d9a);
      this.resetSim();
    },

    resize(width, height) {
      this.width = width;
      this.height = height;
    },

    /* ---------------------------- setup ---------------------------- */

    resetSim() {
      this.blocks = [];
      this.blockIndex = new Map();
      this.nextBlockId = 0;
      const genesis = this.pushBlock(0, null, false, 0.5);
      this.rootId = genesis.id;
      this.currentSlot = 0;
      this.phase = 0;
      this.phaseElapsed = 0;
      this.scrollSlotOffset = 0;
      this.reorgCount = 0;
      this.canonicalHeadId = genesis.id;
      this.previousCanonicalHeadId = genesis.id;
      this.honestTipId = genesis.id;
      this.hoveredBlockId = null;
      this.asyncScenario = { active: false, remaining: 0, adversaryTipId: null, adversaryRootId: null };
      this.lastOutcome = { text: "シナリオ未実行", kind: "neutral" };
      this.buildValidators();
      this.weightMap = new Map([[genesis.id, this.n]]);
      this.canonicalSet = new Set([genesis.id]);
    },

    buildValidators() {
      this.validators = [];
      for (let i = 0; i < this.n; i++) {
        this.validators.push({
          id: i, isAdversary: false, isSleeping: false, isExploited: false, isEquivocator: false,
          voteBlockId: 0, voteSlot: 0,
        });
      }
      this.applyAdversaryFraction();
    },

    setValidatorCount(count) {
      this.n = util.clamp(Math.round(count), 8, 100);
      this.resetSim();
    },

    setAdversaryFraction(fraction) {
      this.adversaryFraction = util.clamp(fraction, 0, 0.45);
      this.applyAdversaryFraction();
    },

    setDelta(seconds) {
      this.deltaBound = util.clamp(seconds, DELTA_MIN, DELTA_MAX);
    },

    applyAdversaryFraction() {
      const adversaryCount = Math.round(this.n * this.adversaryFraction);
      for (const v of this.validators) v.isAdversary = v.id < adversaryCount;
    },

    etaValue() { return ETA_VALUES[this.etaIndex]; },
    etaLabel() { return ETA_LABELS[this.etaIndex]; },

    pushBlock(slot, parentId, isFork, layoutY) {
      const block = { id: this.nextBlockId++, slot, parentId, isFork, layoutY };
      this.blocks.push(block);
      this.blockIndex.set(block.id, block);
      return block;
    },

    blockById(id) {
      return this.blockIndex.get(id) || null;
    },

    /* -------------------------- slot cadence -------------------------- */

    update(dt) {
      if (this.isPaused) return;
      this.phaseElapsed += dt * this.speed;
      let guard = 0;
      while (this.phaseElapsed >= this.deltaBound && guard < 10) {
        this.phaseElapsed -= this.deltaBound;
        this.advancePhase();
        guard++;
      }
    },

    advancePhase() {
      if (this.phase === 0) { this.voteSlot(); this.phase = 1; return; }
      if (this.phase === 1) { this.mergeSlot(); this.phase = 2; return; }
      this.currentSlot++;
      this.proposeSlot();
      this.phase = 0;
    },

    advanceFullSlot() {
      for (let i = 0; i < 3; i++) this.advancePhase();
      this.phaseElapsed = 0;
    },

    proposeSlot() {
      const parent = this.blockById(this.honestTipId);
      const honestBlock = this.pushBlock(this.currentSlot, parent.id, false, 0.5);
      this.honestTipId = honestBlock.id;
      if (this.asyncScenario.active) this.extendAdversaryFork();
      this.maybeScroll();
    },

    extendAdversaryFork() {
      const advBlock = this.pushBlock(this.currentSlot, this.asyncScenario.adversaryTipId, true, 0.82);
      this.asyncScenario.adversaryTipId = advBlock.id;
    },

    maybeScroll() {
      const maxVisible = visibleSlotCount(this.width);
      if (this.currentSlot >= this.scrollSlotOffset + maxVisible) {
        this.scrollSlotOffset = this.currentSlot - maxVisible + 1;
      }
    },

    voteSlot() {
      const advTipId = this.asyncScenario.active ? this.asyncScenario.adversaryTipId : null;
      for (const v of this.validators) {
        if (v.isSleeping) continue;
        if (this.asyncScenario.active && this.asyncScenario.remaining > 0) {
          if (v.isAdversary) { v.voteBlockId = advTipId; v.voteSlot = this.currentSlot; }
          continue; // honest validators frozen (delayed delivery) during the async window
        }
        v.voteBlockId = this.honestTipId;
        v.voteSlot = this.currentSlot;
      }
    },

    mergeSlot() {
      this.applyForkChoiceResult(this.computeForkChoice());
      this.resolveAsyncScenario();
      this.pruneOldBlocks();
    },

    /**
     * Keep memory and per-slot fork-choice cost flat over long runs: collapse
     * history older than PRUNE_KEEP_SLOTS into a new canonical root. The window
     * comfortably exceeds the largest finite eta (32) plus the longest async
     * scenario, so no unexpired finite-eta vote ever references a pruned block.
     * Stale votes on pruned forks (eta = infinity only) are remapped to the new
     * root, where they no longer influence any child choice in the GHOST walk.
     */
    pruneOldBlocks() {
      const cutoffSlot = this.currentSlot - PRUNE_KEEP_SLOTS;
      let newRoot = this.blockById(this.rootId);
      if (!newRoot || cutoffSlot <= newRoot.slot) return;
      for (const block of this.blocks) {
        if (this.canonicalSet.has(block.id) && block.slot <= cutoffSlot && block.slot > newRoot.slot) {
          newRoot = block;
        }
      }
      if (newRoot.id === this.rootId) return;
      const removed = new Set();
      const kept = [];
      for (const block of this.blocks) {
        if (block.id === newRoot.id || block.slot > newRoot.slot) kept.push(block);
        else removed.add(block.id);
      }
      for (const block of kept) {
        if (block.parentId !== null && removed.has(block.parentId)) block.parentId = newRoot.id;
      }
      newRoot.parentId = null;
      this.blocks = kept;
      this.blockIndex = new Map(kept.map((b) => [b.id, b]));
      this.rootId = newRoot.id;
      for (const v of this.validators) {
        if (removed.has(v.voteBlockId)) v.voteBlockId = newRoot.id;
      }
      if (removed.has(this.asyncScenario.adversaryRootId)) this.asyncScenario.adversaryRootId = newRoot.id;
      if (removed.has(this.asyncScenario.adversaryTipId)) this.asyncScenario.adversaryTipId = newRoot.id;
      if (removed.has(this.hoveredBlockId)) this.hoveredBlockId = null;
    },

    applyForkChoiceResult(result) {
      this.weightMap = result.weightMap;
      this.previousCanonicalHeadId = this.canonicalHeadId;
      this.canonicalHeadId = result.headId;
      this.canonicalSet = result.canonicalSet;
      if (!result.canonicalSet.has(this.previousCanonicalHeadId)) this.reorgCount++;
    },

    /* ------------------------- fork choice ------------------------- */

    computeForkChoice() {
      const eta = this.etaValue();
      const directVotes = new Map();
      for (const v of this.validators) {
        if (v.isEquivocator) continue;
        const age = this.currentSlot - v.voteSlot;
        if (eta !== Infinity && age >= eta) continue;
        directVotes.set(v.voteBlockId, (directVotes.get(v.voteBlockId) || 0) + 1);
      }
      const childrenMap = this.buildChildrenMap();
      const weightMap = this.accumulateWeights(childrenMap, directVotes);
      const path = this.walkGhost(this.rootId, childrenMap, weightMap);
      return { weightMap, headId: path[path.length - 1], canonicalSet: new Set(path) };
    },

    buildChildrenMap() {
      const map = new Map();
      for (const block of this.blocks) {
        if (block.parentId === null) continue;
        if (!map.has(block.parentId)) map.set(block.parentId, []);
        map.get(block.parentId).push(block.id);
      }
      return map;
    },

    /** Iterative post-order accumulation (blocks are inserted parent-before-child). */
    accumulateWeights(childrenMap, directVotes) {
      const weightMap = new Map();
      for (let i = this.blocks.length - 1; i >= 0; i--) {
        const block = this.blocks[i];
        const children = childrenMap.get(block.id) || [];
        let total = directVotes.get(block.id) || 0;
        for (const childId of children) total += weightMap.get(childId) || 0;
        weightMap.set(block.id, total);
      }
      return weightMap;
    },

    walkGhost(rootId, childrenMap, weightMap) {
      const path = [rootId];
      let current = rootId;
      for (;;) {
        const children = childrenMap.get(current) || [];
        if (!children.length) break;
        current = children.reduce((best, id) =>
          (weightMap.get(id) || 0) > (weightMap.get(best) || 0) ? id : best, children[0]);
        path.push(current);
      }
      return path;
    },

    /* --------------------------- scenarios --------------------------- */

    createForkBranch() {
      const parent = this.blockById(this.honestTipId);
      const branchParentId = parent.parentId !== null ? parent.parentId : parent.id;
      return this.pushBlock(this.currentSlot, branchParentId, true, 0.82);
    },

    triggerAsyncScenario() {
      if (this.asyncScenario.active) return;
      const forkRoot = this.createForkBranch();
      this.snapshotHonestVotes(); // fresh honest vote right before the freeze starts,
      // so k slots of freeze reliably ages it by exactly k (avoids a stale/never-cast
      // default vote skewing the very first trigger of a fresh simulation).
      this.asyncScenario = {
        active: true, remaining: this.asyncKSlots,
        adversaryRootId: forkRoot.id, adversaryTipId: forkRoot.id,
      };
      this.lastOutcome = { text: `非同期シナリオ実行中… (k=${this.asyncKSlots}, η=${this.etaLabel()})`, kind: "neutral" };
    },

    snapshotHonestVotes() {
      for (const v of this.validators) {
        if (v.isAdversary) continue;
        v.voteBlockId = this.honestTipId;
        v.voteSlot = this.currentSlot;
      }
    },

    resolveAsyncScenario() {
      if (!this.asyncScenario.active) return;
      this.asyncScenario.remaining--;
      if (this.asyncScenario.remaining > 0) return;
      this.asyncScenario.active = false;
      const wentAdversary = this.canonicalSet.has(this.asyncScenario.adversaryRootId);
      this.lastOutcome = wentAdversary
        ? { text: `reorg発生: k=${this.asyncKSlots} ≥ η=${this.etaLabel()} で票が失効し攻撃側が勝った`, kind: "bad" }
        : { text: `耐えた: 未失効の票が守った (k=${this.asyncKSlots} ≤ η−1)`, kind: "good" };
    },

    triggerSleep() {
      const count = Math.round(this.n * this.sleepFraction);
      const candidates = this.validators.filter((v) => !v.isSleeping);
      util.shuffleInPlace(this.rng, candidates);
      for (const v of candidates.slice(0, count)) v.isSleeping = true;
      this.lastOutcome = { text: `${count}名を眠らせました。票は凍結され経過スロットが積み上がります`, kind: "neutral" };
    },

    attemptExploit() {
      const sleepers = this.validators.filter((v) => v.isSleeping);
      if (!sleepers.length) {
        this.lastOutcome = { text: "眠っている validator がいません。先にスリープさせてください", kind: "neutral" };
        return;
      }
      const forkRoot = this.createForkBranch();
      const redirected = this.redirectSleepers(sleepers, forkRoot.id);
      this.applyForkChoiceResult(this.computeForkChoice());
      const succeeded = this.canonicalSet.has(forkRoot.id);
      this.lastOutcome = succeeded
        ? { text: `悪用成功: ηが大きいほど眠った票(${redirected}件)が悪用可能`, kind: "bad" }
        : { text: "悪用失敗: 期限切れの票は使われない (ηが小さいと安全)", kind: "good" };
    },

    redirectSleepers(sleepers, forkRootId) {
      let redirected = 0;
      for (const v of sleepers) {
        if (v.isAdversary) { v.isEquivocator = true; continue; }
        v.voteBlockId = forkRootId;
        v.isExploited = true;
        redirected++;
      }
      return redirected;
    },

    resetScenarios() {
      for (const v of this.validators) {
        v.isSleeping = false;
        v.isExploited = false;
        v.isEquivocator = false;
      }
      this.asyncScenario = { active: false, remaining: 0, adversaryTipId: null, adversaryRootId: null };
      this.lastOutcome = { text: "シナリオをリセットしました", kind: "neutral" };
    },

    /* --------------------------- layout --------------------------- */

    phaseBarTop() { return LEDGER_TOP + LEDGER_HEIGHT + PHASE_BAR_GAP; },
    treeAreaTop() { return this.phaseBarTop() + PHASE_BAR_HEIGHT + TREE_LABEL_GAP; },
    treeAreaBottom() { return this.height - BANNER_HEIGHT - 8; },
    treeAreaHeight() { return Math.max(1, this.treeAreaBottom() - this.treeAreaTop()); },

    slotToPixelX(slot) {
      return TREE_LEFT_MARGIN + (slot - this.scrollSlotOffset) * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
    },

    blockPixelY(block) {
      return this.treeAreaTop() + block.layoutY * this.treeAreaHeight();
    },

    blockPixelPosition(block) {
      return { x: this.slotToPixelX(block.slot), y: this.blockPixelY(block) };
    },

    isSlotVisible(slot) {
      const maxVisible = visibleSlotCount(this.width);
      return slot >= this.scrollSlotOffset && slot < this.scrollSlotOffset + maxVisible;
    },

    blockAt(pixelX, pixelY) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot)) continue;
        const pos = this.blockPixelPosition(block);
        if (util.distance(pixelX, pixelY, pos.x, pos.y) <= BLOCK_RADIUS + 6) return block;
      }
      return null;
    },

    /* --------------------------- rendering --------------------------- */

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      this.renderLedger(ctx);
      this.renderPhaseBar(ctx);
      this.renderSlotColumns(ctx);
      this.renderBlockEdges(ctx);
      this.renderBlocks(ctx);
      this.renderSlotLabels(ctx);
      this.renderLegend(ctx);
      this.renderBanner(ctx);
    },

    renderPhaseBar(ctx) {
      const slotDuration = this.deltaBound * 3;
      const elapsedInSlot = this.phase * this.deltaBound + this.phaseElapsed;
      protocol.drawPhaseBar(ctx, {
        barLeft: TREE_LEFT_MARGIN,
        barTop: this.phaseBarTop(),
        barWidth: this.width - TREE_LEFT_MARGIN - LEGEND_WIDTH - 8,
        barHeight: PHASE_BAR_HEIGHT,
        phaseNames: PHASE_NAMES,
        phaseTimes: PHASE_TIMES,
        activeIndex: this.phase,
        progress: elapsedInSlot / slotDuration,
        titleLabel: `スロット ${this.currentSlot} ・ Δ=${this.deltaBound.toFixed(1)}秒 (1スロット=${slotDuration.toFixed(1)}秒)`,
      });
    },

    renderSlotColumns(ctx) {
      const maxVisible = visibleSlotCount(this.width);
      const top = this.treeAreaTop();
      const bottom = this.treeAreaBottom();
      for (let slotIndex = 0; slotIndex < maxVisible; slotIndex++) {
        const slot = this.scrollSlotOffset + slotIndex;
        const columnX = TREE_LEFT_MARGIN + slotIndex * SLOT_COLUMN_WIDTH;
        if (slotIndex % 2 === 0) {
          ctx.fillStyle = colors.panel;
          ctx.fillRect(columnX, top, SLOT_COLUMN_WIDTH, bottom - top);
        }
        if (slot !== this.currentSlot) continue;
        ctx.save();
        ctx.strokeStyle = colors.accent + "33";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(columnX + 1, top, SLOT_COLUMN_WIDTH - 2, bottom - top - 2);
        ctx.restore();
      }
    },

    renderSlotLabels(ctx) {
      const maxVisible = visibleSlotCount(this.width);
      const y = this.treeAreaTop() - 16;
      for (let slotIndex = 0; slotIndex < maxVisible; slotIndex++) {
        const slot = this.scrollSlotOffset + slotIndex;
        const x = TREE_LEFT_MARGIN + slotIndex * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
        const isCurrent = slot === this.currentSlot;
        draw.label(ctx, String(slot), x, y, isCurrent ? colors.accent : colors.textDim,
          isCurrent ? "bold 10px ui-monospace,monospace" : "10px ui-monospace,monospace");
      }
    },

    renderBlockEdges(ctx) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot) || block.parentId === null) continue;
        const parent = this.blockById(block.parentId);
        if (!parent) continue;
        const pos = this.blockPixelPosition(block);
        const parentPos = this.blockPixelPosition(parent);
        const color = block.isFork ? C_FORK + "99" : colors.peerEdge;
        draw.line(ctx, parentPos.x, parentPos.y, pos.x, pos.y, color, block.isFork ? 1.5 : 2, block.isFork);
      }
    },

    renderBlocks(ctx) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot)) continue;
        this.renderOneBlock(ctx, block);
      }
    },

    renderOneBlock(ctx, block) {
      const pos = this.blockPixelPosition(block);
      const isCanonical = this.canonicalSet && this.canonicalSet.has(block.id);
      const isHead = block.id === this.canonicalHeadId;
      let fill = C_BLOCK_DEFAULT;
      if (block.parentId === null) fill = C_GENESIS;
      else if (isCanonical) fill = C_CANONICAL;
      else if (block.isFork) fill = C_FORK;
      draw.disc(ctx, pos.x, pos.y, BLOCK_RADIUS, fill, colors.nodeStroke, 1.5);
      if (isHead) {
        ctx.save();
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 2;
        ctx.strokeRect(pos.x - BLOCK_RADIUS - 5, pos.y - BLOCK_RADIUS - 5, (BLOCK_RADIUS + 5) * 2, (BLOCK_RADIUS + 5) * 2);
        ctx.restore();
      }
      if (block.id === this.hoveredBlockId) draw.glow(ctx, pos.x, pos.y, BLOCK_RADIUS * 2, colors.accent);
      const weight = (this.weightMap && this.weightMap.get(block.id)) || 0;
      draw.label(ctx, String(weight), pos.x, pos.y, "#ffffff", "bold 10px ui-monospace,monospace");
    },

    renderLegend(ctx) {
      const legendX = this.width - LEGEND_WIDTH + 8;
      let y = this.treeAreaTop() + 6;
      const line = (text, color) => {
        draw.label(ctx, text, legendX, y, color || colors.textDim, "10px ui-monospace,monospace", "left");
        y += 15;
      };
      line(`η = ${this.etaLabel()}`, colors.accent);
      line("● 正規チェーン (canonical)", C_CANONICAL);
      line("● フォーク枝", C_FORK);
      line("● ジェネシス", C_GENESIS);
      line("数字 = subtree の重み(票数)");
      line("台帳: 濃い■=新しい票");
      line("　ハッチ■=失効した票");
      line("　灰色■=スリープ中", C_SLEEP);
      line("　赤枠=悪用された票", C_EXPLOIT);
      line("　×=equivocator(除外)");
    },

    renderLedger(ctx) {
      const top = LEDGER_TOP;
      const left = TREE_LEFT_MARGIN - 20;
      const right = this.width - 16;
      draw.label(ctx, `投票台帳（validator ${this.n}人・セル色の濃さ=age、ハッチ=η失効）`, left, top + 4,
        colors.textDim, "10px ui-monospace,monospace", "left");
      const gridTop = top + 16;
      const gridHeight = LEDGER_HEIGHT - 20;
      const areaWidth = right - left;
      const cellSize = this.ledgerCellSize(areaWidth, gridHeight);
      const columns = Math.max(1, Math.floor(areaWidth / cellSize));
      for (let i = 0; i < this.validators.length; i++) {
        const col = i % columns;
        const row = Math.floor(i / columns);
        const x = left + col * cellSize;
        const y = gridTop + row * cellSize;
        if (y + cellSize > top + LEDGER_HEIGHT) continue;
        this.renderLedgerCell(ctx, this.validators[i], x, y, cellSize);
      }
    },

    ledgerCellSize(areaWidth, gridHeight) {
      for (let size = 20; size >= 8; size--) {
        const columns = Math.floor(areaWidth / size);
        if (columns < 1) continue;
        const rows = Math.ceil(this.validators.length / columns);
        if (rows * size <= gridHeight) return size;
      }
      return 8;
    },

    renderLedgerCell(ctx, v, x, y, size) {
      const eta = this.etaValue();
      const age = this.currentSlot - v.voteSlot;
      const expired = eta !== Infinity && age >= eta;
      const pad = 1;
      const w = size - pad * 2;
      const invalid = expired || v.isEquivocator;
      const fill = invalid ? C_EXPIRED : this.withAlpha(v.isAdversary ? C_ADV_VOTE : C_HONEST_VOTE, this.ageAlpha(age));
      ctx.fillStyle = v.isSleeping ? C_SLEEP : fill;
      ctx.fillRect(x + pad, y + pad, w, w);
      if (invalid) this.drawHatch(ctx, x + pad, y + pad, w, w);
      if (v.isExploited) {
        ctx.strokeStyle = C_EXPLOIT;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x + pad, y + pad, w, w);
      }
      if (v.isEquivocator) {
        draw.label(ctx, "×", x + size / 2, y + size / 2, "#ffffff", `bold ${Math.max(8, size - 6)}px ui-monospace,monospace`);
      }
    },

    ageAlpha(age) {
      return util.clamp(1 - age * 0.18, 0.22, 1);
    },

    withAlpha(hexColor, alpha) {
      const hexAlpha = Math.round(util.clamp(alpha, 0, 1) * 255).toString(16).padStart(2, "0");
      return hexColor + hexAlpha;
    },

    drawHatch(ctx, x, y, w, h) {
      ctx.save();
      ctx.strokeStyle = "#64748bcc";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x + w, y);
      ctx.stroke();
      ctx.restore();
    },

    renderBanner(ctx) {
      const top = this.height - BANNER_HEIGHT;
      const left = TREE_LEFT_MARGIN - 20;
      const right = this.width - 16;
      const color = this.lastOutcome.kind === "good" ? C_BANNER_OK
        : this.lastOutcome.kind === "bad" ? C_BANNER_BAD : C_BANNER_NEUTRAL;
      ctx.save();
      draw.roundedRect(ctx, left, top + 2, right - left, BANNER_HEIGHT - 8, 6);
      ctx.fillStyle = color + "18";
      ctx.fill();
      ctx.strokeStyle = color + "66";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      draw.label(ctx, this.lastOutcome.text, left + (right - left) / 2, top + BANNER_HEIGHT / 2 - 2,
        color, "bold 11px ui-monospace,monospace");
    },

    /* ------------------------- interaction ------------------------- */

    onMouse(type, x, y) {
      if (type !== "move") return;
      const block = this.blockAt(x, y);
      this.hoveredBlockId = block ? block.id : null;
    },

    getStats() {
      const eta = this.etaValue();
      let sleeping = 0, invalidVotes = 0, validVotes = 0;
      for (const v of this.validators) {
        if (v.isSleeping) sleeping++;
        const age = this.currentSlot - v.voteSlot;
        const invalid = v.isEquivocator || (eta !== Infinity && age >= eta);
        if (invalid) invalidVotes++; else validVotes++;
      }
      const slotDuration = 3 * this.deltaBound;
      return [
        protocol.classRow("chain"),
        { label: "規模 / 耐性", value: `n=${this.n}・全員が毎スロット投票・耐性 <1/2 (η-sleepy)` },
        { label: "確認遅延 (楽観)", value: `1スロット = 3Δ (${slotDuration.toFixed(1)} 秒)` },
        { label: "非同期耐性", value: `η−1 = ${eta === Infinity ? "∞" : eta - 1} スロット` },
        { label: "η (期限窓)", value: this.etaLabel() },
        { label: "スロット / フェーズ", value: `${this.currentSlot} / ${PHASE_NAMES[this.phase]}` },
        { label: "スリープ中", value: sleeping },
        { label: "無効票 (失効+equiv) / 有効票", value: `${invalidVotes} / ${validVotes}` },
        { label: "reorg回数", value: this.reorgCount },
        { label: "直近シナリオ結果", value: this.lastOutcome.text },
      ];
    },

    /* --------------------------- controls --------------------------- */

    buildControls(container) {
      const ui = P2P.ui;
      this.buildParamControls(container, ui);
      this.buildScenarioControls(container, ui);
      this.buildPlaybackControls(container, ui);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetSim(), "danger"));
      container.appendChild(resetGroup);
    },

    buildParamControls(container, ui) {
      const paramGroup = ui.group("パラメータ");
      paramGroup.appendChild(ui.slider("validator数 n", 8, 80, 4, this.n, (v) => this.setValidatorCount(v)));
      paramGroup.appendChild(
        ui.slider("Δ (遅延上限・秒)", DELTA_MIN, DELTA_MAX, DELTA_STEP, this.deltaBound, (v) => this.setDelta(v)),
      );

      const etaReadout = document.createElement("div");
      etaReadout.style.fontSize = "11px";
      etaReadout.style.color = colors.textDim;
      etaReadout.style.margin = "2px 0 6px";
      etaReadout.textContent = `η = ${this.etaLabel()}`;
      paramGroup.appendChild(
        ui.slider("η インデックス (0→1,…,5→∞)", 0, ETA_VALUES.length - 1, 1, this.etaIndex, (v) => {
          this.etaIndex = Math.round(v);
          etaReadout.textContent = `η = ${this.etaLabel()}`;
        }),
      );
      paramGroup.appendChild(etaReadout);
      paramGroup.appendChild(
        ui.slider("adversary割合 (%)", 0, 45, 1, Math.round(this.adversaryFraction * 100),
          (v) => this.setAdversaryFraction(v / 100)),
      );
      container.appendChild(paramGroup);
    },

    buildScenarioControls(container, ui) {
      const scenarioGroup = ui.group("シナリオ実験");
      scenarioGroup.appendChild(
        ui.slider("非同期期間 (kスロット)", 1, 6, 1, this.asyncKSlots, (v) => { this.asyncKSlots = Math.round(v); }),
      );
      scenarioGroup.appendChild(ui.button("非同期を発生させる", () => this.triggerAsyncScenario(), "primary"));
      scenarioGroup.appendChild(
        ui.slider("スリープさせる割合 (%)", 0, 100, 5, Math.round(this.sleepFraction * 100),
          (v) => { this.sleepFraction = v / 100; }),
      );
      scenarioGroup.appendChild(ui.button("スリープさせる", () => this.triggerSleep()));
      scenarioGroup.appendChild(ui.button("この票を悪用させる", () => this.attemptExploit()));
      scenarioGroup.appendChild(ui.button("シナリオをリセット", () => this.resetScenarios()));
      container.appendChild(scenarioGroup);
    },

    buildPlaybackControls(container, ui) {
      const playbackGroup = ui.group("再生");
      playbackGroup.appendChild(ui.toggle("一時停止", this.isPaused, (checked) => { this.isPaused = checked; }));
      playbackGroup.appendChild(ui.slider("速度", 0.25, 8, 0.25, this.speed, (v) => { this.speed = v; }));
      playbackGroup.appendChild(ui.button("次のスロット ▶", () => this.advanceFullSlot()));
      container.appendChild(playbackGroup);
    },
  };

  P2P.scenes.rlmd = scene;
})();
