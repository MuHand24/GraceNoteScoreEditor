// What a member may do, ticked per person by an admin. The server checks every request; this only decides what is offered.

/** In the order the server gives them. */
export const PERMS = [
  { perm: 'week', label: '排歌單', about: '新增、修改和刪除歌單，包括每週的調和歌序。' },
  { perm: 'import', label: '匯入和新增樂譜', about: '把新的樂譜放進總庫。' },
  { perm: 'edit', label: '編輯樂譜', about: '修改總庫裡的歌，包括改名。' },
  { perm: 'remove', label: '刪除樂譜（需管理員確認）', about: '送出刪除，管理員確認後才會真的刪掉。' },
];
export const ALL_PERMS = PERMS.map(p => p.perm);

/** An admin may do everything. A backend from before the permissions names none: then everyone may, as it was. */
export const can = (user, perm) => !!user && (user.role === 'admin' || !user.perms || user.perms.includes(perm));

/**
 * May songs be deleted here? On this device alone at once; on the server only when it has a removal area,
 * because an older one would delete for real.
 */
export const canDelete = store => !store.capabilities.shared || store.capabilities.review && can(store.user, 'remove');

/** The same for a whole week: lists have a removal area since `api` 3. */
export const canDeleteWeek = store => !store.capabilities.shared || !!store.capabilities.log && can(store.user, 'week');

/** Does this person decide about what is in the removal area? */
export const canReview = store => !!store.capabilities.review && store.user?.role === 'admin';
