/*
 * goldfish.js — Goldfish: Fast Confirmation for Efficient Distributed Ledgers
 *   (Goldfish paper, eprint 2022/1171 / arXiv:2209.03255) and the "Decoupled
 *   Consensus" write-up (fradamt, ethresear.ch/t/24527).
 *
 * Visualizes the "available layer" (ChFast) candidate in the 3-layer
 * lean-consensus plan: per-slot VRF-subsampled committee, the 4-phase slot
 * (propose / vote / fast-confirm / freeze), view-merge (proposer view flows
 * to voters before they vote), strict 1-slot vote expiry (GHOST-Eph counts
 * only the immediately preceding slot's votes), and fast confirmation at
 * >=3/4 of the committee. The two attack-demo buttons show what Goldfish
 * fixes (stale-vote / avalanche-style reorgs, defeated by expiry) and what
 * it does NOT fix: a single asynchronous slot can still cause a deep reorg,
 * since memoryless vote expiry has no cushion — motivating the RLMD-GHOST /
 * stabilization-gadget scene that follows this one.
 */
"use strict";

(function registerGoldfish() {
  const { util, draw, colors, ease } = P2P;
  const { protocol } = P2P.decoupledModel;

  const BLOCK_RADIUS = 15;
  const SLOT_COLUMN_WIDTH = 92;
  const TREE_LEFT_MARGIN = 56;
  const LEGEND_WIDTH = 176;
  const VALIDATOR_TOP = 34;
  const VALIDATOR_DOT_R = 4.5;
  const VALIDATOR_COL_GAP = 13;
  const VALIDATOR_ROW_GAP = 13;
  const PHASE_BAR_HEIGHT = 26;
  const MAX_TRACKED_BLOCKS = 420;

  const PHASE_NAMES = ["提案", "投票", "高速確認", "凍結"];
  const PHASE_TIMES = ["0", "Δ", "2Δ", "3Δ"];

  const C_COMMITTEE = protocol.palette.propose;
  const C_NONCOMMITTEE = "#cbd5e1";
  const C_PROPOSER = protocol.palette.leader;
  const C_ADVERSARY_RING = protocol.palette.byzantine;
  const C_VOTE_FRESH = protocol.palette.finalized;
  const C_VOTE_PREV = protocol.palette.propose;
  const C_VOTE_EXPIRED = protocol.palette.expired;
  const C_FORK = protocol.palette.fork;
  const C_CANONICAL = protocol.palette.canonical;
  const C_FASTCONFIRM = protocol.palette.vote;
  const C_KAPPA_ZONE = "#a78bfa26";
  const C_WARNING = protocol.palette.byzantine;
  const C_BLOCK_DEFAULT = protocol.palette.honest;
  const C_DRIFT = protocol.palette.expired;

  function visibleSlotCount(width) {
    return Math.max(3, Math.floor((width - TREE_LEFT_MARGIN - LEGEND_WIDTH) / SLOT_COLUMN_WIDTH));
  }

  function drawStar(ctx, x, y, outerR, innerR, color) {
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = (Math.PI / 5) * i - Math.PI / 2;
      ctx[i === 0 ? "moveTo" : "lineTo"](x + r * Math.cos(angle), y + r * Math.sin(angle));
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  const scene = {
    id: "goldfish",
    title: "Goldfish（可用性レイヤー候補）",
    descriptionHTML: `
      <p><b>Goldfish</b>（eprint 2022/1171）は3層構成 (ChFast/ChMaj/ChFin) のうち「可用性レイヤー」候補。スロットは4フェーズ:</p>
      <ul>
        <li><span style="color:#2563eb">提案</span> (0): 提案者が前スロット票で GHOST-Eph を実行しヘッドを決定、自分のビュー(既知の票集合)を添えてブロックを提案。</li>
        <li><span style="color:#2563eb">投票</span> (Δ): 委員会は提案者のビューをマージ(view-merge)してから投票。honest な提案者のビューは全 honest ビューの superset になるため、全 honest 投票者が同じブロックに投票する (= リオルグ耐性の根拠)。</li>
        <li><span style="color:#7c3aed">高速確認</span> (2Δ): 委員会の3/4以上の票を集めたブロックに <b>FC</b> バッジを付与。</li>
        <li><span style="color:#94a3b8">凍結</span> (3Δ): ビューを凍結。以後の直接投票は無視。</li>
      </ul>
      <p><b>票の期限切れ:</b> フォーク選択(GHOST-Eph)は<u>直前スロットの票のみ</u>を数える。1スロットより古い票は<span style="color:#94a3b8">灰色</span>化し重みに一切寄与しない — これが ex-ante リオルグ/avalanche 攻撃や balancing 攻撃を防ぐ。</p>
      <p><b>弱点:</b> 票が「今」しか数えられないため、<b>1スロットの非同期</b>で honest 票が届かないと、その隙にアドバーサリーのフォークが勝ち、<span style="color:#dc2626">κ-深さ確定済みプレフィックス</span>すら覆る深いリオルグが起きうる。これを補うのが次タブの RLMD-GHOST (η スライダで LMD-GHOST ⟷ Goldfish を連続的に補間)。</p>
      <p><b>比較:</b> 委員会サブサンプリング+票の1スロット失効で動的可用性を最適化するが非同期1スロットで崩れる — その穴を埋めるのが次タブの RLMD-GHOST (全員投票+η失効)。BFT系 (Simplex/Minimmit) とは役割が異なり、こちらは止まらないチェーンを作る層。</p>
      <p><b>色凡例:</b> キャンバス右上の凡例参照 (<span style="color:#2563eb">●</span>委員会 / <span style="color:#f59e0b">★</span>提案者 / <span style="color:#94a3b8">●</span>期限切れ票 / <span style="color:#0891b2">■</span>正規チェーン / <span style="color:#7c3aed">FC</span>高速確認済み)</p>`,

    width: 0, height: 0, rng: null,
    n: protocol.N_CHAIN, kappa: 4, adversaryFraction: 20,
    deltaBound: protocol.DELTA_BOUND, slotTime: 0, phaseIndex: -1, paused: false, speed: 1,
    blocks: [], votes: [], nextBlockId: 0, nextVoteId: 0,
    anchorId: 0, canonicalHeadId: 0,
    currentSlot: 1, scrollSlotOffset: 0,
    committee: [], proposerId: null, currentAdversaryMembers: [],
    currentProposedBlockId: null, adversaryForkBlockId: null,
    asyncSlot: null,
    viewMergeParticles: [], driftParticles: [],
    reorgCount: 0, fastConfirmedCount: 0, expiredVoteCount: 0,
    redFlashTimer: 0, warningBannerTimer: 0, warningBannerText: "",
    staleFlashTimer: 0, staleFlashBlockId: null, fastConfirmFlashTimer: 0,
    inspectedBlockId: null,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.rng = util.makeRng(0x90a1df15);
      this.resetChain();
    },

    resize(width, height) { this.width = width; this.height = height; },

    resetChain() {
      this.blocks = [{ id: 0, slot: 0, parentId: null, layoutY: 0.5, isFork: false, fastConfirmed: false }];
      this.votes = [];
      this.nextBlockId = 1;
      this.nextVoteId = 0;
      this.anchorId = 0;
      this.canonicalHeadId = 0;
      this.currentSlot = 1;
      this.slotTime = 0;
      this.phaseIndex = -1;
      this.scrollSlotOffset = 0;
      this.committee = [];
      this.proposerId = null;
      this.currentAdversaryMembers = [];
      this.currentProposedBlockId = null;
      this.adversaryForkBlockId = null;
      this.asyncSlot = null;
      this.viewMergeParticles = [];
      this.driftParticles = [];
      this.reorgCount = 0;
      this.fastConfirmedCount = 0;
      this.expiredVoteCount = 0;
      this.redFlashTimer = 0;
      this.warningBannerTimer = 0;
      this.staleFlashTimer = 0;
      this.fastConfirmFlashTimer = 0;
      this.inspectedBlockId = null;
      this.advanceTime(0);
    },

    /* ---------------------------- tree helpers ---------------------------- */

    blockById(blockId) {
      if (blockId === null || blockId === undefined) return null;
      return this.blocks.find((b) => b.id === blockId) || null;
    },

    childrenOf(blockId) { return this.blocks.filter((b) => b.parentId === blockId); },

    addBlock(slot, parentId, isFork) {
      const parentBlock = this.blockById(parentId);
      const baseY = parentBlock ? parentBlock.layoutY : 0.5;
      const layoutY = isFork ? Math.min(0.88, baseY + 0.28) : baseY;
      const block = { id: this.nextBlockId++, slot, parentId, layoutY, isFork: !!isFork, fastConfirmed: false };
      this.blocks.push(block);
      return block;
    },

    chainToAnchor(blockId) {
      const chain = [];
      let current = this.blockById(blockId);
      while (current) {
        chain.push(current);
        if (current.parentId === null) break;
        current = this.blockById(current.parentId);
      }
      return chain;
    },

    /** Walk parent pointers from `blockId` to the first block at/before `slotLimit`. */
    findAncestorAtOrBeforeSlot(blockId, slotLimit) {
      let current = this.blockById(blockId);
      while (current) {
        if (current.slot <= slotLimit || current.parentId === null) return current;
        current = this.blockById(current.parentId);
      }
      return this.blockById(this.anchorId);
    },

    isDescendantOrSelf(blockId, ancestorId) {
      let current = this.blockById(blockId);
      while (current) {
        if (current.id === ancestorId) return true;
        if (current.parentId === null) break;
        current = this.blockById(current.parentId);
      }
      return false;
    },

    subtreeVoteWeight(rootId, filteredVotes) {
      let count = 0;
      for (const vote of filteredVotes) {
        if (this.isDescendantOrSelf(vote.blockId, rootId)) count++;
      }
      return count;
    },

    /** GHOST-Eph: walk from the anchor, always picking the child whose subtree
     * carries the most votes cast in `referenceSlot` (the strict 1-slot window). */
    computeHead(referenceSlot) {
      const filtered = this.votes.filter((v) => v.slot === referenceSlot);
      let current = this.blockById(this.anchorId);
      if (!current) return null;
      for (;;) {
        const children = this.childrenOf(current.id);
        if (children.length === 0) return current;
        if (children.length === 1) { current = children[0]; continue; }
        let best = children[0];
        let bestWeight = this.subtreeVoteWeight(best.id, filtered);
        for (let i = 1; i < children.length; i++) {
          const weight = this.subtreeVoteWeight(children[i].id, filtered);
          if (weight > bestWeight || (weight === bestWeight && children[i].id < best.id)) {
            best = children[i];
            bestWeight = weight;
          }
        }
        current = best;
      }
    },

    /* ---------------------------- slot machinery ---------------------------- */

    // Slot = 4 phases of Delta each: propose 0 / vote Delta / fast-confirm 2*Delta / freeze 3*Delta.
    slotDuration() { return 4 * this.deltaBound; },
    phaseLength() { return this.slotDuration() / 4; },

    advanceTime(dt) {
      this.slotTime += dt;
      for (let guard = 0; guard < 64; guard++) {
        const phaseLength = this.phaseLength();
        const phaseIdx = Math.min(3, Math.floor(this.slotTime / phaseLength));
        if (phaseIdx !== this.phaseIndex) {
          this.phaseIndex = phaseIdx;
          this.onPhaseEnter(phaseIdx);
        }
        if (this.slotTime >= this.slotDuration()) {
          this.finalizeSlot();
          this.slotTime -= this.slotDuration();
          this.currentSlot++;
          this.phaseIndex = -1;
          continue;
        }
        break;
      }
    },

    stepPhase() {
      const phaseLength = this.phaseLength();
      const remainder = this.slotTime % phaseLength;
      this.advanceTime(phaseLength - remainder + 1e-6);
    },

    selectCommittee() {
      const committeeSize = Math.max(1, Math.round(this.n / protocol.CHAIN_COMMITTEE_DIVISOR));
      const priorities = [];
      for (let i = 0; i < this.n; i++) priorities.push({ id: i, p: this.rng() });
      priorities.sort((a, b) => a.p - b.p);
      this.proposerId = priorities[0].id;
      this.committee = priorities.slice(0, committeeSize).map((x) => x.id).sort((a, b) => a - b);
    },

    onPhaseEnter(phase) {
      // Phase 3 (freeze) needs no action: views freeze, late direct votes are ignored.
      if (phase === 0) this.enterPropose();
      else if (phase === 1) this.enterVote();
      else if (phase === 2) this.evaluateFastConfirm();
    },

    enterPropose() {
      this.selectCommittee();
      this.currentAdversaryMembers = [];
      const referenceSlot = this.currentSlot - 1;
      const head = this.computeHead(referenceSlot) || this.blockById(this.anchorId);
      const proposed = this.addBlock(this.currentSlot, head.id, false);
      this.currentProposedBlockId = proposed.id;
      this.adversaryForkBlockId = null;
      if (this.asyncSlot === this.currentSlot) {
        const forkParent = this.findAncestorAtOrBeforeSlot(head.id, this.currentSlot - 3);
        const adversaryBlock = this.addBlock(this.currentSlot, forkParent.id, true);
        this.adversaryForkBlockId = adversaryBlock.id;
      }
      this.pruneOldHistoryIfNeeded();
    },

    enterVote() {
      this.spawnViewMergeParticles();
      if (this.asyncSlot === this.currentSlot) {
        const committeeSize = this.committee.length;
        const adversaryCount = Math.max(1, Math.round(committeeSize * (this.adversaryFraction / 100)));
        this.currentAdversaryMembers = this.committee.slice(0, adversaryCount);
        const honestMembers = this.committee.slice(adversaryCount);
        for (const validatorId of honestMembers) this.spawnDriftParticle(validatorId);
        for (const validatorId of this.currentAdversaryMembers) {
          this.castVote(validatorId, this.currentSlot, this.adversaryForkBlockId);
        }
        return;
      }
      for (const validatorId of this.committee) {
        this.castVote(validatorId, this.currentSlot, this.currentProposedBlockId);
      }
    },

    castVote(validatorId, slot, blockId) {
      if (blockId === null || blockId === undefined) return;
      this.votes.push({ id: this.nextVoteId++, slot, validatorId, blockId });
    },

    fastConfirmThreshold() { return Math.ceil(this.committee.length * 0.75); },

    evaluateFastConfirm() {
      const threshold = this.fastConfirmThreshold();
      const candidates = [this.currentProposedBlockId, this.adversaryForkBlockId].filter((id) => id !== null);
      for (const blockId of candidates) {
        const block = this.blockById(blockId);
        if (!block || block.fastConfirmed) continue;
        const count = this.votes.filter((v) => v.slot === this.currentSlot && v.blockId === blockId).length;
        if (count >= threshold) {
          block.fastConfirmed = true;
          this.fastConfirmedCount++;
          this.fastConfirmFlashTimer = 0.8;
        }
      }
    },

    finalizeSlot() {
      const referenceSlot = this.currentSlot;
      const newHead = this.computeHead(referenceSlot);
      if (newHead && newHead.id !== this.canonicalHeadId) {
        const isForwardExtension = this.isDescendantOrSelf(newHead.id, this.canonicalHeadId);
        if (!isForwardExtension) {
          this.reorgCount++;
          this.redFlashTimer = 0.6;
          this.warningBannerTimer = 3.2;
          this.warningBannerText =
            "Goldfishの弱点: 1スロットの非同期で履歴が消える／κ-深さ確定済みプレフィックスの前提が破られました";
        }
      }
      if (newHead) this.canonicalHeadId = newHead.id;
      if (this.asyncSlot === referenceSlot) this.asyncSlot = null;
      this.updateScroll();
    },

    updateScroll() {
      const maxVisible = visibleSlotCount(this.width);
      if (this.currentSlot >= this.scrollSlotOffset + maxVisible) {
        this.scrollSlotOffset = this.currentSlot - maxVisible + 1;
      }
    },

    /** Bounds memory for long-running sessions. Prunes by absolute slot age
     * across ALL blocks (not just the canonical path) — under repeated async
     * attacks the canonical chain can legitimately sit only a few hops from
     * the anchor while dozens of orphaned side-forks pile up, so walking the
     * canonical path alone would never find anything to cut. */
    pruneOldHistoryIfNeeded() {
      if (this.blocks.length <= MAX_TRACKED_BLOCKS) return;
      const keepFromSlot = this.currentSlot - 30;
      const kept = this.blocks.filter((b) => b.slot >= keepFromSlot);
      const keptIds = new Set(kept.map((b) => b.id));
      for (const block of kept) {
        if (block.parentId !== null && !keptIds.has(block.parentId)) block.parentId = null;
      }
      this.blocks = kept;
      this.votes = this.votes.filter((v) => v.slot >= keepFromSlot - 1);
      if (keptIds.has(this.anchorId)) return;
      const chain = this.chainToAnchor(this.canonicalHeadId);
      const newAnchor = chain[chain.length - 1] || kept[0];
      if (!newAnchor) return;
      newAnchor.parentId = null;
      this.anchorId = newAnchor.id;
    },

    /* ---------------------------- attack / scenario controls ---------------------------- */

    findRecentForkBlock() {
      return this.blocks.find((b) => b.isFork && b.slot >= this.currentSlot - 2) || null;
    },
    createForkAtHead() {
      const head = this.blockById(this.canonicalHeadId);
      if (!head || head.parentId === null) return null;
      const parent = this.blockById(head.parentId);
      return parent ? this.addBlock(head.slot, parent.id, true) : null;
    },

    injectStaleVotes() {
      const forkBlock = this.findRecentForkBlock() || this.createForkAtHead();
      if (!forkBlock) return;
      const staleSlotsAgo = Math.min(4, this.currentSlot + 1);
      const staleSlot = Math.max(0, this.currentSlot - staleSlotsAgo);
      const batchSize = util.clamp(this.committee.length, 4, 8);
      for (let i = 0; i < batchSize; i++) {
        const validatorId = util.randomInt(this.rng, 0, this.n);
        this.votes.push({ id: this.nextVoteId++, slot: staleSlot, validatorId, blockId: forkBlock.id });
      }
      this.expiredVoteCount += batchSize;
      this.staleFlashTimer = 1.6;
      this.staleFlashBlockId = forkBlock.id;
    },

    triggerAsyncSlot() {
      if (this.asyncSlot !== null) return;
      this.asyncSlot = this.currentSlot + 1;
    },

    /* ---------------------------- particles ---------------------------- */

    spawnViewMergeParticles() {
      for (const validatorId of this.committee) {
        if (validatorId === this.proposerId) continue;
        this.viewMergeParticles.push({ validatorId, progress: 0, duration: 0.35 + this.rng() * 0.2 });
      }
    },

    spawnDriftParticle(validatorId) {
      this.driftParticles.push({
        validatorId, progress: 0, duration: 0.6 + this.rng() * 0.3,
        driftDx: (this.rng() - 0.5) * 46, driftDy: -26 - this.rng() * 22,
      });
    },

    updateParticles(dt) {
      this.viewMergeParticles = this.viewMergeParticles.filter((p) => {
        p.progress += dt / p.duration;
        return p.progress < 1;
      });
      this.driftParticles = this.driftParticles.filter((p) => {
        p.progress += dt / p.duration;
        return p.progress < 1;
      });
    },

    updateFlashTimers(dt) {
      for (const key of ["redFlashTimer", "warningBannerTimer", "staleFlashTimer", "fastConfirmFlashTimer"]) {
        this[key] = Math.max(0, this[key] - dt);
      }
    },

    update(dt) {
      const scaledDt = dt * this.speed;
      if (!this.paused) this.advanceTime(scaledDt);
      this.updateParticles(this.paused ? dt : scaledDt);
      this.updateFlashTimers(dt);
    },

    /* ---------------------------- layout ---------------------------- */

    validatorColumns() { return Math.max(8, Math.floor((this.width - 80) / VALIDATOR_COL_GAP)); },

    validatorAreaHeight() {
      const rows = Math.ceil(this.n / this.validatorColumns());
      return rows * VALIDATOR_ROW_GAP + 8;
    },

    validatorPosition(index) {
      const columns = this.validatorColumns();
      const col = index % columns;
      const row = Math.floor(index / columns);
      return { x: 40 + col * VALIDATOR_COL_GAP, y: VALIDATOR_TOP + row * VALIDATOR_ROW_GAP };
    },

    phaseBarTop() { return VALIDATOR_TOP + this.validatorAreaHeight() + 10; },

    treeTopMargin() { return this.phaseBarTop() + PHASE_BAR_HEIGHT + 34; },

    treeAreaHeight() { return this.height - this.treeTopMargin(); },

    slotToPixelX(slot) {
      return TREE_LEFT_MARGIN + (slot - this.scrollSlotOffset) * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
    },

    blockPixelY(block) {
      return this.treeTopMargin() + 20 + block.layoutY * (this.treeAreaHeight() - 60);
    },

    blockPixelPosition(block) { return { x: this.slotToPixelX(block.slot), y: this.blockPixelY(block) }; },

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

    /* ---------------------------- rendering ---------------------------- */

    render(ctx) {
      // Per-frame caches so the render helpers don't rescan the vote array per block.
      const byBlock = new Map();
      for (const vote of this.votes) {
        (byBlock.get(vote.blockId) ?? byBlock.set(vote.blockId, []).get(vote.blockId)).push(vote);
      }
      this.frameVotesByBlock = byBlock;
      this.frameCanonicalIds = new Set(this.chainToAnchor(this.canonicalHeadId).map((b) => b.id));
      draw.clear(ctx, this.width, this.height);
      this.renderValidatorGrid(ctx);
      this.renderPhaseBar(ctx);
      this.renderKappaZone(ctx);
      this.renderSlotColumns(ctx);
      this.renderBlockEdges(ctx);
      this.renderVoteDots(ctx);
      this.renderViewMergeParticles(ctx);
      this.renderDriftParticles(ctx);
      this.renderBlocks(ctx);
      this.renderSlotLabels(ctx);
      this.renderLegend(ctx);
      this.renderBanners(ctx);
      this.renderInspectedBlock(ctx);
    },

    renderValidatorGrid(ctx) {
      const isCommittee = new Set(this.committee);
      const isAdversary = new Set(this.currentAdversaryMembers);
      for (let i = 0; i < this.n; i++) {
        const pos = this.validatorPosition(i);
        const inCommittee = isCommittee.has(i);
        const fill = inCommittee ? C_COMMITTEE : C_NONCOMMITTEE;
        draw.disc(ctx, pos.x, pos.y, VALIDATOR_DOT_R, fill, null);
        if (isAdversary.has(i)) draw.disc(ctx, pos.x, pos.y, VALIDATOR_DOT_R + 2.5, null, C_ADVERSARY_RING, 1.5);
        if (i === this.proposerId) drawStar(ctx, pos.x, pos.y - 1, 7, 3, C_PROPOSER);
      }
      draw.label(ctx, `委員会 ${this.committee.length}/${this.n}`, 40, VALIDATOR_TOP - 20, colors.textDim, "10px ui-monospace,monospace", "left");
    },

    renderPhaseBar(ctx) {
      protocol.drawPhaseBar(ctx, {
        barLeft: TREE_LEFT_MARGIN,
        barTop: this.phaseBarTop(),
        barWidth: this.width - TREE_LEFT_MARGIN - LEGEND_WIDTH - 8,
        barHeight: PHASE_BAR_HEIGHT,
        phaseNames: PHASE_NAMES,
        phaseTimes: PHASE_TIMES,
        activeIndex: this.phaseIndex,
        progress: this.slotTime / this.slotDuration(),
        titleLabel: `スロット ${this.currentSlot}`,
      });
    },

    renderKappaZone(ctx) {
      const zoneStartSlot = this.currentSlot - this.kappa + 1;
      const startX = this.slotToPixelX(zoneStartSlot) - SLOT_COLUMN_WIDTH / 2;
      const endX = this.slotToPixelX(this.currentSlot) + SLOT_COLUMN_WIDTH / 2;
      const clampedStartX = Math.max(TREE_LEFT_MARGIN, startX);
      if (clampedStartX >= endX) return;
      ctx.fillStyle = C_KAPPA_ZONE;
      ctx.fillRect(clampedStartX, this.treeTopMargin(), endX - clampedStartX, this.treeAreaHeight());
      draw.label(ctx, "κ-深さ 確定済みプレフィックス", (clampedStartX + endX) / 2, this.treeTopMargin() + 10, "#7c3aed", "9px ui-monospace,monospace");
    },

    renderSlotColumns(ctx) {
      const maxVisible = visibleSlotCount(this.width);
      for (let slotIndex = 0; slotIndex < maxVisible; slotIndex++) {
        const slot = this.scrollSlotOffset + slotIndex;
        const columnX = TREE_LEFT_MARGIN + slotIndex * SLOT_COLUMN_WIDTH;
        if (slotIndex % 2 === 0) ctx.fillStyle = "#00000005";
        else ctx.fillStyle = "#00000000";
        ctx.fillRect(columnX, this.treeTopMargin(), SLOT_COLUMN_WIDTH, this.treeAreaHeight());
        if (slot === this.currentSlot) {
          ctx.save();
          ctx.strokeStyle = "#2563eb33";
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(columnX + 1, this.treeTopMargin(), SLOT_COLUMN_WIDTH - 2, this.treeAreaHeight() - 2);
          ctx.restore();
        }
      }
    },

    renderSlotLabels(ctx) {
      const maxVisible = visibleSlotCount(this.width);
      for (let slotIndex = 0; slotIndex < maxVisible; slotIndex++) {
        const slot = this.scrollSlotOffset + slotIndex;
        const x = TREE_LEFT_MARGIN + slotIndex * SLOT_COLUMN_WIDTH + SLOT_COLUMN_WIDTH / 2;
        const isCurrent = slot === this.currentSlot;
        draw.label(ctx, `s${slot}`, x, this.treeTopMargin() - 8, isCurrent ? colors.accent : colors.textDim, "10px ui-monospace,monospace");
      }
    },

    renderBlockEdges(ctx) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot) || block.parentId === null) continue;
        const parent = this.blockById(block.parentId);
        if (!parent) continue;
        const pos = this.blockPixelPosition(block);
        const parentPos = this.blockPixelPosition(parent);
        draw.line(ctx, parentPos.x, parentPos.y, pos.x, pos.y, block.isFork ? C_FORK + "aa" : colors.peerEdge, block.isFork ? 1.5 : 2, block.isFork);
      }
    },

    renderVoteDots(ctx) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot)) continue;
        const votesForBlock = this.frameVotesByBlock.get(block.id) || [];
        if (votesForBlock.length === 0) continue;
        const pos = this.blockPixelPosition(block);
        const perRow = 6;
        for (let i = 0; i < Math.min(votesForBlock.length, 18); i++) {
          const age = this.currentSlot - votesForBlock[i].slot;
          const color = age <= 0 ? C_VOTE_FRESH : age === 1 ? C_VOTE_PREV : C_VOTE_EXPIRED;
          const col = i % perRow;
          const row = Math.floor(i / perRow);
          const dotX = pos.x - (perRow - 1) * 3 + col * 6;
          const dotY = pos.y + BLOCK_RADIUS + 10 + row * 7;
          draw.disc(ctx, dotX, dotY, 2.2, color, null);
        }
        if (votesForBlock.length > 18) {
          draw.label(ctx, `+${votesForBlock.length - 18}`, pos.x + 24, pos.y + BLOCK_RADIUS + 10, colors.textDim, "8px ui-monospace,monospace");
        }
      }
    },

    renderViewMergeParticles(ctx) {
      const proposerBlock = this.blockById(this.currentProposedBlockId);
      if (!proposerBlock) return;
      const from = this.blockPixelPosition(proposerBlock);
      for (const particle of this.viewMergeParticles) {
        const to = this.validatorPosition(particle.validatorId);
        const eased = ease.outCubic(particle.progress);
        const x = util.lerp(from.x, to.x, eased);
        const y = util.lerp(from.y, to.y, eased);
        draw.disc(ctx, x, y, 3, C_COMMITTEE, null);
      }
    },

    renderDriftParticles(ctx) {
      for (const particle of this.driftParticles) {
        const origin = this.validatorPosition(particle.validatorId);
        const eased = ease.outCubic(particle.progress);
        const x = origin.x + particle.driftDx * eased;
        const y = origin.y + particle.driftDy * eased;
        const alpha = Math.round((1 - eased) * 255).toString(16).padStart(2, "0");
        draw.line(ctx, x - 4, y - 4, x + 4, y + 4, C_DRIFT + alpha, 1.5);
        draw.line(ctx, x - 4, y + 4, x + 4, y - 4, C_DRIFT + alpha, 1.5);
      }
    },

    renderBlocks(ctx) {
      for (const block of this.blocks) {
        if (!this.isSlotVisible(block.slot)) continue;
        const pos = this.blockPixelPosition(block);
        const isCanonical = this.frameCanonicalIds.has(block.id);
        if (isCanonical) draw.disc(ctx, pos.x, pos.y, BLOCK_RADIUS + 5, null, C_CANONICAL, 2.5);
        if (block.fastConfirmed && this.fastConfirmFlashTimer > 0) draw.glow(ctx, pos.x, pos.y, BLOCK_RADIUS * 2, C_FASTCONFIRM);
        draw.disc(ctx, pos.x, pos.y, BLOCK_RADIUS, C_BLOCK_DEFAULT, block.isFork ? C_FORK : colors.nodeStroke, 1.5);
        if (block.fastConfirmed) {
          ctx.fillStyle = C_FASTCONFIRM;
          ctx.fillRect(pos.x + BLOCK_RADIUS - 12, pos.y - BLOCK_RADIUS - 10, 20, 12);
          draw.label(ctx, "FC", pos.x + BLOCK_RADIUS - 2, pos.y - BLOCK_RADIUS - 4, "#ffffff", "bold 8px ui-monospace,monospace");
        }
        if (this.staleFlashTimer > 0 && block.id === this.staleFlashBlockId) {
          draw.label(ctx, "期限切れ: 無効", pos.x, pos.y - BLOCK_RADIUS - 16, C_WARNING, "bold 10px ui-monospace,monospace");
        }

        const voteCount = (this.frameVotesByBlock.get(block.id) || []).length;
        draw.label(ctx, voteCount > 0 ? String(voteCount) : String(block.slot), pos.x, pos.y, "#ffffff", "bold 11px ui-monospace,monospace");
      }
    },

    renderLegend(ctx) {
      const legendX = this.width - LEGEND_WIDTH + 8;
      let y = this.treeTopMargin() + 4;
      const threshold = this.fastConfirmThreshold();
      draw.label(ctx, `高速確認 閾値: ${threshold}/${this.committee.length}`, legendX, y, colors.text, "10px ui-monospace,monospace", "left");
      y += 16;
      draw.label(ctx, `κ = ${this.kappa} スロット`, legendX, y, colors.textDim, "10px ui-monospace,monospace", "left");
      y += 16;
      draw.label(ctx, `アドバーサリー: ${this.adversaryFraction}%`, legendX, y, colors.textDim, "10px ui-monospace,monospace", "left");
      y += 20;
      const rows = [
        ["● 委員会 / ★ 提案者", C_COMMITTEE],
        ["● 直近スロット票", C_VOTE_FRESH],
        ["● 前スロット票(有効)", C_VOTE_PREV],
        ["● 期限切れ票", C_VOTE_EXPIRED],
        ["● フォーク", C_FORK],
        ["■ 正規チェーン", C_CANONICAL],
        ["FC 高速確認済み", C_FASTCONFIRM],
      ];
      for (const [text, color] of rows) {
        draw.label(ctx, text, legendX, y, color, "9px ui-monospace,monospace", "left");
        y += 14;
      }
    },

    renderBanners(ctx) {
      if (this.redFlashTimer > 0) {
        const alpha = Math.min(0.18, this.redFlashTimer * 0.3);
        ctx.fillStyle = `rgba(220,38,38,${alpha})`;
        ctx.fillRect(0, this.treeTopMargin(), this.width - LEGEND_WIDTH, this.treeAreaHeight());
      }
      if (this.asyncSlot !== null && this.asyncSlot > this.currentSlot) {
        draw.roundedRect(ctx, TREE_LEFT_MARGIN, this.treeTopMargin() + 4, 260, 20, 4);
        ctx.fillStyle = "#f59e0b22";
        ctx.fill();
        draw.label(ctx, `非同期スロットを準備中 (s${this.asyncSlot} で発動)`, TREE_LEFT_MARGIN + 8, this.treeTopMargin() + 14, "#b45309", "9px ui-monospace,monospace", "left");
      }
      if (this.warningBannerTimer <= 0) return;
      const alpha = Math.min(1, this.warningBannerTimer);
      const bannerWidth = this.width - LEGEND_WIDTH - TREE_LEFT_MARGIN - 8;
      draw.roundedRect(ctx, TREE_LEFT_MARGIN, this.treeTopMargin() + 4, bannerWidth, 28, 5);
      ctx.fillStyle = `rgba(220,38,38,${0.12 * alpha})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(220,38,38,${0.7 * alpha})`;
      ctx.lineWidth = 1;
      ctx.stroke();
      draw.label(ctx, this.warningBannerText, TREE_LEFT_MARGIN + bannerWidth / 2, this.treeTopMargin() + 18, `rgba(185,28,28,${alpha})`, "bold 10px ui-monospace,monospace");
    },

    /* ---------------------------- interaction ---------------------------- */

    onMouse(type, pixelX, pixelY) {
      if (type !== "click") return;
      const block = this.blockAt(pixelX, pixelY);
      this.inspectedBlockId = block ? block.id : null;
    },

    /** Click a block to see its vote breakdown by age: fresh (this slot),
     * previous-slot (still valid for GHOST-Eph), and expired (grey, ignored). */
    renderInspectedBlock(ctx) {
      const block = this.blockById(this.inspectedBlockId);
      if (!block || !this.isSlotVisible(block.slot)) return;
      const pos = this.blockPixelPosition(block);
      const votesForBlock = this.votes.filter((v) => v.blockId === block.id);
      const fresh = votesForBlock.filter((v) => this.currentSlot - v.slot <= 0).length;
      const prev = votesForBlock.filter((v) => this.currentSlot - v.slot === 1).length;
      const expired = votesForBlock.length - fresh - prev;
      const text = `#${block.id} s${block.slot} — 新:${fresh} 前:${prev} 期限切れ:${expired}`;
      draw.roundedRect(ctx, pos.x - 90, pos.y - BLOCK_RADIUS - 34, 180, 18, 4);
      ctx.fillStyle = "#ffffffee";
      ctx.fill();
      draw.label(ctx, text, pos.x, pos.y - BLOCK_RADIUS - 25, colors.text, "9px ui-monospace,monospace");
    },

    getStats() {
      const phaseLabel = this.phaseIndex >= 0 ? PHASE_NAMES[this.phaseIndex] : "—";
      const committeeSize = this.committee.length || Math.round(this.n / protocol.CHAIN_COMMITTEE_DIVISOR);
      return [
        protocol.classRow("chain"),
        { label: "規模 / 耐性", value: `n=${this.n}・委員会 ~${committeeSize}/スロット・耐性 <1/2 (同期時)` },
        { label: "確認遅延 (高速)", value: `1スロット = 4Δ (${this.slotDuration().toFixed(1)} 秒)` },
        { label: "確認遅延 (κ-deep)", value: `${this.kappa}スロット (${(this.kappa * this.slotDuration()).toFixed(0)} 秒)` },
        { label: "スロット", value: this.currentSlot },
        { label: "フェーズ", value: phaseLabel },
        { label: "提案者ID", value: this.proposerId !== null ? `V${this.proposerId}` : "—" },
        { label: "高速確認済み数", value: this.fastConfirmedCount },
        { label: "リオルグ回数", value: this.reorgCount },
        { label: "期限切れ票数", value: this.expiredVoteCount },
        { label: "アドバーサリー比率", value: `${this.adversaryFraction}%` },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;

      const playbackGroup = ui.group("再生");
      playbackGroup.appendChild(ui.slider("速度", 0.25, 8, 0.25, this.speed, (v) => { this.speed = v; }));
      playbackGroup.appendChild(ui.toggle("一時停止", this.paused, (checked) => { this.paused = checked; }));
      playbackGroup.appendChild(ui.button("次のフェーズへ ▶", () => this.stepPhase(), "primary"));
      container.appendChild(playbackGroup);

      const attackGroup = ui.group("攻撃・シナリオ");
      attackGroup.appendChild(ui.button("古い票を注入", () => this.injectStaleVotes()));
      attackGroup.appendChild(ui.button("非同期スロットを発生", () => this.triggerAsyncSlot(), "danger"));
      attackGroup.appendChild(ui.slider("アドバーサリー比率 (%)", 0, 45, 5, this.adversaryFraction, (v) => { this.adversaryFraction = v; }));
      container.appendChild(attackGroup);

      const paramGroup = ui.group("パラメータ");
      paramGroup.appendChild(ui.slider("κ (κ-深さ確定)", 1, 10, 1, this.kappa, (v) => { this.kappa = v; }));
      paramGroup.appendChild(ui.slider("validator数 n", 12, 120, 12, this.n, (v) => { this.n = v; }));
      paramGroup.appendChild(ui.slider("Δ (遅延上限・秒)",
        P2P.decoupledModel.DELTA_BOUND_MIN, P2P.decoupledModel.DELTA_BOUND_MAX, P2P.decoupledModel.DELTA_BOUND_STEP,
        this.deltaBound, (v) => { this.deltaBound = v; }));
      container.appendChild(paramGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("最初からやり直す", () => this.resetChain(), "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.goldfish = scene;
})();
