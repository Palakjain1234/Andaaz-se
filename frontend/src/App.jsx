import Header from './components/Header.jsx';
import CookingSession from './pages/CookingSession.jsx';

export default function App() {
  return (
    <div className="app-shell">
      <Header />
      <CookingSession />
      <footer className="site-footer">
        <div className="footer-inner">
          <p>
            <strong>Andaaz Se</strong> — Preserving family kitchen wisdom, one
            story at a time.
          </p>
        </div>
      </footer>
    </div>
  );
}
