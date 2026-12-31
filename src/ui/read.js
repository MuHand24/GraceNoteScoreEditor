// 看譜: the score alone, for playing. So far only the way back and the title.
import { h, icon, replace } from './dom.js';

export async function show(el, ctx, { id, query }) {
  const { score } = await ctx.store.getSong(id);
  const week = query.get('week');
  replace(el, h('div', { class: 'rhead' }, h('div', { class: 'container' },
    h('a', { class: 'btn plain sq', href: week ? `#/week?date=${encodeURIComponent(week)}` : '#/library', 'aria-label': week ? '回歌單' : '回總庫' }, icon('back')),
    h('h1', null, score.title || '未命名'))));
}
