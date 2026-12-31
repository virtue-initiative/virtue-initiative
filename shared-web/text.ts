// API-077
export const MAX_NAME_LENGTH = 100;

// One line of at most `max` code points: each run of whitespace and control
// characters becomes one space, and a cut value ends in an ellipsis.
export function oneLine(value: string, max: number) {
  // A lone surrogate is not valid text to send, so it becomes U+FFFD.
  const text = value.replace(/\p{Cs}/gu, '\uFFFD');
  const points = Array.from(text.replace(/[\s\p{Cc}]+/gu, ' ').trim());
  return points.length > max ? `${points.slice(0, max - 1).join('')}\u2026` : points.join('');
}

export const cleanName = (name: string) => oneLine(name, MAX_NAME_LENGTH);
export const cleanDeviceName = (name: string) => cleanName(name) || 'Device';
