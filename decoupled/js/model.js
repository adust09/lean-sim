/*
 * model.js — shared committee/TTF tradeoff model for the decoupled topic.
 *
 * The Gasper baseline scene and the decoupled overview scene draw the SAME
 * tradeoff panel (same axes, same ranges, same marker for the decoupled
 * operating point) from this module, so the two tabs are directly comparable.
 * Numbers follow "Unblocking faster finality with decoupled consensus"
 * (ethresear.ch/t/24527): coupled TTF = 2 epochs = 2 * (1/fraction) * slotTime.
 */
"use strict";

(function registerDecoupledModel() {
  const { util, draw, colors } = P2P;

  const TOTAL_VALIDATORS = 1048576; // 2^20, display value (~1M active validators)
  const BASE_SLOT_TIME = 6; // seconds: floor slot time with negligible aggregation cost
  const AGG_COST_UNIT = 6; // seconds of extra slot time per unit of committee-size scale
  const REFERENCE_FRACTION = 1 / 32; // today's real committee fraction
  const FRACTIONS = [1 / 128, 1 / 64, 1 / 32, 1 / 16, 1 / 8];
  const FRACTION_LABELS = ["1/128", "1/64", "1/32", "1/16", "1/8"];
  const REFERENCE_FRACTION_INDEX = 2; // 1/32

  const C_SLOT_TIME_CURVE = "#2563eb";
  const C_TTF_CURVE = "#dc2626";
  const C_CURRENT_POINT = "#059669";
  const C_DECOUPLED = "#7c3aed";

  // Where the decoupled simulation in this topic actually operates: ~512-member
  // committee, 2s slots, finality rounds of 8 slots, TTF = 2 * 8 * 2 = 32s.
  // (The research target is even faster: ~4s slots and ~10s TTF.)
  const DECOUPLED_POINT = { slotTimeSec: 2, ttfSec: 32, committeeLabel: "~512人" };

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

  /**
   * Panel geometry shared by every caller: the decoupled point is ALWAYS part
   * of the axis ranges so the panel looks identical on every tab.
   */
  function panelGeometry(rect) {
    const curveLeft = rect.left + 74; // room for the off-curve decoupled column
    const n = FRACTIONS.length;
    const slotTimes = FRACTIONS.map(slotTimeForFraction);
    const ttfs = FRACTIONS.map(ttfForFraction);
    const slotMin = Math.min(DECOUPLED_POINT.slotTimeSec, ...slotTimes);
    const slotMax = Math.max(...slotTimes);
    const ttfMin = Math.min(DECOUPLED_POINT.ttfSec, ...ttfs);
    const ttfMax = Math.max(...ttfs);
    const px = (i) => curveLeft + (i / (n - 1)) * (rect.right - curveLeft);
    const pySlot = (v) => rect.bottom - ((v - slotMin) / (slotMax - slotMin || 1)) * (rect.bottom - rect.top);
    const pyTtf = (v) => rect.bottom - ((v - ttfMin) / (ttfMax - ttfMin || 1)) * (rect.bottom - rect.top);
    return { n, slotTimes, ttfs, slotMin, slotMax, ttfMin, ttfMax, px, pySlot, pyTtf, curveLeft, decoupledX: rect.left + 28 };
  }

  function drawFrame(ctx, rect) {
    draw.roundedRect(ctx, rect.left - 10, rect.top - 26, rect.right - rect.left + 20, rect.bottom - rect.top + 46, 6);
    ctx.fillStyle = colors.panel;
    ctx.fill();
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = 1;
    ctx.stroke();
    draw.label(ctx, "トレードオフ曲線 (両タブ共通): 委員会サイズ vs スロット時間 / 最小TTF",
      rect.left, rect.top - 14, colors.text, "bold 11px ui-monospace,monospace", "left");
  }

  function drawCurve(ctx, points, color) {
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
  }

  function drawDecoupledMarker(ctx, rect, geometry, highlighted) {
    const x = geometry.decoupledX;
    const ySlot = geometry.pySlot(DECOUPLED_POINT.slotTimeSec);
    const yTtf = geometry.pyTtf(DECOUPLED_POINT.ttfSec);
    draw.line(ctx, x, Math.min(ySlot, yTtf), x, Math.max(ySlot, yTtf), C_DECOUPLED + "66", 1, true);
    draw.line(ctx, x + 8, rect.top, x + 8, rect.bottom, colors.grid, 1, true);
    if (highlighted) draw.glow(ctx, x, (ySlot + yTtf) / 2, 18, C_DECOUPLED);
    draw.disc(ctx, x, ySlot, highlighted ? 5 : 4, C_DECOUPLED, colors.text, highlighted ? 1.5 : 0.5);
    draw.disc(ctx, x, yTtf, highlighted ? 5 : 4, C_DECOUPLED, colors.text, highlighted ? 1.5 : 0.5);
    draw.label(ctx, DECOUPLED_POINT.committeeLabel, x, rect.bottom + 14, C_DECOUPLED, "10px ui-monospace,monospace");
    draw.label(ctx, "分離型 (曲線の外)", x, rect.top - 2, C_DECOUPLED, "bold 10px ui-monospace,monospace");
  }

  function drawCurrentPoint(ctx, geometry, currentIndex) {
    if (currentIndex < 0) return;
    const x = geometry.px(currentIndex);
    draw.glow(ctx, x, geometry.pySlot(geometry.slotTimes[currentIndex]), 14, C_CURRENT_POINT);
    draw.disc(ctx, x, geometry.pySlot(geometry.slotTimes[currentIndex]), 5, C_CURRENT_POINT, colors.text, 1.5);
    draw.disc(ctx, x, geometry.pyTtf(geometry.ttfs[currentIndex]), 5, C_CURRENT_POINT, colors.text, 1.5);
  }

  function drawLegend(ctx, rect, geometry) {
    draw.label(ctx, `● スロット時間 (${geometry.slotMin.toFixed(0)}〜${geometry.slotMax.toFixed(0)}秒)`,
      rect.left, rect.top - 26, C_SLOT_TIME_CURVE, "10px ui-monospace,monospace", "left");
    draw.label(ctx, `● 最小TTF (${geometry.ttfMin.toFixed(0)}〜${geometry.ttfMax.toFixed(0)}秒)`,
      rect.left + 200, rect.top - 26, C_TTF_CURVE, "10px ui-monospace,monospace", "left");
    draw.label(ctx, "● 現在値", rect.right, rect.top - 26, C_CURRENT_POINT, "10px ui-monospace,monospace", "right");
  }

  /**
   * Draw the shared tradeoff panel.
   * rect: {left, top, right, bottom} of the plot area (frame extends slightly).
   * opts: {currentIndex: fraction index on the curve or -1, hoverIndex,
   *        highlightDecoupled: emphasize the off-curve decoupled point}.
   */
  function drawPanel(ctx, rect, opts) {
    const geometry = panelGeometry(rect);
    drawFrame(ctx, rect);
    drawCurve(ctx, geometry.slotTimes.map((v, i) => ({ x: geometry.px(i), y: geometry.pySlot(v) })), C_SLOT_TIME_CURVE);
    drawCurve(ctx, geometry.ttfs.map((v, i) => ({ x: geometry.px(i), y: geometry.pyTtf(v) })), C_TTF_CURVE);
    for (let i = 0; i < geometry.n; i++) {
      const x = geometry.px(i);
      draw.label(ctx, FRACTION_LABELS[i], x, rect.bottom + 14, colors.textDim, "10px ui-monospace,monospace");
      if (i === opts.hoverIndex) draw.line(ctx, x, rect.top, x, rect.bottom, colors.textDim + "55", 1, true);
    }
    drawDecoupledMarker(ctx, rect, geometry, !!opts.highlightDecoupled);
    drawCurrentPoint(ctx, geometry, opts.currentIndex ?? -1);
    drawLegend(ctx, rect, geometry);
  }

  /** Map a mouse position to a fraction index on the curve, or -1 if outside. */
  function hitFractionIndex(rect, x, y) {
    if (y < rect.top - 26 || y > rect.bottom || x < rect.left || x > rect.right) return -1;
    const geometry = panelGeometry(rect);
    if (x < geometry.curveLeft - 8) return -1;
    const ratio = util.clamp((x - geometry.curveLeft) / (rect.right - geometry.curveLeft), 0, 1);
    return Math.round(ratio * (FRACTIONS.length - 1));
  }

  P2P.decoupledModel = {
    TOTAL_VALIDATORS,
    FRACTIONS,
    FRACTION_LABELS,
    REFERENCE_FRACTION_INDEX,
    DECOUPLED_POINT,
    slotTimeForFraction,
    epochSlotsForFraction,
    ttfForFraction,
    committeeSizeForFraction,
    drawPanel,
    hitFractionIndex,
  };
})();
