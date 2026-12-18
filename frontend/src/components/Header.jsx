import { BookOpen, Flame, User } from 'lucide-react';

export default function Header() {
  return (
    <header className="site-header">
      <a href="#cooking-session-heading" className="skip-link visually-hidden">
        Skip to cooking session
      </a>

      <div className="header-inner">
        <div className="brand-block">
          <div className="brand-mark" aria-hidden="true">
            <Flame size={20} strokeWidth={2} />
          </div>
          <div className="brand-text">
            <span className="brand-name">Andaaz Se</span>
            <span className="brand-tagline">Every recipe has a story.</span>
          </div>
        </div>

        <nav className="primary-nav" aria-label="Primary">
          <ul className="nav-list">
            <li>
              <a href="#cooking-session-heading" className="nav-link is-active" aria-current="page">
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
            className="profile-button"
            aria-label="Family profile"
          >
            <User size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}
