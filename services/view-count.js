/**
 * Whether this request should increment a story's view count.
 * Published stories only, once per session, never the owner or staff.
 */

function shouldCountView(comic, viewer, sessionViewedIds) {
  if (!comic || comic.status !== 'published') return false;
  const comicId = Number(comic.id);
  if (!Number.isInteger(comicId) || comicId <= 0) return false;
  if (viewer) {
    if (Number(viewer.id) === Number(comic.user_id)) return false;
    if (viewer.role === 'admin' || viewer.role === 'editor') return false;
  }
  const seen = Array.isArray(sessionViewedIds) ? sessionViewedIds : [];
  if (seen.some((id) => Number(id) === comicId)) return false;
  return true;
}

function viewSessionPlan(comic, viewer, session) {
  const seen = session && Array.isArray(session.viewedComicIds) ? session.viewedComicIds : [];
  return {
    count: shouldCountView(comic, viewer, seen),
    seen,
  };
}

module.exports = { shouldCountView, viewSessionPlan };
