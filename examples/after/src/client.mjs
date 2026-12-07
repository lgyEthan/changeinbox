import { parseTimeout } from "./duration.mjs";

export function timeoutMs(options = {}) {
  return parseTimeout(options.timeoutMs) ?? 3000;
}

export function requestOptions(url, options = {}) {
  return { url, timeout: timeoutMs(options) };
}
