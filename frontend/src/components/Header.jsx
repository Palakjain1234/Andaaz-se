import { useEffect, useState } from 'react';
import { BookOpen, ChefHat, ChevronLeft, Moon, Sun } from 'lucide-react';

export default function Header() {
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

  return (
    <header className="site-header">
      <a href="#cooking-session-heading" className="skip-link visually-hidden">
        Skip to cooking session
      </a>

      <div className="header-inner">
        <button
          type="button"
          className="header-back-btn"
          aria-label="Back to top"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>

        <div className="brand-block">
          <div className="brand-title-row">
            <ChefHat
              size={28}
              strokeWidth={1.9}
              className="brand-chef-icon"
              aria-hidden="true"
            />
            <span className="brand-name">Andaaz Se</span>
          </div>
          <span className="brand-tagline">Every recipe has a story.</span>
        </div>

        <nav className="primary-nav" aria-label="Primary">
          <ul className="nav-list">
            <li>
              <a
                href="#cooking-session-heading"
                className="nav-link is-active"
                aria-current="page"
              >
                Cooking Session
              </a>
            </li>
            <li>
              <span className="nav-link is-placeholder" aria-disabled="true">
                <BookOpen size={15} aria-hidden="true" />
                Recipe Book
              </span>
            </li>
          </ul>
        </nav>

        <div className="header-actions">
          <button
            type="button"
            className={`theme-toggle-pill ${theme === 'dark' ? 'is-dark' : ''}`}
            onClick={toggleTheme}
            aria-label={
              theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
            }
            aria-pressed={theme === 'dark'}
          >
            <span className="theme-toggle-thumb" aria-hidden="true">
              {theme === 'dark' ? <Moon size={12} /> : <Sun size={12} />}
            </span>
            <span className="theme-toggle-track-icon" aria-hidden="true">
              {theme === 'dark' ? <Sun size={12} /> : <Sun size={12} />}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
