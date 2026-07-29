/*
 * tradeoff.js — dedicated comparison tab for the committee-size tradeoff.
 *
 * Interactive view of the coupled-consensus tradeoff curve (committee size vs
 * slot time vs minimum TTF) with the decoupled operating point drawn off the
 * curve. Built entirely on the shared P2P.decoupledModel so every number
 * matches the Gasper and overview tabs; see "Unblocking faster finality with
 * decoupled consensus" (ethresear.ch/t/24527).
 */
"use strict";

(function registerTradeoff() {
  const { util, draw, colors } = P2P;
  const model = P2P.decoupledModel;

  const LEFT_MARGIN = 56;
  const RIGHT_MARGIN = 24;
  const BAR_AREA_HEIGHT = 150;

  const C_SLOT = "#2563eb";
  const C_TTF = "#dc2626";
  const C_DECOUPLED = "#7c3aed";

  const scene = {
    id: "tradeoff",
    title: "トレードオフ曲線",
    descriptionHTML: `
      <p><b>結合型の宿命:</b> 現行のように「毎スロットの委員会投票の蓄積」でファイナリティを
      作る限り、委員会サイズを選ぶことは曲線上の1点を選ぶこと。委員会を小さくすれば
      <span style="color:#2563eb">スロット時間</span>は縮むが投票ラウンド(エポック)が長くなり
      <span style="color:#dc2626">最小TTF</span>が伸びる。大きくすれば逆。
      <b>曲線上のどこにも「速いブロック」と「速い確定」を両立する点はない。</b></p>
      <p><b>分離型の答え:</b> ブロック生成(小委員会)とファイナリティ(全validator・
      クリティカルパス外)を別パイプラインにすると、この曲線の制約自体から外れる。
      左端の<span style="color:#7c3aed">紫の点</span>が本シミュレータの分離型動作点
      (~512人委員会・スロット2秒・TTF 32秒)。研究上の目標はさらに速い
      (スロット~4秒・TTF~10秒台)。</p>
      <p><b>操作:</b> 曲線上をクリック(またはスライダー)で結合型の委員会サイズを選ぶと、
      下段の比較バーと統計が更新される。数値は「現行 Gasper」「分離型アーキテクチャ全体像」
      タブとすべて同一モデル。</p>
      <p><b>色凡例:</b><br>
      <span style="color:#2563eb">●</span> スロット時間の曲線 &nbsp;
      <span style="color:#dc2626">●</span> 最小TTFの曲線 &nbsp;
      <span style="color:#059669">●</span> 選択中の結合型動作点 &nbsp;
      <span style="color:#7c3aed">●</span> 分離型動作点 (曲線の外)</p>`,

    width: 0, height: 0,
    fractionIndex: model.REFERENCE_FRACTION_INDEX,
    hoverFractionIndex: -1,
    pulse: 0,

    init(env) {
      this.width = env.width;
      this.height = env.height;
      this.fractionIndex = model.REFERENCE_FRACTION_INDEX;
      this.hoverFractionIndex = -1;
    },

    resize(width, height) {
      this.width = width;
      this.height = height;
    },

    update(dt) {
      this.pulse = (this.pulse + dt) % 2;
    },

    selectedFraction() { return model.FRACTIONS[this.fractionIndex]; },

    panelRect() {
      return {
        left: LEFT_MARGIN + 10,
        top: 72,
        right: this.width - RIGHT_MARGIN - 10,
        bottom: Math.max(140, this.height - BAR_AREA_HEIGHT - 46),
      };
    },

    render(ctx) {
      draw.clear(ctx, this.width, this.height);
      draw.label(ctx, "結合型はこの曲線上の1点しか選べない — 分離型は曲線の外に出る",
        LEFT_MARGIN, 26, colors.text, "bold 13px ui-monospace,monospace", "left");
      model.drawPanel(ctx, this.panelRect(), {
        currentIndex: this.fractionIndex,
        hoverIndex: this.hoverFractionIndex,
        highlightDecoupled: true,
      });
      this.renderComparisonBars(ctx);
    },

    renderComparisonBars(ctx) {
      const rect = this.panelRect();
      const top = rect.bottom + 40;
      const fraction = this.selectedFraction();
      const coupledSlot = model.slotTimeForFraction(fraction);
      const coupledTtf = model.ttfForFraction(fraction);
      const maxSlot = model.slotTimeForFraction(model.FRACTIONS[model.FRACTIONS.length - 1]);
      const maxTtf = model.ttfForFraction(model.FRACTIONS[0]);
      const label = model.FRACTION_LABELS[this.fractionIndex];
      this.renderBarPair(ctx, top, "スロット時間",
        { text: `結合型 (${label}): ${coupledSlot.toFixed(1)} 秒`, value: coupledSlot, color: C_SLOT },
        { text: `分離型: ${model.DECOUPLED_POINT.slotTimeSec} 秒`, value: model.DECOUPLED_POINT.slotTimeSec, color: C_DECOUPLED },
        maxSlot);
      this.renderBarPair(ctx, top + 62, "最小TTF",
        { text: `結合型 (${label}): ${coupledTtf.toFixed(0)} 秒`, value: coupledTtf, color: C_TTF },
        { text: `分離型: ${model.DECOUPLED_POINT.ttfSec} 秒 (1/${Math.round(coupledTtf / model.DECOUPLED_POINT.ttfSec)})`, value: model.DECOUPLED_POINT.ttfSec, color: C_DECOUPLED },
        maxTtf);
    },

    renderBarPair(ctx, top, title, coupled, decoupled, maxValue) {
      const barX = LEFT_MARGIN + 120;
      const barW = Math.max(80, this.width - barX - RIGHT_MARGIN - 220);
      draw.label(ctx, title, LEFT_MARGIN, top + 12, colors.text, "bold 11px ui-monospace,monospace", "left");
      this.renderOneBar(ctx, barX, top, barW, coupled, maxValue, false);
      this.renderOneBar(ctx, barX, top + 22, barW, decoupled, maxValue, true);
    },

    renderOneBar(ctx, x, y, width, bar, maxValue, pulsing) {
      const glowAlpha = pulsing ? 0.6 + 0.4 * Math.sin(this.pulse * Math.PI) : 1;
      ctx.save();
      ctx.globalAlpha = glowAlpha;
      ctx.fillStyle = colors.grid;
      ctx.fillRect(x, y, width, 12);
      ctx.fillStyle = bar.color;
      ctx.fillRect(x, y, width * util.clamp(bar.value / maxValue, 0.004, 1), 12);
      ctx.restore();
      draw.label(ctx, bar.text, x + width + 10, y + 6, bar.color, "10px ui-monospace,monospace", "left");
    },

    onMouse(type, x, y) {
      if (type !== "move" && type !== "click") return;
      const index = model.hitFractionIndex(this.panelRect(), x, y);
      this.hoverFractionIndex = index;
      if (type === "click" && index >= 0) {
        this.fractionIndex = index;
        if (this.fractionSlider) this.fractionSlider.setValue(index);
      }
    },

    getStats() {
      const fraction = this.selectedFraction();
      const ttf = model.ttfForFraction(fraction);
      return [
        { label: "選択中の委員会割合", value: model.FRACTION_LABELS[this.fractionIndex] },
        { label: "委員会サイズ", value: `${model.committeeSizeForFraction(fraction).toLocaleString("ja-JP")} 人` },
        { label: "スロット時間 (結合型)", value: `${model.slotTimeForFraction(fraction).toFixed(1)} 秒` },
        { label: "エポック長 (結合型)", value: `${model.epochSlotsForFraction(fraction)} スロット` },
        { label: "最小TTF (結合型)", value: `${ttf.toFixed(0)} 秒 (${(ttf / 60).toFixed(1)} 分)` },
        { label: "分離型の動作点", value: `~512人 / スロット ${model.DECOUPLED_POINT.slotTimeSec} 秒 / TTF ${model.DECOUPLED_POINT.ttfSec} 秒` },
        { label: "TTF比 (結合÷分離)", value: `約 ${Math.round(ttf / model.DECOUPLED_POINT.ttfSec)} 倍` },
      ];
    },

    buildControls(container) {
      const ui = P2P.ui;
      const selectGroup = ui.group("結合型の委員会サイズ");
      const slider = ui.slider(
        "委員会割合の指数 (0=1/128 … 4=1/8)", 0, model.FRACTIONS.length - 1, 1, this.fractionIndex,
        (v) => { this.fractionIndex = util.clamp(Math.round(v), 0, model.FRACTIONS.length - 1); },
      );
      this.fractionSlider = slider;
      selectGroup.appendChild(slider);
      container.appendChild(selectGroup);

      const resetGroup = ui.group("リセット");
      resetGroup.appendChild(ui.button("1/32 (現行) に戻す", () => {
        this.fractionIndex = model.REFERENCE_FRACTION_INDEX;
        if (this.fractionSlider) this.fractionSlider.setValue(this.fractionIndex);
      }, "danger"));
      container.appendChild(resetGroup);
    },
  };

  P2P.scenes.tradeoff = scene;
})();
