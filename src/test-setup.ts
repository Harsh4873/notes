import '@testing-library/jest-dom/vitest';

// jsdom has no geometry for ranges. ProseMirror asks for it while scrolling
// a selection into view, and the missing method fails the test run.
const emptyRect = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  bottom: 0,
  right: 0,
  width: 0,
  height: 0,
  toJSON() {
    return {};
  },
} as DOMRect;

function emptyRectList(): DOMRectList {
  const list = {
    length: 0,
    item: () => null,
    [Symbol.iterator]: function* iterate() {
      // An empty range has no boxes.
    },
  };
  return list as unknown as DOMRectList;
}

if (typeof Range !== 'undefined') {
  if (typeof Range.prototype.getClientRects !== 'function') {
    Range.prototype.getClientRects = emptyRectList;
  }
  if (typeof Range.prototype.getBoundingClientRect !== 'function') {
    Range.prototype.getBoundingClientRect = () => emptyRect;
  }
}
