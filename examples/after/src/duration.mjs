import ms from "../vendor/ms/index.js";

export function parseTimeout(value) {
  if (typeof value === "string" && value.trim()) {
    const duration = ms(value.trim());
    if (Number.isFinite(duration) && duration > 0) {
      return duration;
    }
  }

  if (Number.isFinite(value) && value > 0) {
    return value;
  }

  return null;
}
