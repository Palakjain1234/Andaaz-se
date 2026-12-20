import { useEffect, useState } from 'react';
import { ArrowLeft, Download, Moon, Plus, Sun } from 'lucide-react';

export default function Header({
  showResultControls = false,
  activeTab = 'recipe',
  lang = 'english',
  onLangChange,
  onDownloadPdf,
  onNewRecipe,
  onBackToRecipe,
  onTabChange,
  recipeTitle = '',
  pendingFollowUpCount = 0,
}) {
  const [theme, setTheme] = useState(() => {
    if (typeof window === 'undefined') return 'light';
    return window.localStorage.getItem('andaaz-theme') || 'light';
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('andaaz-theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const isHindi = lang === 'hindi';
  const isProof = showResultControls && activeTab === 'proof';

  return (
    <header className="minimal-header">
      <a href="#main-workspace" className="skip-link visually-hidden">
        Skip to main content
      </a>

      <div className={`minimal-header-inner ${isProof ? 'is-wide' : ''}`}>
        <div className="minimal-header-left">
          {isProof ? (
            <>
              <button
                type="button"
                className="header-back-link"
                onClick={onBackToRecipe}
              >
                <ArrowLeft size={17} aria-hidden="true" />
                <span>{isHindi ? 'रेसिपी पर वापस' : 'Back to Recipe'}</span>
              </button>
              {recipeTitle && (
                <>
                  <span className="header-sep" aria-hidden="true" />
                  <span className="header-doc-title">{recipeTitle}</span>
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="brand-wordmark"
                onClick={onNewRecipe}
              >
                Andaaz Se
              </button>
              {showResultControls && (
                <button
                  type="button"
                  className="btn-outline-sm"
                  onClick={onNewRecipe}
                >
                  <Plus size={15} aria-hidden="true" />
                  <span>{isHindi ? 'नई रेसिपी' : 'New Recipe'}</span>
                </button>
              )}
            </>
          )}
        </div>

        <div className="minimal-header-right">
          {showResultControls && activeTab === 'recipe' && (
            <>
              <div
                className="segmented-pill"
                role="group"
                aria-label="Recipe language"
              >
                <button
                  type="button"
                  className={`segmented-item ${isHindi ? 'is-active' : ''}`}
                  aria-pressed={isHindi}
                  onClick={() => onLangChange?.('hindi')}
                >
                  हिन्दी
                </button>
                <button
                  type="button"
                  className={`segmented-item ${!isHindi ? 'is-active' : ''}`}
                  aria-pressed={!isHindi}
                  onClick={() => onLangChange?.('english')}
                >
                  English
                </button>
              </div>

              <button
                type="button"
                className="btn-outline-sm"
                onClick={onDownloadPdf}
              >
                <Download size={15} aria-hidden="true" />
                <span>{isHindi ? 'PDF डाउनलोड' : 'Download PDF'}</span>
              </button>
            </>
          )}

          {isProof && (
            <nav className="segmented-pill" aria-label="View mode">
              <button
                type="button"
                className="segmented-item"
                onClick={() => onTabChange?.('recipe')}
              >
                {isHindi ? 'रेसिपी' : 'Recipe'}
              </button>
              <button
                type="button"
                className="segmented-item is-active"
                aria-current="page"
                onClick={() => onTabChange?.('proof')}
              >
                {isHindi ? 'वीडियो और प्रमाण' : 'Video & Proof'}
                {pendingFollowUpCount > 0 && (
                  <span className="tab-count-badge">{pendingFollowUpCount}</span>
                )}
              </button>
            </nav>
          )}

          <button
            type="button"
            className="theme-icon-btn"
            onClick={toggleTheme}
            aria-label={
              theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'
            }
            aria-pressed={theme === 'dark'}
          >
            {theme === 'dark' ? (
              <Sun size={17} aria-hidden="true" />
            ) : (
              <Moon size={17} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
