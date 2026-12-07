export function parseTimeout(value) {
  if (Number.isFinite(value) && value > 0) {
    return value;
  }

  return null;
}
