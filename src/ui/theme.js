/**
 * theme.js
 * Gestion et persistance des thèmes visuels (6 thèmes complets).
 */

const THEME_STORAGE_KEY = 'strudel_active_theme';
const DEFAULT_THEME = 'theme-obsidian';
const ALLOWED_THEMES = new Set([
  'theme-obsidian',
  'theme-cyberpunk',
  'theme-tokyo',
  'theme-space',
  'theme-matrix',
  'theme-synthwave'
]);

export function initThemes() {
  function applyTheme(themeClass) {
    const safeTheme = ALLOWED_THEMES.has(themeClass) ? themeClass : DEFAULT_THEME;
    document.body.className = safeTheme;
    localStorage.setItem(THEME_STORAGE_KEY, safeTheme);

    document.querySelectorAll('.theme-card').forEach(card => {
      if (card.getAttribute('data-theme') === safeTheme) {
        card.classList.add('active');
      } else {
        card.classList.remove('active');
      }
    });
  }

  function loadSavedTheme() {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    const saved = ALLOWED_THEMES.has(raw) ? raw : DEFAULT_THEME;
    applyTheme(saved);
  }

  function openThemeModal() {
    document.getElementById('theme-modal').classList.add('open');
  }

  function closeThemeModal() {
    document.getElementById('theme-modal').classList.remove('open');
  }

  // Bindings DOM
  const btnOpenTheme = document.getElementById('btn-theme') || document.getElementById('btn-open-theme-modal');
  if (btnOpenTheme) btnOpenTheme.onclick = openThemeModal;

  const btnCloseModal = document.getElementById('btn-close-theme-modal');
  if (btnCloseModal) btnCloseModal.onclick = closeThemeModal;

  const btnCloseTheme = document.getElementById('btn-close-theme');
  if (btnCloseTheme) btnCloseTheme.onclick = closeThemeModal;

  document.querySelectorAll('.theme-card').forEach(card => {
    card.onclick = () => {
      const selected = card.getAttribute('data-theme');
      applyTheme(selected);
    };
  });

  loadSavedTheme();

  return {
    applyTheme,
    loadSavedTheme
  };
}
