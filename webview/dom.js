(function (root) {
  "use strict";

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(text, action, className) {
    const node = element("button", className, text);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }

  function svg(tag, attributes) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes || {})) node.setAttribute(name, value);
    return node;
  }

  function inline(parent, text) {
    const parts = String(text).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/u);
    parts.forEach((part, index) => {
      if (index % 2 === 0) parent.append(document.createTextNode(part));
      else if (part.startsWith("**")) parent.append(element("strong", "", part.slice(2, -2)));
      else parent.append(element("code", "", part.slice(1, -1)));
    });
    return parent;
  }

  function markdown(text) {
    const result = element("div", "prose");
    const rows = text.split(/\r?\n/u);
    let index = 0;
    const ordered = /^\s*\d+\.\s+/u;
    const unordered = /^\s*[-*]\s+/u;
    const divide = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/u;
    const cells = (row) => row.trim().replace(/^\||\|$/gu, "").split("|").map((cell) => cell.trim());
    while (index < rows.length) {
      const row = rows[index++];
      if (!row.trim()) continue;
      if (row.includes("|") && divide.test(rows[index] || "")) {
        index += 1;
        const headers = cells(row);
        while (index < rows.length && rows[index].includes("|")) {
          const record = element("dl", "markdown-record");
          cells(rows[index++]).forEach((value, column) => {
            record.append(inline(element("dt"), headers[column] || ""), inline(element("dd"), value));
          });
          result.append(record);
        }
      } else if (ordered.test(row) || unordered.test(row)) {
        const isOrdered = ordered.test(row);
        const pattern = isOrdered ? ordered : unordered;
        const list = element(isOrdered ? "ol" : "ul");
        list.append(inline(element("li"), row.replace(pattern, "")));
        while (pattern.test(rows[index] || "")) {
          list.append(inline(element("li"), rows[index++].replace(pattern, "")));
        }
        result.append(list);
      } else {
        result.append(inline(element("p"), row));
      }
    }
    return result;
  }

  const keywords = new Set("False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield".split(" "));
  const builtins = new Set("abs all any bool bytes dict enumerate filter float frozenset int isinstance len list map max min object print property range set sorted str sum super tuple type zip".split(" "));
  const pythonTokens = /(?<string>(?:\b(?:fr|rf|br|rb|r|u|f|b))?(?:"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))|(?<comment>#.*)|(?<decorator>@[\p{L}_][\p{L}\p{N}_.]*)|(?<number>(?:\b0[xob][a-fA-F0-9_]+|(?:\b\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?))|(?<identifier>[\p{L}_][\p{L}\p{N}_]*)/giu;

  function tokenizePython(lines) {
    let quote = "";
    return lines.map((line) => {
      const tokens = [];
      let offset = 0;
      if (quote) {
        const close = line.indexOf(quote);
        if (close < 0) return [["string", line]];
        offset = close + quote.length;
        tokens.push(["string", line.slice(0, offset)]);
        quote = "";
      }
      pythonTokens.lastIndex = offset;
      let expectsName = false;
      for (const match of line.matchAll(pythonTokens)) {
        if (match.index > offset) tokens.push(["", line.slice(offset, match.index)]);
        const value = match[0];
        const {string, comment, decorator, number, identifier} = match.groups;
        let type = "";
        if (string) {
          type = "string";
          const triple = /^(?:[a-z]{1,2})?("""|''')/iu.exec(value);
          if (triple && value.indexOf(triple[1], triple[0].length) < 0) quote = triple[1];
        } else if (comment) type = "comment";
        else if (decorator && /^\s*$/u.test(line.slice(0, match.index))) type = "decorator";
        else if (number) type = "number";
        else if (identifier && expectsName) type = "definition";
        else if (keywords.has(value)) type = "keyword";
        else if (builtins.has(value) || /^[A-Z][a-z]\w*$/u.test(value)) type = "builtin";
        expectsName = value === "def" || value === "class";
        tokens.push([type, value]);
        offset = match.index + value.length;
      }
      pythonTokens.lastIndex = 0;
      if (offset < line.length) tokens.push(["", line.slice(offset)]);
      return tokens;
    });
  }

  function renderTokens(code, tokens) {
    for (const [type, value] of tokens) {
      code.append(type ? element("span", `syntax-${type}`, value) : document.createTextNode(value));
    }
  }

  function highlight(code, line, python) {
    if (python) renderTokens(code, tokenizePython([line])[0]);
    else code.textContent = line;
  }

  function number(value) {
    if (typeof value !== "number") return typeof value === "object" ? JSON.stringify(value) : String(value);
    if (!Number.isFinite(value)) return "Undefined";
    if (value && (Math.abs(value) < 0.0001 || Math.abs(value) >= 1e7)) return value.toExponential(4);
    return new Intl.NumberFormat("en-US", {maximumFractionDigits: 8, useGrouping: false}).format(value);
  }

  root.ReviewDOM = {element, button, svg, inline, markdown, highlight, tokenizePython, renderTokens, number};
})(globalThis);
