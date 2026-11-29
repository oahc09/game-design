const level = new URLSearchParams(window.location.search).get('scene');
export const isChallenge = level === 'challenge';
export const scene = isChallenge ? 'challenge' : 'original';

export function showScene(challengeName) {
  const nav = document.createElement('nav');
  nav.className = 'scene-selector';
  nav.setAttribute('aria-label', '场景选择');
  for (const [id, href, label] of [
    ['original', './play.html', '原场景'],
    ['challenge', './play.html?scene=challenge', challengeName],
  ]) {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = label;
    if (scene === id) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }
  document.querySelector('.play-back').after(nav);
  if (isChallenge) document.title += ' · ' + challengeName;
}
