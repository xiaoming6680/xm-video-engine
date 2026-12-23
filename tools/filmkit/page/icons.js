// 图标：20×20，线条 1.6，圆头。
const fill = 'fill="currentColor" stroke="none"';
const SHAPES = {
  play: `<path ${fill} d="M7 4.7v10.6c0 1 1.1 1.5 1.9 1l7.9-5.3c.7-.5.7-1.5 0-2L8.9 3.7C8.1 3.2 7 3.7 7 4.7z"/>`,
  pause: `<rect ${fill} x="5.4" y="3.9" width="3.5" height="12.2" rx="1.3"/><rect ${fill} x="11.1" y="3.9" width="3.5" height="12.2" rx="1.3"/>`,
  next: `<path ${fill} d="M4 5.5v9c0 .9 1 1.3 1.7.9l6.5-4.5c.6-.4.6-1.4 0-1.8L5.7 4.6C5 4.2 4 4.6 4 5.5z"/><rect ${fill} x="13.7" y="4.3" width="2.1" height="11.4" rx="1.050"/>`,
  prev: `<path ${fill} d="M16 5.5v9c0 .9-1 1.3-1.7.9l-6.5-4.5c-.6-.4-.6-1.4 0-1.8l6.5-4.5c.7-.4 1.7 0 1.7.9z"/><rect ${fill} x="4.2" y="4.3" width="2.1" height="11.4" rx="1.050"/>`,
  compare: `<rect x="2.7" y="4.5" width="14.6" height="11" rx="2.6"/><path ${fill} opacity=".4" d="M5.3 4.5H10v11H5.3a2.6 2.6 0 0 1-2.6-2.6V7.1a2.6 2.6 0 0 1 2.6-2.6z"/><path d="M10 4.5v11"/>`,
  loop: '<path d="M3.9 9.2V8.1a3 3 0 0 1 3-3h8.4"/><path d="m12.9 2.6 2.6 2.5-2.6 2.5"/><path d="M16.1 10.8v1.1a3 3 0 0 1-3 3H4.7"/><path d="m7.1 17.4-2.6-2.5 2.6-2.5"/>',
  volume: `<path ${fill} d="M3.3 7.9h2.2l3.2-2.8c.5-.4 1.2-.1 1.2.6v8.6c0 .7-.7 1-1.2.6l-3.2-2.8H3.3c-.6 0-1-.4-1-1V8.9c0-.6.4-1 1-1z"/><path d="M12.6 7.5a3.5 3.5 0 0 1 0 5"/><path d="M14.9 5.2a6.8 6.8 0 0 1 0 9.6"/>`,
  mute: `<path ${fill} d="M3.3 7.9h2.2l3.2-2.8c.5-.4 1.2-.1 1.2.6v8.6c0 .7-.7 1-1.2.6l-3.2-2.8H3.3c-.6 0-1-.4-1-1V8.9c0-.6.4-1 1-1z"/><path d="m13 7.8 4.4 4.4M17.4 7.8 13 12.2"/>`,
  full: '<path d="M11.7 3.7h4.6v4.6M16.1 3.9l-4.9 4.9M8.3 16.3H3.7v-4.6M3.9 16.1l4.9-4.9"/>',
  exit: '<path d="M16.3 8.7h-4.9V3.8M11.6 8.5l4.7-4.7M3.7 11.3h4.9v4.9M8.4 11.5l-4.7 4.7"/>',
  more: `<circle ${fill} cx="4.6" cy="10" r="1.5"/><circle ${fill} cx="10" cy="10" r="1.5"/><circle ${fill} cx="15.4" cy="10" r="1.5"/>`,
  updown: '<path d="m6.7 7.7 3.3-3.3 3.3 3.3M6.7 12.3l3.3 3.3 3.3-3.3"/>',
  check: '<path d="m4.4 10.7 3.7 3.7 7.5-8.5"/>',
  redo: '<path d="M4.9 6.1A6.5 6.5 0 1 1 3.5 10"/><path d="M5.1 2.7v3.7h3.7"/>',
  close: '<path d="m5.3 5.3 9.4 9.4M14.7 5.3l-9.4 9.4"/>',
  edit: '<path d="m12.9 4.2 2.9 2.9-8.3 8.3-3.6.7.7-3.6z"/>',
  keys: '<rect x="2.4" y="5" width="15.2" height="10" rx="2.2"/><path d="M5.5 8.2h.01M8.5 8.2h.01M11.5 8.2h.01M14.5 8.2h.01M6.8 11.8h6.4"/>',
  film: '<rect x="2.7" y="4.2" width="14.6" height="11.6" rx="2.2"/><path d="M6.2 4.2v11.6M13.8 4.2v11.6M2.7 10h14.6"/>',
  spark: `<path ${fill} d="M10 2.6c.6 4 2.4 5.9 6.6 6.6.6.1.6.9 0 1-4.2.7-6 2.6-6.6 6.6-.1.6-.9.6-1 0-.6-4-2.4-5.9-6.6-6.6-.6-.1-.6-.9 0-1C6.6 8.5 8.4 6.6 9 2.6c.1-.6.9-.6 1 0z"/>`,
  board: '<rect x="2.9" y="3.4" width="6" height="13.2" rx="1.8"/><rect x="11.1" y="3.4" width="6" height="6" rx="1.8"/><rect x="11.1" y="11.6" width="6" height="5" rx="1.8"/>',
};
export const icon = (name) => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SHAPES[name]}</svg>`;
