// 備份和搬移 (admin only). Only the heading so far.
import { h, replace } from './dom.js';

export async function show(el) {
  replace(el, h('div', { class: 'head' }, h('h1', null, '備份和搬移')));
}
