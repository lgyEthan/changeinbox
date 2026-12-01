(function (root) {
  "use strict";

  const functions = new Map([
    ["sqrt", [1, Math.sqrt]], ["exp", [1, Math.exp]], ["log", [1, Math.log]],
    ["sin", [1, Math.sin]], ["cos", [1, Math.cos]], ["abs", [1, Math.abs]],
    ["min", [0, Math.min]], ["max", [0, Math.max]],
  ]);
  const token = /\s*(?:(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?|([a-z]+)|([+\-*/^(),]))/y;

  function tokenize(source) {
    if (typeof source !== "string" || source.length > 640) throw new Error("Invalid expression length.");
    const input = source.trim();
    const tokens = [];
    let offset = 0;
    while (offset < input.length) {
      token.lastIndex = offset;
      const match = token.exec(input);
      if (!match || tokens.length >= 240) throw new Error("Unsupported token or too many tokens.");
      const [, number, exponent, name, operator] = match;
      if (number) {
        const value = Number(number + (exponent || ""));
        if (!Number.isFinite(value)) throw new Error("Use finite numbers.");
        tokens.push(value);
      } else {
        tokens.push(name || operator);
      }
      offset = token.lastIndex;
    }
    return tokens;
  }

  function parse(source) {
    const tokens = tokenize(source);
    let offset = 0;
    const peek = () => tokens[offset];

    function take(value) {
      if (peek() !== value) return false;
      offset += 1;
      return true;
    }

    function expect(value) {
      if (!take(value)) throw new Error(`Expected ${value} in the expression.`);
    }

    function primary() {
      const value = tokens[offset++];
      if (typeof value === "number") return () => value;
      if (value === "pi") return () => Math.PI;
      if (value === "x") return (x) => x;
      if (value === "(") {
        const nested = sum();
        expect(")");
        return nested;
      }
      const fn = functions.get(value);
      if (!fn) throw new Error(`Unsupported expression term ${value ?? "(end)"}`);
      expect("(");
      const args = [sum()];
      while (take(",")) args.push(sum());
      expect(")");
      if (fn[0] && fn[0] !== args.length) throw new Error(`${value} expects ${fn[0]} arguments.`);
      return (x) => fn[1](...args.map((arg) => arg(x)));
    }

    function power() {
      const left = primary();
      if (!take("^")) return left;
      const right = unary();
      return (x) => left(x) ** right(x);
    }

    function unary() {
      if (take("+")) return unary();
      if (take("-")) {
        const operand = unary();
        return (x) => -operand(x);
      }
      return power();
    }

    function product() {
      let left = unary();
      while (peek() === "*" || peek() === "/") {
        const operator = tokens[offset++];
        const previous = left;
        const right = unary();
        left = operator === "*" ? (x) => previous(x) * right(x) : (x) => previous(x) / right(x);
      }
      return left;
    }

    function sum() {
      let left = product();
      while (peek() === "+" || peek() === "-") {
        const operator = tokens[offset++];
        const previous = left;
        const right = product();
        left = operator === "+" ? (x) => previous(x) + right(x) : (x) => previous(x) - right(x);
      }
      return left;
    }

    const result = sum();
    if (offset !== tokens.length) throw new Error("Unexpected trailing expression tokens.");
    return result;
  }

  const api = {parse};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ReviewExpression = api;
})(globalThis);
