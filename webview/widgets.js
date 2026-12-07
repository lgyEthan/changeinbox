(function (root) {
  "use strict";

  const {element, button, svg, number} = root.ReviewDOM;

  function provenance(item, t) {
    if (item.data_kind !== "measured") return t("Illustration", "설명용 그림");
    return item.source ? t(`Measured using ${item.source}`, `실측 근거 · ${item.source}`)
      : t("Unverified values without a source", "출처 없는 미검증 값");
  }

  function imagePair(widget, {images}, t) {
    const pane = element("figure", "widget image-pair");
    const grid = element("div", "pair-grid");
    for (const [i, key] of ["before", "after"].entries()) {
      const spec = widget[key];
      const encoded = images?.[i];
      const block = element("div", "pair-column");
      const side = i ? t("After", "변경 후") : t("Before", "변경 전");
      block.append(element("strong", "", side + " · " + spec.label));
      if (typeof encoded === "string" && encoded.startsWith("iVBORw0KGgo") && encoded.length <= 2796204) {
        const image = element("img");
        image.alt = spec.alt;
        image.addEventListener("error", () => image.replaceWith(element("span", "caution", spec.alt)));
        image.src = "data:image/png;base64," + encoded;
        block.append(image);
      } else {
        block.append(element("span", "caution", t("Image missing or changed. ", "이미지 누락 또는 변경. ") + spec.alt));
      }
      grid.append(block);
    }
    pane.append(grid, element("figcaption", "", widget.caption),
      element("p", "detail", provenance(widget, t) + " · " + widget.source));
    return pane;
  }

  function toggle(widget, t) {
    const pane = element("div", "widget toggle-widget");
    const controls = element("div", "segmented");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", t("Compare", "전후 비교"));
    const content = element("pre", "compare-output", widget.before);
    const before = button(t("Baseline", "변경 전"), () => select("before"));
    const after = button(t("Working tree", "현재"), () => select("after"));
    function select(key) {
      before.setAttribute("aria-pressed", String(key === "before"));
      after.setAttribute("aria-pressed", String(key === "after"));
      content.textContent = widget[key];
    }
    controls.append(before, after);
    content.setAttribute("aria-live", "polite");
    pane.append(controls, content, element("p", "detail", provenance(widget, t)));
    select("before");
    return pane;
  }

  function metrics(widget, t) {
    const pane = element("div", "widget metrics-widget");
    // Zero-based bars use one scale per unit. Signed data keeps its numeric comparison.
    const maxima = new Map();
    for (const row of widget.rows) {
      const unit = row.unit || "";
      maxima.set(unit, Math.max(maxima.get(unit) || 0, row.before, row.after));
    }
    for (const row of widget.rows) {
      const record = element("div", "metric-row");
      const unit = row.unit ? ` (${row.unit})` : "";
      const checks = row.tolerance === null ? "" : t(" · Tolerance ", " · 허용 오차 ") + number(row.tolerance);
      record.append(element("strong", "", row.label + unit));
      const max = maxima.get(row.unit || "");
      const bars = max > 0 && row.before >= 0 && row.after >= 0;
      for (const [label, key] of [[t("Baseline", "변경 전"), "before"], [t("Working tree", "현재"), "after"]]) {
        const line = element("div", "metric-comparison");
        line.append(element("span", "", label));
        if (bars) {
          const chart = svg("svg", {viewBox: "0 0 180 9", preserveAspectRatio: "none", "aria-hidden": "true"});
          chart.append(svg("rect", {width: 180 * (row[key] / max), height: 9, class: "metric-" + key}));
          line.append(chart);
        } else line.append(element("span"));
        line.append(element("span", "numeric", number(row[key])));
        record.append(line);
      }
      record.append(element("p", "detail", t("Difference ", "차이 ") + number(row.after - row.before) + checks),
                    element("p", "detail", provenance(row, t)));
      pane.append(record);
    }
    return pane;
  }

  function flow(widget, t) {
    const pane = element("div", "widget");
    const columns = Math.min(4, widget.nodes.length);
    const width = 82;
    const gap = 16;
    const wrapped = widget.nodes.map(({label}) => {
      const characters = Array.from(label);
      const rows = [];
      for (let index = 0; index < characters.length; index += 6) rows.push(characters.slice(index, index + 6).join(""));
      return rows;
    });
    const height = 32 + Math.max(...wrapped.map((rows) => rows.length)) * 13;
    const total = columns * (width + gap) - gap + 4;
    const canvasHeight = Math.ceil(widget.nodes.length / columns) * (height + gap) - gap + 4;
    const chart = svg("svg", {viewBox: `0 0 ${total} ${canvasHeight}`, role: "img", class: "flow"});
    const title = svg("title");
    title.textContent = widget.nodes.map((node) => node.label + (node.changed ? t(" (Changed)", " (변경)") : "")).join(" → ");
    chart.append(title);
    widget.nodes.forEach((node, index) => {
      const row = Math.floor(index / columns);
      const column = row % 2 ? columns - 1 - index % columns : index % columns;
      const x = column * (width + gap) + 2;
      const y = row * (height + gap) + 2;
      chart.append(svg("rect", {x, y, width, height, rx: 3, class: node.changed ? "flow-changed" : "flow-node"}));
      const text = svg("text", {"text-anchor": "middle", y: y + 17});
      wrapped[index].forEach((part, line) => {
        const span = svg("tspan", {x: x + width / 2, dy: line ? 13 : 0});
        span.textContent = part;
        text.append(span);
      });
      chart.append(text);
      if (node.changed) {
        const tag = svg("text", {x: x + width / 2, y: y + height - 6, "text-anchor": "middle", class: "changed-label"});
        tag.textContent = t("Changed", "변경");
        chart.append(tag);
      }
      if (index + 1 < widget.nodes.length) {
        const center = y + height / 2;
        const path = (index + 1) % columns === 0
          ? `M${x + width / 2} ${y + height + 2} v11 m-3 -4 l3 4 3 -4`
          : row % 2
            ? `M${x - 2} ${center} h-12 m4 -3 l-4 3 4 3`
            : `M${x + width + 2} ${center} h12 m-4 -3 l4 3 -4 3`;
        chart.append(svg("path", {d: path, class: "flow-arrow"}));
      }
    });
    pane.append(chart, element("p", "detail", provenance(widget, t)));
    return pane;
  }

  function sampleSeries(widget) {
    const {min, max} = widget.parameter;
    return widget.series.map((series, index) => {
      const calculate = root.ReviewExpression.parse(series.expression);
      const values = Array.from({length: 129}, (_, i) => {
        const x = min + i * (max - min) / 128;
        return [x, calculate(x)];
      });
      return {...series, color: index % 4, calculate, values};
    });
  }

  function plot(widget, t) {
    const model = sampleSeries(widget);
    const {label, min, max, initial, step} = widget.parameter;
    const allY = model.flatMap((series) => series.values.map((point) => point[1]))
      .concat(widget.points.map((point) => point.y)).filter(Number.isFinite);
    if (!allY.length) throw new Error("No finite curve values in this range.");
    const low = Math.min(...allY);
    const high = Math.max(...allY);
    const pad = (high - low || Math.abs(high) || 1) * 0.12;
    const extent = [low - pad, high + pad];
    if (!extent.every(Number.isFinite)) throw new Error("The plot range is too large.");

    const pane = element("div", "widget plot-widget");
    const labelNode = element("label", "range-label");
    const slider = element("input");
    slider.type = "range";
    slider.min = min;
    slider.max = max;
    slider.step = step;
    slider.value = initial;
    labelNode.append(element("span", "", label), slider);
    const readout = element("output", "plot-readout");
    readout.setAttribute("aria-live", "polite");
    const chart = svg("svg", {viewBox: "0 0 480 91", role: "img", class: "plot"});
    const title = svg("title");
    title.textContent = `${label} versus ${widget.y_label}`;
    chart.append(title);
    const xPos = (x) => 58 + 401 * ((x - min) / (max - min));
    const yPos = (y) => 67 - 54 * ((y - extent[0]) / (extent[1] - extent[0]));
    for (let i = 0; i <= 3; i += 1) {
      const y = extent[0] + i * (extent[1] - extent[0]) / 3;
      chart.append(svg("line", {x1: 58, y1: yPos(y), x2: 459, y2: yPos(y), class: "grid-line"}));
      const tick = svg("text", {x: 52, y: yPos(y) + 4, "text-anchor": "end", class: "tick"});
      tick.textContent = Number(y.toPrecision(3));
      chart.append(tick);
    }
    [min, (min + max) / 2, max].forEach((x) => {
      const tick = svg("text", {x: xPos(x), y: 87, "text-anchor": "middle", class: "tick"});
      tick.textContent = number(x);
      chart.append(tick);
    });
    model.forEach((series) => {
      let lastFinite = false;
      const path = series.values.map(([x, y]) => {
        if (!Number.isFinite(y)) {
          lastFinite = false;
          return "";
        }
        const point = `${lastFinite ? "L" : "M"}${xPos(x).toFixed(2)},${yPos(y).toFixed(2)}`;
        lastFinite = true;
        return point;
      }).join(" ");
      chart.append(svg("path", {d: path, class: `chart-series series-${series.color}`}));
    });
    widget.points.forEach((point) => {
      const mark = svg("circle", {cx: xPos(point.x), cy: yPos(point.y), r: 4, class: "measured-point"});
      const tooltip = svg("title");
      tooltip.textContent = `${point.label} · ${provenance(point, t)}`;
      mark.append(tooltip);
      chart.append(mark);
    });
    const guide = svg("line", {y1: 13, y2: 67, class: "plot-guide"});
    chart.append(guide);
    const legend = element("ul", "plot-legend");
    model.forEach((series) => {
      const row = element("li");
      row.append(element("span", `line-swatch series-${series.color}`), element("span", "", `${series.label} · ${provenance(series, t)}`));
      legend.append(row);
    });
    widget.points.forEach((point) => {
      const row = element("li");
      row.append(element("span", "point-swatch"), element("span", "", `${point.label} · ${provenance(point, t)}`));
      legend.append(row);
    });
    function update() {
      const x = Number(slider.value);
      guide.setAttribute("x1", xPos(x));
      guide.setAttribute("x2", xPos(x));
      const values = model.map((series) => number(series.calculate(x)));
      readout.textContent = `${x} · ${widget.y_label} ${values.join(" / ")}`;
      readout.setAttribute("aria-label", `${label} ${x} · ${model.map((series, index) => series.label + " " + values[index]).join(" / ")}`);
    }
    slider.addEventListener("input", update);
    const controls = element("div", "plot-controls");
    controls.append(labelNode, readout);
    pane.append(controls, chart, legend);
    update();
    return pane;
  }

  function frameText(html, nonce, dark) {
    const embedded = JSON.stringify(html).replace(/</gu, "\\u003c");
    const closeScript = "</" + "script>";
    const theme = dark ? "dark" : "light";
    // The embedding nonce is inherited by srcdoc. Only the sandbox document
    // receives it, so inline widget scripts can run there under both CSPs.
    const boot = `
      const nonce = document.currentScript.nonce;
      const t = document.createElement('template');
      t.innerHTML = ${embedded};
      t.content.querySelectorAll('base, link, meta, iframe, object, embed').forEach(el => el.remove());
      const scripts = Array.from(t.content.querySelectorAll('script'));
      scripts.forEach(el => el.remove());
      t.content.querySelectorAll('style').forEach(style => style.nonce = nonce);
      document.body.append(t.content);
      scripts.forEach(source => {
        if (source.hasAttribute('src') || !['', 'text/javascript', 'application/javascript'].includes(source.type)) return;
        const script = document.createElement('script');
        script.nonce = nonce;
        script.textContent = source.textContent;
        document.body.append(script);
      });
      const resize = () => parent.postMessage({type: 'resize', height: Math.max(48, Math.min(480, Math.ceil(document.body.scrollHeight + 16)))}, '*');
      new ResizeObserver(resize).observe(document.body);
      resize();
    `;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">
      <style nonce="${nonce}">:root{color-scheme:${theme}}html{background:Canvas;color:CanvasText}body{padding:8px;font:13px system-ui,sans-serif}button{padding:4px 8px}</style>
      </head><body><script nonce="${nonce}">${boot}${closeScript}</body></html>`;
  }

  function custom(widget, options, t) {
    const pane = element("div", "widget custom-widget");
    const frame = element("iframe");
    frame.title = t("AI-authored interactive explanation", "AI가 작성한 대화형 설명");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.height = 104;
    const dark = options.theme === "dark" || options.theme === "high-contrast";
    frame.srcdoc = frameText(widget.html, options.nonce, dark);
    function resize(event) {
      if (event.source !== frame.contentWindow || event.origin !== "null") return;
      if (!root.ReviewModel.validWebviewMessage(event.data) || event.data.type !== "resize") return;
      frame.height = event.data.height;
    }
    window.addEventListener("message", resize);
    options.onDispose(() => window.removeEventListener("message", resize));
    pane.append(element("p", "detail", provenance(widget, t)), frame);
    return pane;
  }

  function render(widget, options) {
    try {
      const t = options?.t ?? ((english) => english);
      switch (widget.type) {
        case "image-pair": return imagePair(widget, options, t);
        case "before-after-toggle": return toggle(widget, t);
        case "metrics-table": return metrics(widget, t);
        case "flow": return flow(widget, t);
        case "param-plot": return plot(widget, t);
        case "custom-html": return custom(widget, options, t);
        default: return element("p", "detail", "Unsupported widget type.");
      }
    } catch (error) {
      return element("p", "callout warning", error.message);
    }
  }

  root.ReviewWidgets = {render};
})(globalThis);
